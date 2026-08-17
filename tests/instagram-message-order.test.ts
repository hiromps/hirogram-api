import { describe, expect, it } from "vitest";

import { messageTime, toChronological } from "../src/message-order.js";
import type { DirectMessage } from "../src/types.js";

/**
 * Instagram returns a thread newest-first, but a UI typically renders
 * top-to-bottom with the newest at the bottom. Ordering is settled once on
 * ingest so the view can render the array as-is — re-sorting at render time
 * would push messages with an unreadable timestamp to the top of the
 * conversation.
 */

function msg(id: string, timestamp: string | null): DirectMessage {
  return { id, text: id, userId: "9", username: "someone", timestamp };
}

describe("messageTime", () => {
  it("reads ISO timestamps", () => {
    expect(messageTime(msg("a", "2023-11-14T22:13:20.000Z"))).toBe(Date.UTC(2023, 10, 14, 22, 13, 20));
  });

  it("falls back to epoch values left as strings", () => {
    expect(messageTime(msg("s", "1700000000"))).toBe(1_700_000_000_000);
    expect(messageTime(msg("ms", "1700000000000"))).toBe(1_700_000_000_000);
    expect(messageTime(msg("us", "1700000000000000"))).toBe(1_700_000_000_000);
  });

  it("returns NaN when there is nothing to read", () => {
    expect(messageTime(msg("none", null))).toBeNaN();
    expect(messageTime(msg("junk", "not-a-date"))).toBeNaN();
  });
});

describe("toChronological", () => {
  it("puts the newest message last", () => {
    const ordered = toChronological([
      msg("newest", "2024-01-03T00:00:00.000Z"),
      msg("middle", "2024-01-02T00:00:00.000Z"),
      msg("oldest", "2024-01-01T00:00:00.000Z")
    ]);

    expect(ordered.map((m) => m.id)).toEqual(["oldest", "middle", "newest"]);
  });

  it("orders epoch strings the same way as ISO ones", () => {
    const ordered = toChronological([msg("newer", "1700000100000000"), msg("older", "1700000000000000")]);
    expect(ordered.map((m) => m.id)).toEqual(["older", "newer"]);
  });

  it("keeps a just-sent message at the end", () => {
    const history = toChronological([
      msg("b", "2024-01-02T00:00:00.000Z"),
      msg("a", "2024-01-01T00:00:00.000Z")
    ]);
    const sent = msg("sent", "2024-01-03T00:00:00.000Z");

    expect([...history, sent].map((m) => m.id)).toEqual(["a", "b", "sent"]);
    // Re-ingesting the thread must not move it away from the bottom.
    expect(toChronological([sent, ...history.slice().reverse()]).map((m) => m.id)).toEqual(["a", "b", "sent"]);
  });

  it("reverses into chronological order when a timestamp is unreadable", () => {
    // No common basis to sort on, so the newest-first payload is simply
    // reversed rather than letting the unreadable one sink to the top.
    const ordered = toChronological([
      msg("newest", "2024-01-03T00:00:00.000Z"),
      msg("unknown", null),
      msg("oldest", "2024-01-01T00:00:00.000Z")
    ]);

    expect(ordered.map((m) => m.id)).toEqual(["oldest", "unknown", "newest"]);
  });

  it("leaves an empty thread alone", () => {
    expect(toChronological([])).toEqual([]);
  });
});
