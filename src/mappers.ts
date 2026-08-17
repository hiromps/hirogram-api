import type {
  AccountInsights,
  DirectMessage,
  DirectThread,
  FollowListResponse,
  InboxResponse,
  InstagramMediaType,
  InstagramPost,
  InstagramProfile,
  MediaInsights,
  TopPostInsight
} from "./types.js";

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function firstRecord(value: unknown): Record<string, unknown> {
  const record = asRecord(value);
  const data = asRecord(record.data);
  const dataUser = asRecord(data.user);
  const dataUserInfo = asRecord(data.user_info);
  const user = asRecord(record.user);
  const userInfo = asRecord(record.user_info);

  for (const candidate of [dataUser, dataUserInfo, user, userInfo, data, record]) {
    if (Object.keys(candidate).length > 0) return candidate;
  }

  return record;
}

function stringValue(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === "string") {
      return value;
    }

    if (typeof value === "number") {
      return String(value);
    }
  }

  return "";
}

function nullableString(...values: unknown[]): string | null {
  const value = stringValue(...values).trim();
  return value ? value : null;
}

function numberValue(...values: unknown[]): number {
  for (const value of values) {
    if (typeof value === "number" && Number.isFinite(value)) {
      return value;
    }

    if (typeof value === "string" && value.trim() !== "") {
      const parsed = Number(value);
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }
  }

  return 0;
}

function nullableNumber(...values: unknown[]): number | null {
  for (const value of values) {
    if (typeof value === "number" && Number.isFinite(value)) {
      return value;
    }

    if (typeof value === "string" && value.trim() !== "") {
      const parsed = Number(value);
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }
  }

  return null;
}

function booleanValue(...values: unknown[]): boolean {
  return values.some((value) => value === true || value === "true" || value === 1);
}

function isoDateValue(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) {
      const date = new Date(value);
      return Number.isNaN(date.getTime()) ? value : date.toISOString();
    }

    if (typeof value === "number" && Number.isFinite(value)) {
      const millis = value > 10_000_000_000 ? value : value * 1000;
      return new Date(millis).toISOString();
    }
  }

  return null;
}

function mediaTypeValue(...values: unknown[]): InstagramMediaType {
  const raw = stringValue(...values).toLowerCase();

  if (raw === "1" || raw.includes("photo") || raw.includes("image")) {
    return "photo";
  }

  if (raw === "2" || raw.includes("video")) {
    return "video";
  }

  if (raw === "8" || raw.includes("album") || raw.includes("carousel")) {
    return "album";
  }

  return "unknown";
}

export function mapProfileResponse(payload: unknown): InstagramProfile {
  const record = firstRecord(payload);
  const counts = asRecord(record.counts);
  const edgeFollowedBy = asRecord(record.edge_followed_by);
  const edgeFollow = asRecord(record.edge_follow);
  const edgeMedia = asRecord(record.edge_owner_to_timeline_media);

  return {
    id: stringValue(record.pk, record.id, record.user_id),
    username: stringValue(record.username),
    fullName: stringValue(record.full_name, record.fullName, record.name),
    biography: stringValue(record.biography, record.bio),
    externalUrl: nullableString(record.external_url, record.externalUrl),
    profilePicUrl: nullableString(record.profile_pic_url, record.profilePicUrl, record.profile_pic_url_hd),
    isPrivate: booleanValue(record.is_private, record.isPrivate),
    isVerified: booleanValue(record.is_verified, record.isVerified),
    followerCount: numberValue(
      record.follower_count,
      record.followerCount,
      record.followers_count,
      record.followers,
      counts.follower_count,
      counts.followers,
      counts.followed_by,
      edgeFollowedBy.count
    ),
    followingCount: numberValue(
      record.following_count,
      record.followingCount,
      record.followings_count,
      record.following,
      counts.following_count,
      counts.following,
      counts.follows,
      edgeFollow.count
    ),
    mediaCount: numberValue(
      record.media_count,
      record.mediaCount,
      record.posts_count,
      record.posts,
      counts.media_count,
      counts.media,
      counts.posts,
      edgeMedia.count
    )
  };
}

