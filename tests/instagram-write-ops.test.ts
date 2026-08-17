import { describe, expect, it } from "vitest";

import { __testing } from "../src/private/direct.js";

const { generateMutationToken, normalizeMessage } = __testing;

/**
 * The write endpoints differ from the read ones in two ways that are easy to
 * get wrong and impossible to notice from a 200 response: the direct-messaging
 * endpoints reject a signed body, and a reused mutation token makes Instagram
 * silently discard the send as a duplicate.
 */

describe("generateMutationToken", () => {
  it("is unique per call", () => {
    // Instagram deduplicates by this token; reusing one means the second
    // message is accepted and never delivered.
    const tokens = new Set(Array.from({ length: 200 }, () => generateMutationToken()));
    expect(tokens.size).toBe(200);
  });

  it("is a plain numeric string", () => {
    for (let i = 0; i < 20; i += 1) {
      expect(generateMutationToken()).toMatch(/^\d+$/);
    }
  });
});

describe("sent message normalisation", () => {
  it("converts the microsecond timestamp Instagram returns", () => {
    const message = normalizeMessage({
      item_id: "m-1",
      text: "こんにちは",
      user_id: 42,
      timestamp: 1_700_000_000_000_000
    });

    expect(message.timestamp).toBe(1_700_000_000_000);
  });

  it("leaves a message without a timestamp alone", () => {
    expect(normalizeMessage({ item_id: "m-1", text: "hi" }).timestamp).toBeUndefined();
  });

  it("preserves the original fields", () => {
    const message = normalizeMessage({ item_id: "m-1", text: "hi", user_id: 42 });

    expect(message.item_id).toBe("m-1");
    expect(message.text).toBe("hi");
    expect(message.user_id).toBe(42);
  });
});
