export type InstagramMediaType = "photo" | "video" | "album" | "unknown";

export type InstagramProfile = {
  id: string;
  username: string;
  fullName: string;
  biography: string;
  externalUrl: string | null;
  profilePicUrl: string | null;
  isPrivate: boolean;
  isVerified: boolean;
  followerCount: number;
  followingCount: number;
  mediaCount: number;
};

export type InstagramPost = {
  id: string;
  code: string | null;
  caption: string;
  mediaType: InstagramMediaType;
  thumbnailUrl: string | null;
  takenAt: string | null;
  /**
   * Like count. **null on a post with likes hidden.**
   *
   * When Instagram hides the like count on a post, the upstream response
   * returns a small placeholder rather than the real number (observed to
   * always be 3). Treating it as a real number would show a false count and
   * would pollute any aggregate/average built from it.
   */
  likeCount: number | null;
  /** Upstream reports the like count as hidden; show "hidden", not a number. */
  likeCountHidden?: boolean;
  commentCount: number | null;
  username: string | null;
  fullName: string | null;
  /**
   * URL of the video itself (reels/video posts only; null for photos).
   *
   * Issued by Instagram's CDN as a signed URL that **expires in a few
   * hours**. Do not store it for later use — download it immediately after
   * fetching if you need to keep a copy (the CDN does not allow CORS, so a
   * browser cannot save it directly either).
   */
  videoUrl: string | null;
};

export type InstagramUploadResult = {
  id: string;
  code: string | null;
  status: string;
  mediaType: InstagramMediaType;
  url?: string;
};

// ---------------------------------------------------------------------------
// Insights
// ---------------------------------------------------------------------------

/**
 * Sort order, timeframe and post-type values the post-grid insights query
 * accepts. Transcribed from what `ads/graphql/` enumerates upstream.
 */
export const INSIGHTS_DATA_ORDERINGS = [
  "REACH_COUNT",
  "LIKE_COUNT",
  "FOLLOW",
  "SHARE_COUNT",
  "BIO_LINK_CLICK",
  "COMMENT_COUNT",
  "IMPRESSION_COUNT",
  "PROFILE_VIEW",
  "VIDEO_VIEW_COUNT",
  "SAVE_COUNT"
] as const;

export const INSIGHTS_TIME_FRAMES = [
  "ONE_WEEK",
  "ONE_MONTH",
  "THREE_MONTHS",
  "SIX_MONTHS",
  "ONE_YEAR",
  "TWO_YEARS"
] as const;

export const INSIGHTS_POST_TYPES = ["ALL", "CAROUSEL_V2", "IMAGE", "SHOPPING", "VIDEO"] as const;

export type InsightsDataOrdering = (typeof INSIGHTS_DATA_ORDERINGS)[number];
export type InsightsTimeFrame = (typeof INSIGHTS_TIME_FRAMES)[number];
export type InsightsPostType = (typeof INSIGHTS_POST_TYPES)[number];

export type FeedInsightsOptions = {
  dataOrdering?: InsightsDataOrdering;
  timeframe?: InsightsTimeFrame;
  postType?: InsightsPostType;
};

export type AccountInsights = {
  hasInsights: boolean;
  accountType: string;
  profileVisits: number;
  profileVisitsDelta: number;
  websiteVisits: number;
  websiteVisitsDelta: number;
  followerCount: number;
  followerDelta: number;
  genderGraph: { label: string; value: number }[];
  ageGraph: { label: string; value: number }[];
  topLocations: { name: string; value: number }[];
  topPosts: TopPostInsight[];
  notEnoughFollowers: boolean;
};

export type TopPostInsight = {
  mediaId: string;
  imageUrl: string | null;
  likeCount: number;
  commentCount: number;
  engagement: number;
  /** Extra numbers present on a post-grid node; presence depends on Instagram's response. */
  saveCount: number | null;
  shareCount: number | null;
  reachCount: number | null;
  impressionCount: number | null;
  videoViewCount: number | null;
  mediaType: string | null;
  creationTime: number | null;
};

/**
 * Single-post insights (equivalent of the in-app insights sheet).
 *
 * The GraphQL field names can change on Instagram's side, so known numbers get
 * their own field and everything else lands in `metrics` (dot-separated path
 * → number) so nothing is silently dropped when Instagram renames a field.
 */
export type MediaInsights = {
  mediaId: string;
  mediaType: string | null;
  imageUrl: string | null;
  creationTime: number | null;
  /** Insight aggregation state (e.g. AVAILABLE). */
  state: string | null;
  likeCount: number;
  commentCount: number;
  saveCount: number;
  shareCount: number;
  reach: number;
  reachFollowers: number | null;
  reachNonFollowers: number | null;
  impressions: number;
  /** Impression breakdown by surface (home, profile, hashtag, explore, etc). */
  impressionSurfaces: { name: string; value: number }[];
  profileVisits: number;
  follows: number;
  videoViews: number | null;
  /** Profile-page action breakdown (link clicks, etc). */
  profileActions: { name: string; value: number }[];
  /** Every numeric metric under inline_insights_node (dot-separated path → value). */
  metrics: Record<string, number>;
  /**
   * Impressions attributed to hashtags. Arrives on a separate node from
   * `impressionSurfaces`, hence tracked individually.
   */
  hashtagImpressions: number | null;
  /** Number of hashtags attached to the post (not impression count). */
  hashtagCount: number | null;
  /**
   * Post caption. Present when Instagram returns it, which is not always.
   * **Do not fetch it separately if missing** — spending an extra call just
   * for the caption doubles the `ads/graphql/` call volume for that post.
   */
  caption: string | null;
};

// ---------------------------------------------------------------------------
// Direct Messages
// ---------------------------------------------------------------------------

export type DirectThread = {
  threadId: string;
  title: string | null;
  /**
   * The thread's other participant(s). `fullName` is Instagram's display
   * name and is null when unset.
   */
  users: { pk: string; username: string; fullName: string | null; profilePicUrl: string | null }[];
  lastActivityAt: string | null;
  unreadCount: number;
  previewMessage: string | null;
  embeddedMessages: DirectMessage[] | null;
};

export type DirectMessage = {
  id: string;
  text: string | null;
  userId: string;
  username: string;
  timestamp: string | null;
};

export type InboxResponse = {
  threads: DirectThread[];
  nextCursor: string | null;
};

// ---------------------------------------------------------------------------
// Followers / Following
// ---------------------------------------------------------------------------

export type InstagramUser = {
  pk: string;
  username: string;
  fullName: string;
  profilePicUrl: string | null;
  isPrivate: boolean;
  isVerified: boolean;
};

export type FollowListResponse = {
  users: InstagramUser[];
  nextCursor: string | null;
};
