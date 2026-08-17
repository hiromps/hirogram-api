import { describe, expect, it, vi } from "vitest";

const undiciRequest = vi.hoisted(() => vi.fn());

vi.mock("undici", () => ({
  request: undiciRequest,
  ProxyAgent: class {}
}));

import { deriveDeviceFingerprint } from "../src/private/device.js";
import { mapIgError } from "../src/private/ig-errors.js";
import { failureStatus, igRequest } from "../src/private/request.js";
import { createSessionState } from "../src/private/session.js";

/**
 * `allowFailureBody` hands the body back instead of throwing, and used to drop
 * the HTTP status while doing it. A rate-limited login therefore reached
 * `mapIgError` as a 400, and — because Instagram localises the body to the
 * account's language — matched none of the English wording either, surfacing
 * as a generic failure.
 */

function reply(statusCode: number, body: unknown) {
  return {
    statusCode,
    headers: {} as Record<string, string | string[] | undefined>,
    body: (async function* () {
      yield Buffer.from(JSON.stringify(body));
    })()
  };
}

function loginContext() {
  const device = deriveDeviceFingerprint({
    seed: "test-seed",
    userId: "user-1",
    igUsername: "example",
    preset: "ios",
    locale: "ja_JP"
  });

  return { session: createSessionState({ device }) };
}

/** The login call verbatim: POST + allowFailureBody, which is where the status was lost. */
function postLogin() {
  return igRequest(
    { path: "accounts/login/", method: "POST", skipDefaultData: true, allowFailureBody: true, data: {} },
    loginContext()
  ) as Promise<unknown>;
}

describe("allowFailureBody — the real HTTP status survives", () => {
  it("carries a 429 through to the error mapping", async () => {
    // The body Instagram actually returned when this was reported.
    const igBody = { message: "数分してからもう一度実行してください。", status: "fail" };
    undiciRequest.mockResolvedValueOnce(reply(429, igBody));

    const payload = await postLogin();

    expect(failureStatus(payload)).toBe(429);
    expect(mapIgError(failureStatus(payload) ?? 400, payload).code).toBe("RATE_LIMITED");
  });

  it("leaves a body-only failure unstamped so callers keep treating it as 400", async () => {
    // Instagram reports plenty of failures as HTTP 200 + {"status":"fail"}.
    // Stamping 200 here would slip past the caller's `?? 400` fallback.
    undiciRequest.mockResolvedValueOnce(reply(200, { status: "fail", two_factor_required: true }));

    const payload = await postLogin();

    expect(failureStatus(payload)).toBeNull();
  });

  it("does not change what the body serializes to", async () => {
    // The failure log JSON.stringifies the payload; an enumerable marker would
    // start appearing in every logged Instagram error.
    const igBody = { message: "数分してからもう一度実行してください。", status: "fail" };
    undiciRequest.mockResolvedValueOnce(reply(429, igBody));

    const payload = await postLogin();

    expect(JSON.stringify(payload)).toBe(JSON.stringify(igBody));
    expect(Object.keys(payload as object)).toEqual(["message", "status"]);
  });
});

describe("failureStatus — non-object payloads", () => {
  it("returns null rather than throwing", () => {
    expect(failureStatus(null)).toBeNull();
    expect(failureStatus("<html>429 Too Many Requests</html>")).toBeNull();
    expect(failureStatus({})).toBeNull();
  });
});
