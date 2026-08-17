import { describe, expect, it } from "vitest";

import { deriveDeviceFingerprint } from "../src/private/device.js";
import {
  adoptSessionId,
  createSessionState,
  extractDsUserId,
  getSessionId,
  harvestResponse,
  isAuthenticated,
  parseSetCookie,
  serializeCookies
} from "../src/private/session.js";
import { buildHeaders, withDefaultData } from "../src/private/request.js";

function newState() {
  return createSessionState({
    device: deriveDeviceFingerprint({
      seed: "0123456789abcdef0123456789abcdef",
      userId: "user-1",
      igUsername: "example",
      preset: "android",
      locale: "ja_JP"
    }),
    locale: "ja_JP",
    timezoneOffset: 32400
  });
}

function headersWith(entries: [string, string][]): Headers {
  const headers = new Headers();
  for (const [name, value] of entries) headers.append(name, value);
  return headers;
}

describe("cookie handling", () => {
  it("serializes the jar for a Cookie header", () => {
    expect(serializeCookies({ sessionid: "abc", csrftoken: "xyz" })).toBe(
      "sessionid=abc; csrftoken=xyz"
    );
  });

  it("skips empty values", () => {
    expect(serializeCookies({ sessionid: "abc", rur: "" })).toBe("sessionid=abc");
  });

  it("parses name=value and ignores the attributes", () => {
    expect(parseSetCookie("sessionid=abc%3A1; Path=/; HttpOnly; Max-Age=31536000")).toEqual({
      name: "sessionid",
      value: "abc%3A1"
    });
  });

  it("returns null for a malformed line", () => {
    expect(parseSetCookie("garbage")).toBeNull();
  });
});

describe("harvestResponse", () => {
  it("stores rotated credentials and reports the change", () => {
    const result = harvestResponse(
      headersWith([
        ["ig-set-authorization", "Bearer IGT:2:token"],
        ["x-ig-set-www-claim", "hmac.claim"],
        ["ig-set-x-mid", "mid-value"],
        ["ig-set-ig-u-ds-user-id", "12345"]
      ]),
      newState()
    );

    expect(result.changed).toBe(true);
    expect(result.state.authorization).toBe("Bearer IGT:2:token");
    expect(result.state.wwwClaim).toBe("hmac.claim");
    expect(result.state.mid).toBe("mid-value");
    expect(result.state.dsUserId).toBe("12345");
  });

  it("reports no change when nothing rotated", () => {
    // Guards the "don't write to storage on every request" optimisation.
    const result = harvestResponse(headersWith([]), newState());
    expect(result.changed).toBe(false);
  });

  it("ignores an empty ig-set-authorization", () => {
    // Instagram sends the header blank on many responses; overwriting with ""
    // would log the session out.
    const state = { ...newState(), authorization: "Bearer IGT:2:keep" };
    const result = harvestResponse(headersWith([["ig-set-authorization", ""]]), state);

    expect(result.state.authorization).toBe("Bearer IGT:2:keep");
    expect(result.changed).toBe(false);
  });

  it("keeps only the cookies Instagram reads back", () => {
    const result = harvestResponse(
      headersWith([
        ["set-cookie", "sessionid=abc; Path=/; HttpOnly"],
        ["set-cookie", "csrftoken=xyz; Path=/"],
        ["set-cookie", "urlgen=verylongvalue; Path=/"]
      ]),
      newState()
    );

    expect(result.state.cookies.sessionid).toBe("abc");
    expect(result.state.cookies.csrftoken).toBe("xyz");
    expect(result.state.cookies.urlgen).toBeUndefined();
  });

  it("treats a blanked cookie as a delete", () => {
    const state = newState();
    state.cookies.sessionid = "abc";

    const result = harvestResponse(
      headersWith([["set-cookie", 'sessionid=""; Path=/; Max-Age=0']]),
      state
    );

    expect(result.state.cookies.sessionid).toBeUndefined();
    expect(result.changed).toBe(true);
  });

  it("captures the password public key", () => {
    const result = harvestResponse(
      headersWith([
        ["ig-set-password-encryption-key-id", "218"],
        ["ig-set-password-encryption-pub-key", "cHVibGljLWtleQ=="]
      ]),
      newState()
    );

    expect(result.state.passwordPublicKey).toEqual({ id: 218, publicKey: "cHVibGljLWtleQ==" });
  });

  it("does not mutate the input state", () => {
    const state = newState();
    harvestResponse(headersWith([["ig-set-x-mid", "mid"]]), state);

    expect(state.mid).toBeNull();
  });
});

