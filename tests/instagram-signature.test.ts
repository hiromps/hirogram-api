import { describe, expect, it } from "vitest";

import {
  generateJazoest,
  generateSignature,
  pythonJsonDumps,
  quotePlus
} from "../src/private/signature.js";

describe("pythonJsonDumps", () => {
  it("uses Python's default separators", () => {
    expect(pythonJsonDumps({ a: 1, b: "x" })).toBe('{"a": 1, "b": "x"}');
    expect(pythonJsonDumps([1, 2, 3])).toBe("[1, 2, 3]");
  });

  it("escapes non-ASCII the way ensure_ascii=True does", () => {
    // Captions and DM bodies are Japanese, so this is the common path — the
    // official client sends \uXXXX escapes rather than raw UTF-8.
    expect(pythonJsonDumps({ text: "あ" })).toBe('{"text": "\\u3042"}');
  });

  it("splits astral characters into surrogate escapes", () => {
    expect(pythonJsonDumps("😀")).toBe('"\\ud83d\\ude00"');
  });

  it("leaves printable ASCII untouched", () => {
    expect(pythonJsonDumps("plain-text_1.0~")).toBe('"plain-text_1.0~"');
  });

  it("handles nested structures, booleans and null", () => {
    expect(pythonJsonDumps({ ok: true, missing: null, items: [{ id: 1 }] })).toBe(
      '{"ok": true, "missing": null, "items": [{"id": 1}]}'
    );
  });

  it("omits undefined values rather than emitting invalid JSON", () => {
    expect(pythonJsonDumps({ a: 1, b: undefined })).toBe('{"a": 1}');
  });
});

describe("quotePlus", () => {
  it("encodes spaces as plus", () => {
    expect(quotePlus("a b")).toBe("a+b");
  });

  it("escapes the characters encodeURIComponent leaves alone", () => {
    expect(quotePlus("!'()*")).toBe("%21%27%28%29%2A");
  });

  it("keeps Python's unreserved set intact", () => {
    expect(quotePlus("AZaz09_.-~")).toBe("AZaz09_.-~");
  });

  it("percent-encodes JSON punctuation", () => {
    expect(quotePlus('{"a": 1}')).toBe("%7B%22a%22%3A+1%7D");
  });
});

describe("generateSignature", () => {
  it("prefixes the URL-encoded JSON with the literal SIGNATURE marker", () => {
    expect(generateSignature({ a: 1 })).toBe("signed_body=SIGNATURE.%7B%22a%22%3A+1%7D");
  });

  it("accepts a pre-serialized string", () => {
    expect(generateSignature("already-json")).toBe("signed_body=SIGNATURE.already-json");
  });

  it("round-trips back to the original object", () => {
    const payload = { username: "example", caption: "テスト", count: 2 };
    const body = generateSignature(payload);
    const encoded = body.slice("signed_body=SIGNATURE.".length);

    expect(JSON.parse(decodeURIComponent(encoded.replace(/\+/g, " ")))).toEqual(payload);
  });
});

describe("generateJazoest", () => {
  it("is '2' followed by the sum of the char codes", () => {
    // "hello" → 104+101+108+108+111 = 532
    expect(generateJazoest("hello")).toBe("2532");
  });

  it("matches the upstream result for a UUID-shaped phone id", () => {
    const phoneId = "00000000-0000-4000-8000-000000000000";
    const expected = [...phoneId].reduce((sum, char) => sum + char.charCodeAt(0), 0);

    expect(generateJazoest(phoneId)).toBe(`2${expected}`);
  });

  it("returns '20' for an empty phone id", () => {
    expect(generateJazoest("")).toBe("20");
  });
});