function extractPostArray(payload: unknown): unknown[] {
  if (Array.isArray(payload)) {
    return payload;
  }

  const record = asRecord(payload);
  const data = record.data;
  const items = record.items;
  const posts = record.posts;

  if (Array.isArray(data)) {
    return data;
  }

  if (Array.isArray(items)) {
    return items;
  }

  if (Array.isArray(posts)) {
    return posts;
  }

  const dataRecord = asRecord(data);
  if (Array.isArray(dataRecord.items)) {
    return dataRecord.items;
  }

  return [];
}

function extractThumbnailUrl(record: Record<string, unknown>): string | null {
  // Direct fields
  const direct = nullableString(
    record.thumbnail_url,
    record.thumbnailUrl,
    record.image_url,
    record.display_url,
    record.displayUri
  );
  if (direct) return direct;

  // Instagram internal: image_versions2.candidates
  const imageVersions = asRecord(record.image_versions2);
  if (imageVersions) {
    const candidates = imageVersions.candidates;
    if (Array.isArray(candidates) && candidates.length > 0) {
      const first = asRecord(candidates[0]);
      const url = nullableString(first.url, first.link);
      if (url) return url;
    }
  }

  // Carousel album: first item's image
  const carouselMedia = record.carousel_media;
  if (Array.isArray(carouselMedia) && carouselMedia.length > 0) {
    const first = asRecord(carouselMedia[0]);
    const carouselVersions = asRecord(first.image_versions2);
    if (carouselVersions) {
      const candidates = carouselVersions.candidates;
      if (Array.isArray(candidates) && candidates.length > 0) {
        const c = asRecord(candidates[0]);
        const url = nullableString(c.url, c.link);
        if (url) return url;
      }
    }
    // fallback: direct thumbnail_url on carousel item
    const carouselThumb = nullableString(first.thumbnail_url, first.image_url, first.display_url);
    if (carouselThumb) return carouselThumb;
  }

  return null;
}

/**
 * URL of the video itself. Null on a photo post.
 *
 * The raw API returns `video_versions[]` (largest resolution first). A
 * carousel holds video on its children rather than the parent, so the first
 * child with a video is used as the representative (matching the thumbnail
 * extraction, which is also pinned to the first item).
 */
function extractVideoUrl(record: Record<string, unknown>): string | null {
  const direct = nullableString(record.video_url, record.videoUrl);
  if (direct) return direct;

  const versions = record.video_versions;
  if (Array.isArray(versions) && versions.length > 0) {
    const first = asRecord(versions[0]);
    const url = nullableString(first.url, first.link);
    if (url) return url;
  }

  const carouselMedia = record.carousel_media;
  if (Array.isArray(carouselMedia)) {
    for (const item of carouselMedia) {
      const child = asRecord(item);
      const childDirect = nullableString(child.video_url);
      if (childDirect) return childDirect;

      const childVersions = child.video_versions;
      if (Array.isArray(childVersions) && childVersions.length > 0) {
        const first = asRecord(childVersions[0]);
        const url = nullableString(first.url, first.link);
        if (url) return url;
      }
    }
  }

  return null;
}

/**
 * Post id. Instagram can return `pk` as a JSON number, which loses precision
 * past 2^53 at `JSON.parse` time. The string form (e.g. a "pk_userid" style
 * id) is preferred when present, keeping only the pk portion for an exact value.
 */
function postIdValue(pk: unknown, id: unknown): string {
  if (typeof pk === "string" && pk) return pk.split("_")[0];
  if (typeof id === "string" && id) return id.split("_")[0];
  return stringValue(pk, id);
}

export function mapPostsResponse(payload: unknown): InstagramPost[] {
  return extractPostArray(payload).map((item) => {
    const record = asRecord(item);
    const caption = asRecord(record.caption);

    return {
      id: postIdValue(record.pk, record.id),
      code: nullableString(record.code, record.shortcode),
      caption: stringValue(record.caption_text, record.captionText, caption.text, record.title),
      mediaType: mediaTypeValue(record.media_type, record.mediaType, record.product_type),
      thumbnailUrl: extractThumbnailUrl(record),
      takenAt: isoDateValue(record.taken_at, record.takenAt, record.created_at),
      // A post with likes hidden returns a placeholder rather than the real
      // count upstream (observed to always be 3). Passing it through as a
      // number would show a false count — see the comment on
      // InstagramPost.likeCount in types.ts.
      likeCount: booleanValue(record.like_and_view_counts_disabled)
        ? null
        : nullableNumber(record.like_count, record.likeCount, record.likes),
      ...(booleanValue(record.like_and_view_counts_disabled) ? { likeCountHidden: true } : {}),
      commentCount: nullableNumber(record.comment_count, record.commentCount, record.comments),
      username: nullableString(record.username, (record.user as Record<string, unknown> | null)?.username),
      fullName: nullableString(record.full_name, (record.user as Record<string, unknown> | null)?.full_name),
      videoUrl: extractVideoUrl(record)
    };
  });
}

