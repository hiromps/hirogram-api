import { InstagramApiError } from "./errors.js";
import type { InstagramContext } from "./context.js";
import { mapHashtagMedia, mapHashtagResults } from "./hashtag-mappers.js";
import type { HashtagResult } from "./hashtag-types.js";
import {
  mapAccountInsights,
  mapFollowList,
  mapInbox,
  mapMediaInsights,
  mapMessages,
  mapPostsResponse,
  mapProfileResponse,
  mapSentMessage,
  mapTopPostNode
} from "./mappers.js";
import type {
  AccountInsights,
  DirectMessage,
  FollowListResponse,
  InboxResponse,
  InstagramPost,
  InstagramProfile,
  InstagramUploadResult,
  MediaInsights
} from "./types.js";
import * as nativeAccount from "./private/account.js";
import * as nativeComments from "./private/comments.js";
import * as nativeDirect from "./private/direct.js";
import * as nativeFriendships from "./private/friendships.js";
import type { FriendshipResult } from "./private/friendships.js";
import * as nativeHashtags from "./private/hashtags.js";
import * as nativeInsights from "./private/insights.js";
import type { FeedInsightsOptions } from "./private/insights.js";
import * as nativeLikes from "./private/likes.js";
import * as nativeUpload from "./private/media/upload.js";
import * as nativeUsers from "./private/users.js";

/**
 * A single account's client: every method acts on the account bound by the
 * {@link InstagramContext} passed to {@link createHirogramClient}.
 */
export type HirogramClient = ReturnType<typeof createHirogramClient>;

export type SourceMedia = { bytes: Buffer; contentType: string };

export type AccountEditFields = {
  biography?: string;
  externalUrl?: string | null;
};

export type CurrentAccountInfo = {
  biography: string;
  externalUrl: string | null;
};

export type PostedComment = {
  pk: string;
  text: string;
};

export type GetAllUserPostsOptions = {
  onProgress?: (fetched: number, total: number) => void;
};

function requiresSessionError(): InstagramApiError {
  return new InstagramApiError({
    code: "UNAUTHORIZED",
    status: 401,
    retryable: false,
    message: "セッションに自分のユーザーIDがありません。ログインをやり直してください。"
  });
}

/**
 * Detect Instagram silently no-op'ing a follow/unfollow.
 *
 * Instagram can answer a follow/unfollow from a restricted account with
 * HTTP 200 + `{"status":"ok"}` while the relationship never actually
 * changed. Treating that as success would record an action that did not
 * happen, so the resulting state is always checked.
 */
function assertFriendshipApplied(kind: "follow" | "unfollow", userId: string, result: FriendshipResult): void {
  if (nativeFriendships.isFriendshipApplied(kind, result)) return;

  console.error(
    `[hirogram-api] ${kind}が上流で反映されませんでした (user_id=${userId}, parsed=${result.parsed}):`,
    JSON.stringify(result.raw)?.slice(0, 500)
  );

  throw new InstagramApiError({
    code: "UNKNOWN",
    status: 200,
    retryable: false,
    message:
      kind === "follow"
        ? "Instagramがフォローを受け付けませんでした。アカウントに制限がかかっている可能性があります。"
        : "Instagramがフォロー解除を受け付けませんでした。アカウントに制限がかかっている可能性があります。"
  });
}

/** Tolerates both "3609..." and "3609..._123" forms; GraphQL wants only the pk part. */
function toMediaPk(mediaId: string): string {
  return mediaId.split("_")[0];
}

async function searchHashtagsChain(
  q: string,
  context: InstagramContext["context"]
): Promise<HashtagResult[]> {
  try {
    const results = mapHashtagResults(await nativeHashtags.searchTags(q, context));
    if (results.length > 0) return results;
  } catch {
    // fall through to the next strategy
  }
  try {
    const results = mapHashtagResults(await nativeHashtags.topSearch(q, context));
    if (results.length > 0) return results;
  } catch {
    // fall through to the last-resort echo below
  }
  return [{ name: q, mediaCount: 0 }];
}

/**
 * Build a client bound to one Instagram account.
 *
 * Every method uses the session `context` was resolved with — see
 * {@link import("./context.js").resolveInstagramContext}.
 */
