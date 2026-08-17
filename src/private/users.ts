import { InstagramApiError } from "../errors.js";
import { igRequest, type IgRequestContext } from "./request.js";

/**
 * Read-only user endpoints.
 *
 * Each function returns Instagram's payload with one adjustment: the pagination
 * cursor is republished as `next_cursor`. Instagram calls it `next_max_id`;
 * normalizing here keeps mappers.ts simple.
 */

type Payload = Record<string, unknown>;

function asRecord(value: unknown): Payload {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Payload) : {};
}

/** Republish Instagram's cursor under the name the mappers expect. */
function withNextCursor(payload: unknown): Payload {
  const record = asRecord(payload);
  const cursor = record.next_max_id ?? record.next_cursor;

  return {
    ...record,
    next_cursor: typeof cursor === "string" && cursor ? cursor : null
  };
}

export async function getUserByUsername(
  username: string,
  context: IgRequestContext
): Promise<unknown> {
  return igRequest(
    { path: `users/${encodeURIComponent(username)}/usernameinfo/` },
    context
  );
}

/**
 * Instagram's feed endpoint is keyed by numeric id, so a username lookup has to
 * happen first.
 */
export async function resolveUserId(username: string, context: IgRequestContext): Promise<string> {
  const payload = await getUserByUsername(username, context);
  const user = asRecord(asRecord(payload).user);
  const pk = user.pk ?? user.pk_id ?? user.id;

  if (pk === undefined || pk === null || pk === "") {
    throw new InstagramApiError({
      code: "NOT_FOUND",
      status: 404,
      retryable: false,
      message: `ユーザー @${username} が見つかりませんでした。`
    });
  }

  return String(pk);
}

export async function searchUsers(
  query: string,
  context: IgRequestContext,
  count = 30
): Promise<unknown> {
  return igRequest({ path: "users/search/", query: { q: query, count } }, context);
}

export async function getUserFeed(
  userId: string,
  context: IgRequestContext,
  options?: { count?: number; cursor?: string | null }
): Promise<Payload> {
  const payload = await igRequest(
    {
      path: `feed/user/${encodeURIComponent(userId)}/`,
      query: { count: options?.count ?? 30, max_id: options?.cursor ?? undefined }
    },
    context
  );

  return withNextCursor(payload);
}

export async function getFollowers(
  userId: string,
  context: IgRequestContext,
  options?: { count?: number; cursor?: string | null }
): Promise<Payload> {
  const payload = await igRequest(
    {
      path: `friendships/${encodeURIComponent(userId)}/followers/`,
      query: { count: options?.count ?? 30, max_id: options?.cursor ?? undefined }
    },
    context
  );

  return withNextCursor(payload);
}

export async function getFollowing(
  userId: string,
  context: IgRequestContext,
  options?: { count?: number; cursor?: string | null }
): Promise<Payload> {
  const payload = await igRequest(
    {
      path: `friendships/${encodeURIComponent(userId)}/following/`,
      query: { count: options?.count ?? 30, max_id: options?.cursor ?? undefined }
    },
    context
  );

  return withNextCursor(payload);
}

export const __testing = { withNextCursor };