// ---------------------------------------------------------------------------
// Direct Messages
// ---------------------------------------------------------------------------

export function mapInbox(payload: unknown): InboxResponse {
  // The inbox/pending/spam endpoints can come back in different shapes:
  // - inbox: { items: [...], next_cursor: "..." }
  // - requests / pending: [...] (raw array)
  if (Array.isArray(payload)) {
    return {
      threads: payload.map(mapThread),
      nextCursor: null
    };
  }

  const record = asRecord(payload);
  const rawItems: unknown[] = Array.isArray(record.items) ? record.items : Array.isArray(record.threads) ? record.threads : [];

  return {
    threads: rawItems.map(mapThread),
    nextCursor: typeof record.next_cursor === "string" ? record.next_cursor : null
  };
}

function mapThread(item: unknown): DirectThread {
  const t = asRecord(item);
  const rawUsers: unknown[] = Array.isArray(t.users) ? t.users : [];
  const rawMessages: unknown[] = Array.isArray(t.messages) ? t.messages : [];
  const firstMsg = rawMessages.length > 0 ? asRecord(rawMessages[0]) : null;

  const embeddedMessages: DirectMessage[] | null =
    rawMessages.length > 0
      ? rawMessages.map((msg: unknown) => {
          const m = asRecord(msg);
          return {
            // item_id is the direct_v2 message id; without it every message's
            // id would come out empty and duplicate a UI list's React keys.
            id: stringValue(m.id, m.pk, m.message_id, m.item_id),
            text: nullableString(m.text, m.content),
            userId: stringValue(m.user_id, m.userId, m.sender_id),
            username: stringValue(m.username, m.sender_name),
            timestamp: isoDateValue(m.timestamp, m.created_at, m.taken_at)
          };
        })
      : null;

  return {
    threadId: stringValue(t.thread_id, t.id, t.pk),
    title: nullableString(t.thread_title, t.title),
    users: rawUsers.map((u: unknown) => {
      const user = asRecord(u);
      return {
        pk: stringValue(user.pk, user.id),
        username: stringValue(user.username),
        fullName: nullableString(user.full_name, user.fullName),
        profilePicUrl: nullableString(user.profile_pic_url, user.profilePicUrl)
      };
    }),
    lastActivityAt: isoDateValue(t.last_activity_at, t.lastActivityAt, t.timestamp),
    unreadCount: numberValue(t.unread_count, t.unreadCount, 0),
    previewMessage: firstMsg ? nullableString(firstMsg.text, firstMsg.content) : null,
    embeddedMessages
  };
}

export function mapMessages(payload: unknown): { messages: DirectMessage[]; nextCursor: string | null } {
  const record = asRecord(payload);
  const rawItems: unknown[] = Array.isArray(record.items) ? record.items : Array.isArray(record.messages) ? record.messages : [];

  return {
    messages: rawItems.map((item) => {
      const m = asRecord(item);
      return {
        id: stringValue(m.id, m.pk, m.message_id, m.item_id),
        text: nullableString(m.text, m.content),
        userId: stringValue(m.user_id, m.userId, m.sender_id),
        username: stringValue(m.username, m.sender_name),
        timestamp: isoDateValue(m.timestamp, m.created_at, m.taken_at)
      };
    }),
    nextCursor: typeof record.next_cursor === "string" ? record.next_cursor : null
  };
}

export function mapSentMessage(payload: unknown): DirectMessage {
  const m = asRecord(payload);
  return {
    id: stringValue(m.id, m.pk, m.message_id, m.item_id),
    text: nullableString(m.text, m.content),
    userId: stringValue(m.user_id, m.userId, m.sender_id),
    username: stringValue(m.username, m.sender_name),
    timestamp: isoDateValue(m.timestamp, m.created_at, m.taken_at) ?? new Date().toISOString()
  };
}

