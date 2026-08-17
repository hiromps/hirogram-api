import { igRequest, type IgRequestContext } from "./request.js";

/**
 * Direct-message endpoints.
 *
 * Instagram nests the thread list under `inbox` and paginates with
 * `oldest_cursor`. Each function unwraps to a flat `{items, next_cursor}`
 * shape so mappers.ts stays simple.
 */

type Payload = Record<string, unknown>;

function asRecord(value: unknown): Payload {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Payload) : {};
}

/**
 * Instagram timestamps direct messages in **microseconds**, everything else in
 * seconds. Left alone, the mappers' date helper reads 1.7e15 as milliseconds and
 * produces a year in the tens of thousands, so anything past this point must be
 * in milliseconds.
 */
function toMillis(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return value > 1e14 ? Math.floor(value / 1000) : value;
}

/**
 * Give a message the field names the mappers expect.
 * Instagram nests the sender under `user_id` and only sets `text` for text
 * items; media and share items legitimately have none.
 */
function normalizeMessage(item: unknown): Payload {
  const message = asRecord(item);
  const timestamp = toMillis(message.timestamp);

  return {
    ...message,
    ...(timestamp !== undefined ? { timestamp } : {})
  };
}

/**
 * Instagram calls a thread's recent messages `items`; the mappers read
 * `messages` to build the inbox preview. Alias rather than rename so the raw
 * payload stays inspectable.
 */
function normalizeThread(item: unknown): Payload {
  const thread = asRecord(item);
  const items = Array.isArray(thread.items) ? thread.items.map(normalizeMessage) : [];
  const lastActivityAt = toMillis(thread.last_activity_at);

  return {
    ...thread,
    items,
    messages: Array.isArray(thread.messages) ? thread.messages : items,
    ...(lastActivityAt !== undefined ? { last_activity_at: lastActivityAt } : {})
  };
}

/** Flatten `{inbox: {threads, oldest_cursor}}` into `{items, next_cursor}`. */
function flattenInbox(payload: unknown): Payload {
  const record = asRecord(payload);
  const inbox = asRecord(record.inbox);

  const threads = Array.isArray(inbox.threads)
    ? inbox.threads
    : Array.isArray(record.threads)
      ? record.threads
      : [];

  // has_older tells us whether the cursor is worth following; Instagram keeps
  // returning oldest_cursor even on the last page.
  const hasOlder = inbox.has_older === true || record.has_older === true;
  const cursor = inbox.oldest_cursor ?? record.oldest_cursor ?? record.next_cursor;

  return {
    ...record,
    items: threads.map(normalizeThread),
    next_cursor: hasOlder && typeof cursor === "string" && cursor ? cursor : null
  };
}

export async function getInbox(
  context: IgRequestContext,
  options?: { limit?: number; cursor?: string | null }
): Promise<Payload> {
  const payload = await igRequest(
    {
      path: "direct_v2/inbox/",
      query: {
        persistentBadging: "true",
        limit: options?.limit ?? 20,
        cursor: options?.cursor ?? undefined,
        direction: options?.cursor ? "older" : undefined
      }
    },
    context
  );

  return flattenInbox(payload);
}

export async function getPendingInbox(
  context: IgRequestContext,
  options?: { limit?: number; cursor?: string | null }
): Promise<Payload> {
  const payload = await igRequest(
    {
      path: "direct_v2/pending_inbox/",
      query: {
        limit: options?.limit ?? 20,
        cursor: options?.cursor ?? undefined,
        direction: options?.cursor ? "older" : undefined
      }
    },
    context
  );

  return flattenInbox(payload);
}

export async function getSpamInbox(
  context: IgRequestContext,
  options?: { limit?: number; cursor?: string | null }
): Promise<Payload> {
  const payload = await igRequest(
    {
      path: "direct_v2/spam_inbox/",
      query: {
        limit: options?.limit ?? 20,
        cursor: options?.cursor ?? undefined,
        direction: options?.cursor ? "older" : undefined
      }
    },
    context
  );

  return flattenInbox(payload);
}

