import { igRequest, type IgRequestContext } from "./request.js";

/**
 * Follow and unfollow.
 *
 * `container_module` tells Instagram which screen the action came from. The
 * real app always sends it, and a follow with no origin is the kind of
 * inconsistency that gets an account flagged for automation — so it is sent
 * here too, matching upstream's "profile".
 */

/**
 * The result of friendships/create or friendships/destroy.
 *
 * **Do not judge success from the HTTP status and `status` field alone.**
 * Instagram can silently ignore a follow/unfollow from a restricted account
 * instead of erroring (HTTP 200 + `{"status":"ok"}` while
 * `friendship_status.following` stays false). Always check the resulting
 * state instead.
 */
export type FriendshipResult = {
  /** Ended up following the target (public account). */
  following: boolean;
  /** Ended up with a pending request (private account). Counts as success for a follow. */
  outgoingRequest: boolean;
  /** Whether `friendship_status` could be read at all. False means an unexpected response shape. */
  parsed: boolean;
  /** The raw response, kept for logging when the shape was unexpected. */
  raw: unknown;
};

/**
 * Read the resulting relationship state from the response.
 * Treated as "not applied" when `friendship_status` is missing — safer than
 * mistaking an unreadable response for success.
 */
export function readFriendship(payload: unknown): FriendshipResult {
  const status =
    payload && typeof payload === "object"
      ? (payload as { friendship_status?: unknown }).friendship_status
      : undefined;

  if (!status || typeof status !== "object") {
    return { following: false, outgoingRequest: false, parsed: false, raw: payload };
  }

  const s = status as { following?: unknown; outgoing_request?: unknown };
  return {
    following: s.following === true,
    outgoingRequest: s.outgoing_request === true,
    parsed: true,
    raw: payload
  };
}

/**
 * Whether the operation actually took effect.
 *
 * A follow succeeds when either `following` (public account) or
 * `outgoing_request` (private account, pending approval) is true. An unfollow
 * succeeds when `following` has dropped.
 *
 * **An unreadable response (`parsed: false`) must always count as failure.**
 * Unfollow's success condition is "`following` is false", so skipping this
 * check would let a response that just couldn't be parsed pass as success
 * (the default `false` happens to satisfy that condition).
 */
export function isFriendshipApplied(kind: "follow" | "unfollow", result: FriendshipResult): boolean {
  if (!result.parsed) return false;
  return kind === "follow" ? result.following || result.outgoingRequest : !result.following;
}

export async function followUser(userId: string, context: IgRequestContext): Promise<FriendshipResult> {
  const payload = await igRequest(
    {
      path: `friendships/create/${encodeURIComponent(userId)}/`,
      method: "POST",
      data: {
        user_id: userId,
        include_follow_friction_check: "1",
        container_module: "profile"
      }
    },
    context
  );

  return readFriendship(payload);
}

export async function unfollowUser(userId: string, context: IgRequestContext): Promise<FriendshipResult> {
  const payload = await igRequest(
    {
      path: `friendships/destroy/${encodeURIComponent(userId)}/`,
      method: "POST",
      data: {
        user_id: userId,
        container_module: "profile"
      }
    },
    context
  );

  return readFriendship(payload);
}
