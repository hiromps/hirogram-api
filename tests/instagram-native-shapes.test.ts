import { describe, expect, it } from "vitest";

import { __testing as directTesting } from "../src/private/direct.js";
import { __testing as usersTesting } from "../src/private/users.js";
import { mapFollowList, mapInbox, mapMessages, mapProfileResponse } from "../src/mappers.js";

const { flattenInbox, normalizeMessage, toMillis } = directTesting;
const { withNextCursor } = usersTesting;

/**
 * These assert the seam between Instagram's native payloads and mappers.ts.
 * Anything the private/ modules fail to normalise shows up here rather than
 * as empty fields downstream.
 */

describe("cursor normalisation", () => {
  it("republishes next_max_id as next_cursor", () => {
    expect(withNextCursor({ users: [], next_max_id: "abc" }).next_cursor).toBe("abc");
  });

  it("nulls the cursor on the last page", () => {
    expect(withNextCursor({ users: [] }).next_cursor).toBeNull();
    expect(withNextCursor({ users: [], next_max_id: "" }).next_cursor).toBeNull();
  });

  it("feeds mapFollowList, which only reads next_cursor", () => {
    const normalized = withNextCursor({
      users: [
        {
          pk: 123,
          username: "someone",
          full_name: "Some One",
          profile_pic_url: "https://example.com/a.jpg",
          is_private: false,
          is_verified: true
        }
      ],
      next_max_id: "cursor-1"
    });

    const result = mapFollowList(normalized);

    expect(result.nextCursor).toBe("cursor-1");
    expect(result.users).toEqual([
      {
        pk: "123",
        username: "someone",
        fullName: "Some One",
        profilePicUrl: "https://example.com/a.jpg",
        isPrivate: false,
        isVerified: true
      }
    ]);
  });
});

describe("timestamp normalisation", () => {
  it("converts Instagram's microsecond timestamps to milliseconds", () => {
    // Left as-is, the mappers' date helper reads this as ms and returns a year
    // in the tens of thousands.
    expect(toMillis(1_700_000_000_000_000)).toBe(1_700_000_000_000);
  });

  it("leaves second and millisecond values alone", () => {
    expect(toMillis(1_700_000_000)).toBe(1_700_000_000);
    expect(toMillis(1_700_000_000_000)).toBe(1_700_000_000_000);
  });

  it("ignores non-numeric input", () => {
    expect(toMillis("nope")).toBeUndefined();
    expect(toMillis(undefined)).toBeUndefined();
  });

  it("produces a sane date once mapped", () => {
    const { messages } = mapMessages({
      items: [normalizeMessage({ item_id: "1", text: "hi", user_id: 9, timestamp: 1_700_000_000_000_000 })]
    });

    expect(new Date(messages[0].timestamp!).getUTCFullYear()).toBe(2023);
  });
});

describe("inbox flattening", () => {
  const nativeInbox = {
    inbox: {
      threads: [
        {
          thread_id: "t-1",
          thread_title: "someone",
          users: [
            {
              pk: 9,
              username: "someone",
              full_name: "山田 太郎",
              profile_pic_url: "https://example.com/p.jpg"
            }
          ],
          last_activity_at: 1_700_000_000_000_000,
          read_state: 1,
          items: [
            { item_id: "m-1", item_type: "text", text: "こんにちは", user_id: 9, timestamp: 1_700_000_000_000_000 }
          ]
        }
      ],
      has_older: true,
      oldest_cursor: "cursor-1"
    },
    pending_requests_total: 2,
    status: "ok"
  };

  it("lifts threads out of the inbox wrapper", () => {
    const flat = flattenInbox(nativeInbox);
    expect(Array.isArray(flat.items)).toBe(true);
    expect((flat.items as unknown[]).length).toBe(1);
    expect(flat.next_cursor).toBe("cursor-1");
  });

  it("drops the cursor when there is no older page", () => {
    const flat = flattenInbox({ inbox: { threads: [], has_older: false, oldest_cursor: "x" } });
    expect(flat.next_cursor).toBeNull();
  });

  it("exposes a thread's items as messages so the preview renders", () => {
    // Instagram calls them `items`; mapThread reads `messages`. Without the
    // alias every inbox row loses its preview text.
    const inbox = mapInbox(flattenInbox(nativeInbox));
    const thread = inbox.threads[0];

    expect(thread.threadId).toBe("t-1");
    expect(thread.title).toBe("someone");
    expect(thread.previewMessage).toBe("こんにちは");
    expect(thread.embeddedMessages?.[0].text).toBe("こんにちは");
    expect(thread.users[0]).toEqual({
      pk: "9",
      username: "someone",
      fullName: "山田 太郎",
      profilePicUrl: "https://example.com/p.jpg"
    });
  });

  it("leaves fullName null when the profile has no name", () => {
    const inbox = mapInbox(
      flattenInbox({
        inbox: { threads: [{ thread_id: "t-2", users: [{ pk: 1, username: "noname" }] }] },
        status: "ok"
      })
    );
    expect(inbox.threads[0].users[0].fullName).toBeNull();
  });

  it("maps last_activity_at to a real date", () => {
    const inbox = mapInbox(flattenInbox(nativeInbox));
    expect(new Date(inbox.threads[0].lastActivityAt!).getUTCFullYear()).toBe(2023);
  });

  it("survives an empty inbox", () => {
    const inbox = mapInbox(flattenInbox({ inbox: { threads: [] }, status: "ok" }));
    expect(inbox.threads).toEqual([]);
    expect(inbox.nextCursor).toBeNull();
  });

  it("gives a thread's embedded messages ids too", () => {
    const inbox = mapInbox(flattenInbox(nativeInbox));
    expect(inbox.threads[0].embeddedMessages?.[0].id).toBe("m-1");
  });
});

describe("message identity", () => {
  // direct_v2 names the message ID `item_id`. Read only id/pk/message_id and
  // every message comes back with id "", which collides as a React key and
  // scrambles the rendered order of the thread.
  it("reads item_id as the message id", () => {
    const { messages } = mapMessages({
      items: [
        normalizeMessage({ item_id: "m-2", item_type: "text", text: "newer", user_id: 9, timestamp: 1_700_000_100_000_000 }),
        normalizeMessage({ item_id: "m-1", item_type: "text", text: "older", user_id: 9, timestamp: 1_700_000_000_000_000 })
      ]
    });

    expect(messages.map((m) => m.id)).toEqual(["m-2", "m-1"]);
  });
});

describe("profile shape", () => {
  it("maps usernameinfo without any normalisation", () => {
    // mapProfileResponse already unwraps `{user: {...}}`, which is exactly what
    // users/{username}/usernameinfo/ returns.
    const profile = mapProfileResponse({
      user: {
        pk: 123,
        username: "someone",
        full_name: "Some One",
        biography: "bio",
        external_url: "https://example.com",
        profile_pic_url: "https://example.com/p.jpg",
        is_private: false,
        is_verified: true,
        follower_count: 10,
        following_count: 20,
        media_count: 30
      },
      status: "ok"
    });

    expect(profile).toEqual({
      id: "123",
      username: "someone",
      fullName: "Some One",
      biography: "bio",
      externalUrl: "https://example.com",
      profilePicUrl: "https://example.com/p.jpg",
      isPrivate: false,
      isVerified: true,
      followerCount: 10,
      followingCount: 20,
      mediaCount: 30
    });
  });
});