export function mapFollowList(payload: unknown): FollowListResponse {
  const record = asRecord(payload);
  const rawUsers: unknown[] =
    Array.isArray(record.items) ? record.items : Array.isArray(record.users) ? record.users : [];

  return {
    users: rawUsers.map((item) => {
      const u = asRecord(item);
      return {
        pk: stringValue(u.pk, u.id),
        username: stringValue(u.username),
        fullName: stringValue(u.full_name, u.fullName),
        profilePicUrl: nullableString(u.profile_pic_url, u.profilePicUrl),
        isPrivate: booleanValue(u.is_private, u.isPrivate),
        isVerified: booleanValue(u.is_verified, u.isVerified)
      };
    }),
    nextCursor: typeof record.next_cursor === "string" ? record.next_cursor : null
  };
}

// ---------------------------------------------------------------------------
// Insights
// ---------------------------------------------------------------------------

/** Numeric value, or null when missing/wrong-typed. Distinguishes "unset" from 0. */
function numOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Common extra numbers shared by the post-grid node and the single-post node. */
export function mapTopPostNode(tp: Record<string, unknown>): TopPostInsight {
  const img = tp.image as Record<string, unknown> | null;
  return {
    mediaId: String(tp.instagram_media_id ?? ""),
    imageUrl:
      typeof img?.uri === "string" ? img.uri : typeof tp.image_url === "string" ? tp.image_url : null,
    likeCount: Number(tp.like_count ?? 0),
    commentCount: Number(tp.comment_count ?? 0),
    engagement: Number(tp.engagement ?? 0),
    saveCount: numOrNull(tp.save_count),
    shareCount: numOrNull(tp.share_count),
    reachCount: numOrNull(tp.reach_count),
    impressionCount: numOrNull(tp.impression_count),
    videoViewCount: numOrNull(tp.video_view_count),
    mediaType: typeof tp.instagram_media_type === "string" ? tp.instagram_media_type : null,
    creationTime: numOrNull(tp.creation_time)
  };
}

export function mapAccountInsights(payload: unknown): AccountInsights {
  const d = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
  const status = (d.status as Record<string, unknown>) ?? {};
  const insights = (d.account_insights_unit as Record<string, unknown>) ?? {};
  const followers = (d.followers_unit as Record<string, unknown>) ?? {};
  const topPosts = (d.top_posts_unit as Record<string, unknown>) ?? {};

  const followersState = String(followers.followers_unit_state ?? "");
  const notEnoughFollowers = followersState === "NOT_ENOUGH_FOLLOWERS";

  const genderGraph: { label: string; value: number }[] = [];
  const rawGender = followers.gender_graph as Record<string, unknown> | null;
  if (rawGender?.data_points && Array.isArray(rawGender.data_points)) {
    for (const pt of rawGender.data_points) {
      const p = pt as Record<string, unknown>;
      genderGraph.push({ label: String(p.label ?? ""), value: Number(p.value ?? 0) });
    }
  }

  const ageGraph: { label: string; value: number }[] = [];
  const rawAge = followers.all_followers_age_graph as Record<string, unknown> | null;
  if (rawAge?.data_points && Array.isArray(rawAge.data_points)) {
    for (const pt of rawAge.data_points) {
      const p = pt as Record<string, unknown>;
      ageGraph.push({ label: String(p.label ?? ""), value: Number(p.value ?? 0) });
    }
  }

  const topLocations: { name: string; value: number }[] = [];
  const citiesGraph = followers.followers_top_cities_graph as Record<string, unknown> | null;
  const countriesGraph = followers.followers_top_countries_graph as Record<string, unknown> | null;
  for (const graph of [citiesGraph, countriesGraph]) {
    if (graph?.data_points && Array.isArray(graph.data_points)) {
      for (const pt of graph.data_points) {
        const p = pt as Record<string, unknown>;
        topLocations.push({ name: String(p.label ?? ""), value: Number(p.value ?? 0) });
      }
    }
  }

  const topPostsList: AccountInsights["topPosts"] = [];
  const topPostsContainer = topPosts.top_posts as Record<string, unknown> | null;
  if (topPostsContainer) {
    // Account insights returns { edges: [{ node: {...} }] }
    const edges = topPostsContainer.edges as unknown[] | undefined;
    const rawList = (edges && Array.isArray(edges)) ? edges : (Array.isArray(topPostsContainer) ? topPostsContainer : null);
    if (rawList) {
      for (const item of rawList) {
        const e = item as Record<string, unknown>;
        const tp = (e.node ?? e) as Record<string, unknown>;
        topPostsList.push(mapTopPostNode(tp));
      }
    }
  }

  return {
    hasInsights: Boolean(status.has_insights),
    accountType: String(status.account_type ?? ""),
    profileVisits: Number(insights.profile_visits_metric_count ?? 0),
    profileVisitsDelta: Number(insights.profile_visits_metric_delta ?? 0),
    websiteVisits: Number(insights.website_visits_metric_count ?? 0),
    websiteVisitsDelta: Number(insights.website_visits_metric_delta ?? 0),
    followerCount: Number(followers.follower_count ?? 0),
    followerDelta: Number(followers.followers_delta_from_last_week ?? 0),
    genderGraph,
    ageGraph,
    topLocations,
    topPosts: topPostsList,
    notEnoughFollowers
  };
}