describe("header-based session state", () => {
  // Instagram's private API returns no Set-Cookie at all — a response to
  // qe/sync/ carries only ig-set-* headers. Treating this as a cookie problem
  // is what left every session without routing state.
  it("captures the ig-set-ig-u-* family", () => {
    const result = harvestResponse(
      headersWith([
        ["ig-set-ig-u-rur", "RVA,123,456:abc"],
        ["ig-set-ig-u-shbid", "12345"],
        ["ig-set-ig-u-shbts", "1700000000"],
        ["ig-set-ig-u-ig-direct-region-hint", "FRC"]
      ]),
      newState()
    );

    expect(result.changed).toBe(true);
    expect(result.state.igU).toEqual({
      "IG-U-RUR": "RVA,123,456:abc",
      "IG-U-SHBID": "12345",
      "IG-U-SHBTS": "1700000000",
      "IG-U-IG-DIRECT-REGION-HINT": "FRC"
    });
  });

  it("ignores unrelated ig-set headers", () => {
    // ig-set-x-mid and the password key have their own fields.
    const result = harvestResponse(
      headersWith([
        ["ig-set-x-mid", "mid-value"],
        ["ig-set-password-encryption-key-id", "218"]
      ]),
      newState()
    );

    expect(result.state.igU).toEqual({});
    expect(result.state.mid).toBe("mid-value");
  });

  it("echoes the state back on the next request", () => {
    const state = { ...newState(), igU: { "IG-U-RUR": "RVA,1:abc", "IG-U-SHBID": "999" } };
    const headers = buildHeaders(state);

    expect(headers["IG-U-RUR"]).toBe("RVA,1:abc");
    expect(headers["IG-U-SHBID"]).toBe("999");
  });

  it("echoes the state even before authentication", () => {
    // The pre-login handshake already receives routing state, and dropping it
    // makes the login itself look like a different client.
    const state = { ...newState(), igU: { "IG-U-RUR": "RVA,1:abc" } };
    expect(buildHeaders(state, true)["IG-U-RUR"]).toBe("RVA,1:abc");
  });

  it("reports no change when the value is unchanged", () => {
    const state = { ...newState(), igU: { "IG-U-RUR": "same" } };
    const result = harvestResponse(headersWith([["ig-set-ig-u-rur", "same"]]), state);

    expect(result.changed).toBe(false);
  });
});

describe("session predicates", () => {
  it("reports the sessionid cookie", () => {
    const state = newState();
    expect(getSessionId(state)).toBeNull();

    state.cookies.sessionid = "abc";
    expect(getSessionId(state)).toBe("abc");
  });

  it("counts either credential as authenticated", () => {
    const state = newState();
    expect(isAuthenticated(state)).toBe(false);

    expect(isAuthenticated({ ...state, authorization: "Bearer IGT:2:x" })).toBe(true);
    expect(isAuthenticated({ ...state, cookies: { sessionid: "abc" } })).toBe(true);
  });
});