/** Message history for one thread, newest first. */
export async function getThread(
  threadId: string,
  context: IgRequestContext,
  options?: { limit?: number; cursor?: string | null }
): Promise<Payload> {
  const payload = await igRequest(
    {
      path: `direct_v2/threads/${encodeURIComponent(threadId)}/`,
      query: { limit: options?.limit ?? 30, cursor: options?.cursor ?? undefined }
    },
    context
  );

  const record = asRecord(payload);
  const thread = asRecord(record.thread);
  const rawItems = Array.isArray(thread.items)
    ? thread.items
    : Array.isArray(record.items)
      ? record.items
      : [];

  const cursor = thread.oldest_cursor ?? record.oldest_cursor;

  return {
    ...thread,
    items: rawItems.map(normalizeMessage),
    next_cursor: thread.has_older === true && typeof cursor === "string" && cursor ? cursor : null
  };
}

/** Number of pending message requests, for an inbox badge. */
export async function getPendingRequestsCount(context: IgRequestContext): Promise<number> {
  const payload = await getPendingInbox(context, { limit: 1 });
  const total = payload.pending_requests_total;

  return typeof total === "number" ? total : Array.isArray(payload.items) ? payload.items.length : 0;
}

/**
 * Instagram deduplicates sends by this token, so a retry that reuses it is
 * discarded rather than delivered twice. A fresh one is generated per send.
 */
export function generateMutationToken(): string {
  const high = 68_000 + Math.floor(Math.random() * 100);
  const low = Math.floor(Math.random() * 1e14)
    .toString()
    .padStart(14, "0");
  return `${high}${low}`;
}

/**
 * Send a text message to an existing thread.
 *
 * Unsigned on purpose: the broadcast endpoints reject `signed_body`, which is
 * why upstream marks them `with_signature=False`.
 */
export async function sendText(
  threadId: string,
  text: string,
  context: IgRequestContext
): Promise<Payload> {
  const token = generateMutationToken();

  const payload = await igRequest(
    {
      path: "direct_v2/threads/broadcast/text/",
      method: "POST",
      unsigned: true,
      data: {
        action: "send_item",
        send_attribution: "direct_thread",
        client_context: token,
        mutation_token: token,
        offline_threading_id: token,
        is_shh_mode: "0",
        thread_ids: JSON.stringify([threadId]),
        text,
        _session_id: context.session.device.clientSessionId
      }
    },
    context
  );

  const record = asRecord(payload);

  // The sent message comes back nested; hand the caller the message itself so
  // the existing mapper sees the shape it expects.
  const payloads = Array.isArray(record.payload)
    ? record.payload
    : record.payload
      ? [record.payload]
      : [];
  const message = asRecord(payloads[0] ?? record.message ?? {});

  return {
    ...normalizeMessage(message),
    // Instagram echoes no author on the send response; it is this account.
    user_id: message.user_id ?? context.session.dsUserId ?? ""
  };
}

/** Accept a pending message request. */
export async function approveThread(
  threadId: string,
  context: IgRequestContext
): Promise<unknown> {
  return igRequest(
    {
      path: `direct_v2/threads/${encodeURIComponent(threadId)}/approve/`,
      method: "POST",
      unsigned: true,
      data: { filter: "DEFAULT" }
    },
    context
  );
}

/** Decline a request by hiding the thread. */
export async function hideThread(
  threadId: string,
  context: IgRequestContext,
  options?: { moveToSpam?: boolean }
): Promise<unknown> {
  return igRequest(
    {
      path: `direct_v2/threads/${encodeURIComponent(threadId)}/hide/`,
      method: "POST",
      unsigned: true,
      data: {
        should_move_future_requests_to_spam: options?.moveToSpam ? "true" : "false"
      }
    },
    context
  );
}

export const __testing = {
  flattenInbox,
  normalizeThread,
  normalizeMessage,
  toMillis,
  generateMutationToken
};