export function createHirogramClient(session: InstagramContext) {
  const ctx = session.context;

  return {
    // -------------------------------------------------------------------
    // Users / profile
    // -------------------------------------------------------------------

    async getUserByUsername(username: string): Promise<InstagramProfile> {
      return mapProfileResponse(await nativeUsers.getUserByUsername(username, ctx));
    },

    async searchUsers(query: string): Promise<InstagramProfile[]> {
      const payload = await nativeUsers.searchUsers(query, ctx);

      if (Array.isArray(payload)) {
        return payload.map(mapProfileResponse);
      }
      if (payload && typeof payload === "object" && Array.isArray((payload as Record<string, unknown>).users)) {
        return ((payload as Record<string, unknown>).users as unknown[]).map((u) => mapProfileResponse(u));
      }
      return [];
    },

    async getUserPosts(username: string, amount: number): Promise<InstagramPost[]> {
      // Instagram's feed endpoint is keyed by numeric id, so the username has
      // to be resolved first.
      const userId = await nativeUsers.resolveUserId(username, ctx);
      const payload = await nativeUsers.getUserFeed(userId, ctx, { count: amount });
      return mapPostsResponse(payload);
    },

    /**
     * Fetch a user's whole feed, paginating until `maxAmount` is reached or
     * Instagram runs out of pages.
     */
    async getAllUserPosts(
      username: string,
      maxAmount: number = 100,
      options: GetAllUserPostsOptions = {}
    ): Promise<InstagramPost[]> {
      const all: InstagramPost[] = [];
      const seenIds = new Set<string>();
      let cursor: string | null = null;
      const batchSize = 50;

      const targetUserId = await nativeUsers.resolveUserId(username, ctx);

      while (all.length < maxAmount) {
        const payload: unknown = await nativeUsers.getUserFeed(targetUserId, ctx, {
          count: batchSize,
          cursor
        });

        const batch = mapPostsResponse(payload);
        if (batch.length === 0) break;

        // Some upstream cursors overlap and would otherwise duplicate posts.
        const fresh = batch.filter((post) => post.id && !seenIds.has(post.id));
        for (const post of fresh) seenIds.add(post.id);
        if (fresh.length === 0) break;
        all.push(...fresh);

        options.onProgress?.(all.length, maxAmount);

        const record = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : null;
        const nextCursor = record?.next_cursor ?? record?.cursor;
        if (nextCursor && typeof nextCursor === "string" && nextCursor !== cursor) {
          cursor = nextCursor;
        } else {
          break;
        }
      }

      return all.slice(0, maxAmount);
    },

    // -------------------------------------------------------------------
    // Account
    // -------------------------------------------------------------------

    async editAccount(fields: AccountEditFields): Promise<CurrentAccountInfo> {
      const updated = await nativeAccount.editProfile(fields, ctx);

      // Instagram may silently reject an external_url (common for business
      // accounts, or URLs its abuse filter dislikes) and answer 200 with the
      // old value. Comparing what came back is the only way to notice.
      if (fields.externalUrl !== undefined) {
        const expected = fields.externalUrl || null;
        if (updated.externalUrl !== expected) {
          throw new InstagramApiError({
            code: "FORBIDDEN",
            status: 403,
            retryable: false,
            message:
              "WebサイトのURLを変更できませんでした。Instagram側で制限されている可能性があります。Instagramアプリから直接変更してください。"
          });
        }
      }

      return { biography: updated.biography, externalUrl: updated.externalUrl };
    },

    async getCurrentAccount(): Promise<CurrentAccountInfo> {
      const account = await nativeAccount.getCurrentAccount(ctx);
      return { biography: account.biography, externalUrl: account.externalUrl };
    },

    // -------------------------------------------------------------------
    // Followers / following
    // -------------------------------------------------------------------

    async getFollowers(userId: string, cursor?: string): Promise<FollowListResponse> {
      return mapFollowList(await nativeUsers.getFollowers(userId, ctx, { cursor }));
    },

    async getFollowing(userId: string, cursor?: string): Promise<FollowListResponse> {
      return mapFollowList(await nativeUsers.getFollowing(userId, ctx, { cursor }));
    },

    /** Follow accepts a single userId; batch/bulk following is out of scope for this package. */
    async followUser(userId: string): Promise<void> {
      const result = await nativeFriendships.followUser(userId, ctx);
      assertFriendshipApplied("follow", userId, result);
    },

    /** Unfollow accepts a single userId; batch/bulk unfollowing is out of scope for this package. */
    async unfollowUser(userId: string): Promise<void> {
      const result = await nativeFriendships.unfollowUser(userId, ctx);
      assertFriendshipApplied("unfollow", userId, result);
    },

    async likeMedia(mediaId: string): Promise<void> {
      await nativeLikes.likeMedia(mediaId, ctx);
    },

    async unlikeMedia(mediaId: string): Promise<void> {
      await nativeLikes.unlikeMedia(mediaId, ctx);
    },

    // -------------------------------------------------------------------
    // Comments
    // -------------------------------------------------------------------

    async postComment(mediaId: string, text: string, replyToCommentPk?: string): Promise<PostedComment> {
      const payload = await nativeComments.postComment(mediaId, text, ctx, replyToCommentPk);

      const record = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
      // Instagram nests the created comment under `comment`.
      const comment =
        record.comment && typeof record.comment === "object" ? (record.comment as Record<string, unknown>) : record;

      return {
        pk: String(comment.pk ?? comment.id ?? ""),
        text: typeof comment.text === "string" ? comment.text : text
      };
    },

    // -------------------------------------------------------------------
    // Uploads
    // -------------------------------------------------------------------

    async uploadPhoto(file: SourceMedia, caption?: string): Promise<InstagramUploadResult> {
      return nativeUpload.publishToFeed(file, caption?.trim() ?? "", ctx);
    },

    async uploadVideo(file: SourceMedia, caption?: string): Promise<InstagramUploadResult> {
      return nativeUpload.publishToFeed(file, caption?.trim() ?? "", ctx);
    },

    async uploadStory(file: SourceMedia): Promise<InstagramUploadResult> {
      return nativeUpload.publishToStory(file, ctx);
    },

    async uploadAlbum(files: SourceMedia[], caption?: string): Promise<InstagramUploadResult> {
      return nativeUpload.publishAlbum(files, caption?.trim() ?? "", ctx);
    },

    // -------------------------------------------------------------------
    // Direct messages
    // -------------------------------------------------------------------

    async getInbox(cursor?: string): Promise<InboxResponse> {
      return mapInbox(await nativeDirect.getInbox(ctx, { cursor }));
    },

    async getMessages(threadId: string, cursor?: string): Promise<{ messages: DirectMessage[]; nextCursor: string | null }> {
      return mapMessages(await nativeDirect.getThread(threadId, ctx, { cursor }));
    },

    async sendMessage(threadId: string, text: string): Promise<DirectMessage> {
      return mapSentMessage(await nativeDirect.sendText(threadId, text, ctx));
    },

    async getRequests(cursor?: string): Promise<InboxResponse> {
      return mapInbox(await nativeDirect.getPendingInbox(ctx, { cursor }));
    },

    async getSpamInbox(cursor?: string): Promise<InboxResponse> {
      return mapInbox(await nativeDirect.getSpamInbox(ctx, { cursor }));
    },

    async getRequestsPreview(): Promise<{ pendingRequestsTotal: number }> {
      return { pendingRequestsTotal: await nativeDirect.getPendingRequestsCount(ctx) };
    },

    async approveRequest(threadId: string): Promise<void> {
      await nativeDirect.approveThread(threadId, ctx);
    },

    /** Instagram has no separate "reject" action; declining hides the thread. */
    async declineRequest(threadId: string): Promise<void> {
      await nativeDirect.hideThread(threadId, ctx);
    },

    // -------------------------------------------------------------------
    // Insights (professional accounts only)
    // -------------------------------------------------------------------

    async getAccountInsights(): Promise<AccountInsights> {
      return mapAccountInsights(await nativeInsights.getAccountInsights(ctx));
    },

    async getFeedInsights(options: FeedInsightsOptions = {}): Promise<AccountInsights["topPosts"]> {
      const payload = await nativeInsights.getFeedInsights(ctx, options);
      return payload.map((item: unknown) => {
        const e = item as Record<string, unknown>;
        return mapTopPostNode((e.node ?? e) as Record<string, unknown>);
      });
    },

    /**
     * Own recent posts, in upload order (newest first).
     *
     * Unlike {@link getFeedInsights}, which the insights grid can only order
     * by a metric, this reflects actual posting order — useful when you want
     * to look at posts that *didn't* perform well, which a metric-sorted
     * grid buries.
     */
    async getOwnRecentPosts(amount: number): Promise<InstagramPost[]> {
      const ownPk = ctx.session.dsUserId;
      if (!ownPk) throw requiresSessionError();

      const payload = await nativeUsers.getUserFeed(ownPk, ctx, { count: amount });
      return mapPostsResponse(payload);
    },

    async getMediaInsights(mediaId: string): Promise<MediaInsights> {
      return mapMediaInsights(await nativeInsights.getMediaInsights(toMediaPk(mediaId), ctx));
    },

    /** The account's own numeric pk. Read from the session; issues no request. */
    async getOwnPk(): Promise<string> {
      const ownPk = ctx.session.dsUserId;
      if (!ownPk) throw requiresSessionError();
      return ownPk;
    },

    /** Own followers/following, resolved from the session's own pk. */
    async getFollowList(direction: "followers" | "following", cursor?: string): Promise<FollowListResponse> {
      const ownPk = ctx.session.dsUserId;
      if (!ownPk) throw requiresSessionError();

      const payload =
        direction === "followers"
          ? await nativeUsers.getFollowers(ownPk, ctx, { cursor })
          : await nativeUsers.getFollowing(ownPk, ctx, { cursor });
      return mapFollowList(payload);
    },

    // -------------------------------------------------------------------
    // Hashtags
    // -------------------------------------------------------------------

    /** Tries a dedicated tag search first, then falls back to combined search. */
    async searchHashtags(query: string): Promise<HashtagResult[]> {
      const q = query.replace(/^#/, "").trim();
      if (!q) return [];
      return searchHashtagsChain(q, ctx);
    },

    async getHashtagTopMedia(name: string, amount: number = 30): Promise<InstagramPost[]> {
      const clean = name.replace(/^#/, "").trim();
      if (!clean) return [];

      const payload = await nativeHashtags.getTagSections(clean, ctx, { tab: "top" });
      return mapHashtagMedia(payload).slice(0, amount);
    },

    async getHashtagReels(name: string, amount: number = 10): Promise<InstagramPost[]> {
      const clean = name.replace(/^#/, "").trim();
      if (!clean) return [];

      const payload = await nativeHashtags.getTagClips(clean, ctx);
      return mapHashtagMedia(payload).slice(0, amount);
    }
  };
}