/**
 * Engagement fallback used to sort/validate top posts.
 * Uses `engagement` when positive, otherwise `likeCount + commentCount` (for
 * when upstream returns empty data with `engagement` at 0).
 */
function engagementScore(post: TopPostInsight): number {
  return post.engagement > 0 ? post.engagement : post.likeCount + post.commentCount;
}

/**
 * Whether the engagement fallback value is at least 1 — useful for detecting
 * a single, worthless post (0 likes, 0 comments) returned as filler data.
 */
export function hasMeaningfulEngagement(post: TopPostInsight): boolean {
  return engagementScore(post) >= 1;
}

/**
 * Sort by engagement descending, taking the top N (default 6). Ties break on
 * newest first. Does not mutate the input array.
 */
export function pickTopEngagementPosts(posts: TopPostInsight[], limit = 6): TopPostInsight[] {
  return [...posts]
    .sort((a, b) => {
      const diff = engagementScore(b) - engagementScore(a);
      if (diff !== 0) return diff;
      return (b.creationTime ?? 0) - (a.creationTime ?? 0);
    })
    .slice(0, limit);
}

// ---------------------------------------------------------------------------
// Media insights (single post)
// ---------------------------------------------------------------------------

/**
 * Flatten every numeric leaf under `inline_insights_node` into a dot-separated
 * path.
 *
 * Instagram renames/renests fields on this GraphQL response without notice, so
 * a mapper that only knows a fixed set of field names silently drops renamed
 * metrics. Collecting every numeric leaf means unknown metrics still reach the
 * caller.
 */
function flattenNumericLeaves(
  value: unknown,
  prefix: string,
  out: Record<string, number>,
  depth: number
): void {
  if (depth > 6 || Object.keys(out).length >= 200) return;

  if (typeof value === "number" && Number.isFinite(value)) {
    if (prefix) out[prefix] = value;
    return;
  }

  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      // {name, value} shaped elements use the name (not the index) as the
      // path segment, for stability.
      const rec = item && typeof item === "object" ? (item as Record<string, unknown>) : null;
      const label = rec && typeof rec.name === "string" ? rec.name : String(index);
      flattenNumericLeaves(item, prefix ? `${prefix}.${label}` : label, out, depth + 1);
    });
    return;
  }

  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (key === "name") continue; // already folded into the path
      flattenNumericLeaves(child, prefix ? `${prefix}.${key}` : key, out, depth + 1);
    }
  }
}

/**
 * Normalize to a `[{name,value}]` list. Real responses nest this under
 * `nodes`/`actions` (e.g. `{surfaces:{nodes:[...]}}`), so wrappers are peeled
 * off recursively.
 */
function toNamedValues(value: unknown): { name: string; value: number }[] {
  if (!value || typeof value !== "object") return [];

  if (Array.isArray(value)) {
    const result: { name: string; value: number }[] = [];
    for (const item of value) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      if (typeof rec.value !== "number") continue;
      result.push({ name: String(rec.name ?? ""), value: rec.value });
    }
    return result;
  }

  const rec = value as Record<string, unknown>;
  if (rec.nodes !== undefined) return toNamedValues(rec.nodes);
  if (rec.actions !== undefined) return toNamedValues(rec.actions);
  return [];
}