describe("adopting an existing session", () => {
  // Useful for taking over a sessionid established elsewhere: the stored
  // sessionid is a real Instagram credential and stays valid even though the
  // device fingerprint that accompanied it is not this client's own.
  const SESSION_ID = "12345678%3AabcdEFgh%3A26%3AAYc0signature";

  it("recovers the account id encoded in the sessionid", () => {
    expect(extractDsUserId(SESSION_ID)).toBe("12345678");
    expect(extractDsUserId("12345678:abcd:26:sig")).toBe("12345678");
  });

  it("returns null when the sessionid is not in the expected shape", () => {
    expect(extractDsUserId("garbage")).toBeNull();
    expect(extractDsUserId("")).toBeNull();
  });

  it("seeds the cookie jar and the account id", () => {
    const state = adoptSessionId(newState(), SESSION_ID);

    expect(state.cookies.sessionid).toBe(SESSION_ID);
    // Without this, _uid and IG-INTENDED-USER-ID go out empty and Instagram
    // treats the caller as a malformed client.
    expect(state.dsUserId).toBe("12345678");
  });

  it("keeps an account id Instagram already told us", () => {
    const state = adoptSessionId({ ...newState(), dsUserId: "999" }, SESSION_ID);
    expect(state.dsUserId).toBe("999");
  });

  it("ignores a blank sessionid", () => {
    const state = newState();
    expect(adoptSessionId(state, "   ")).toBe(state);
  });

  it("makes the session count as authenticated", () => {
    expect(isAuthenticated(adoptSessionId(newState(), SESSION_ID))).toBe(true);
  });
});

describe("buildHeaders", () => {
  it("sends the device identifiers Instagram cross-checks", () => {
    const state = newState();
    const headers = buildHeaders(state);

    // Device-ID is the uuid; Family-Device-ID is the phone_id. Swapping them is
    // an easy mistake and Instagram notices.
    expect(headers["X-IG-Device-ID"]).toBe(state.device.uuid);
    expect(headers["X-IG-Family-Device-ID"]).toBe(state.device.phoneId);
    expect(headers["X-IG-Android-ID"]).toBe(state.device.androidDeviceId);
    expect(headers["X-IG-App-ID"]).toBe("567067343352427");
    expect(headers["X-IG-Capabilities"]).toBe("3brTv10=");
    expect(headers["User-Agent"]).toBe(state.device.userAgent);
  });

  it("defaults the www-claim to 0 before Instagram issues one", () => {
    expect(buildHeaders(newState())["X-IG-WWW-Claim"]).toBe("0");
  });

  it("attaches credentials once they exist", () => {
    const state = {
      ...newState(),
      authorization: "Bearer IGT:2:token",
      cookies: { sessionid: "abc", csrftoken: "xyz" }
    };
    const headers = buildHeaders(state);

    expect(headers.Authorization).toBe("Bearer IGT:2:token");
    expect(headers.Cookie).toContain("sessionid=abc");
    expect(headers["X-CSRFToken"]).toBe("xyz");
  });

  it("omits credentials in anonymous mode", () => {
    const state = {
      ...newState(),
      authorization: "Bearer IGT:2:token",
      cookies: { sessionid: "abc" }
    };
    const headers = buildHeaders(state, true);

    expect(headers.Authorization).toBeUndefined();
    expect(headers.Cookie).toBeUndefined();
    // Device headers still go out — the pre-login handshake is device-scoped.
    expect(headers["X-IG-Device-ID"]).toBe(state.device.uuid);
  });

  it("uses the account's timezone offset", () => {
    const state = { ...newState(), timezoneOffset: -14400 };
    expect(buildHeaders(state)["X-IG-Timezone-Offset"]).toBe("-14400");
  });
});

describe("withDefaultData", () => {
  it("injects the identifiers every POST carries", () => {
    const state = { ...newState(), dsUserId: "999" };

    expect(withDefaultData(state, { text: "hello" })).toEqual({
      _uuid: state.device.uuid,
      _uid: "999",
      device_id: state.device.androidDeviceId,
      guid: state.device.uuid,
      text: "hello"
    });
  });

  it("lets the caller override a default", () => {
    const state = newState();
    expect(withDefaultData(state, { _uid: "explicit" })._uid).toBe("explicit");
  });
});