/**
 * Post caption. This field can be a string, `{text}`, or absent entirely.
 * **Falls back to null rather than fetching it** — an extra call just for the
 * caption would double the `ads/graphql/` call volume for that post.
 */
function captionText(value: unknown): string | null {
  if (typeof value === "string") return value.trim() || null;
  const rec = value && typeof value === "object" ? (value as Record<string, unknown>) : null;
  if (rec && typeof rec.text === "string") return rec.text.trim() || null;
  return null;
}

/** `{value}` directly, otherwise the sum of `nodes`. Null if neither is present. */
function totalOf(part: unknown): number | null {
  if (!part || typeof part !== "object") return null;
  const direct = (part as Record<string, unknown>).value;
  if (typeof direct === "number") return direct;
  const named = toNamedValues(part);
  if (named.length === 0) return null;
  return named.reduce((sum, item) => sum + item.value, 0);
}

export function mapMediaInsights(payload: unknown): MediaInsights {
  const media =
    payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
  const node = (media.inline_insights_node as Record<string, unknown>) ?? {};
  const metricsNode = (node.metrics as Record<string, unknown>) ?? {};
  const img = media.image as Record<string, unknown> | null;

  const metrics: Record<string, number> = {};
  flattenNumericLeaves(node, "", metrics, 0);

  const reach = (metricsNode.reach as Record<string, unknown>) ?? {};
  const impressions = (metricsNode.impressions as Record<string, unknown>) ?? {};
  const shareCountNode = (metricsNode.share_count as Record<string, unknown>) ?? {};

  // Share count arrives split as {post:{value,nodes}, tray:{nodes:[...]}}.
  // Whichever part has a direct value uses that; the rest sum their nodes.
  let shareCount = 0;
  for (const part of Object.values(shareCountNode)) {
    shareCount += totalOf(part) ?? 0;
  }

  // Follower breakdown of reach: an older shape with follow_status.followers
  // directly, and a newer shape with follow_status.nodes.[FOLLOWER|NON_FOLLOWER].
  const followStatus = (reach.follow_status as Record<string, unknown>) ?? {};
  const followNodes = toNamedValues(followStatus);
  const reachFollowers =
    numOrNull(followStatus.followers) ??
    followNodes.find((n) => n.name === "FOLLOWER")?.value ??
    null;
  const reachNonFollowers =
    numOrNull(followStatus.non_followers) ??
    followNodes.find((n) => n.name === "NON_FOLLOWER")?.value ??
    null;

  return {
    mediaId: String(media.instagram_media_id ?? media.id ?? ""),
    mediaType:
      typeof media.instagram_media_type === "string" ? media.instagram_media_type : null,
    imageUrl: typeof img?.uri === "string" ? img.uri : null,
    creationTime: numOrNull(media.creation_time),
    state: typeof node.state === "string" ? node.state : null,
    likeCount: Number(media.like_count ?? 0),
    commentCount: Number(media.comment_count ?? 0),
    saveCount: Number(media.save_count ?? metricsNode.save_count ?? 0),
    shareCount,
    reach: Number(reach.value ?? metricsNode.reach_count ?? 0),
    reachFollowers,
    reachNonFollowers,
    impressions: Number(impressions.value ?? metricsNode.impression_count ?? 0),
    impressionSurfaces: toNamedValues(impressions.surfaces),
    profileVisits: Number(metricsNode.owner_profile_views_count ?? 0),
    follows: Number(metricsNode.owner_account_follows_count ?? 0),
    videoViews: numOrNull(media.video_view_count ?? metricsNode.video_view_count),
    profileActions: toNamedValues(metricsNode.profile_actions),
    metrics,
    // Hashtag-driven impressions land on a separate node from
    // impressions.surfaces (observed shape: metrics.hashtags_impressions.organic.value
    // / .hashtags.count).
    hashtagImpressions: numOrNull(
      (
        ((metricsNode.hashtags_impressions as Record<string, unknown>)?.organic as Record<
          string,
          unknown
        >)?.value
      )
    ),
    hashtagCount: numOrNull(
      (
        ((metricsNode.hashtags_impressions as Record<string, unknown>)?.hashtags as Record<
          string,
          unknown
        >)?.count
      )
    ),
    caption: captionText(media.caption ?? media.caption_text ?? media.title)
  };
}
