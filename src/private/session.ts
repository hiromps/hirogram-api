import { DEFAULT_LOCALE, DEFAULT_TIMEZONE_OFFSET } from "./constants.js";
import type { DeviceFingerprint } from "./device.js";

/**
 * Everything needed to keep acting as one logged-in Instagram client.
 *
 * aiograpi kept this in the Python process's memory and handed back an opaque
 * handle, which is why a restart there meant "session not found, please
 * relogin". Here the whole state is persisted per account, so any function
 * instance can pick up where another left off — the property serverless needs.
 *
 * Instagram hands out updated credentials on ordinary responses (a rotated
 * authorization token, a new www-claim), so this is read-modify-write on every
 * request, not write-once at login.
 */
export type IgSessionState = {
  device: DeviceFingerprint;
  /** Cookie jar, restricted to the names Instagram actually reads back. */
  cookies: Record<string, string>;
  /** `Bearer IGT:2:...`. Takes precedence over the sessionid cookie when present. */
  authorization: string | null;
  wwwClaim: string | null;
  mid: string | null;
  dsUserId: string | null;
  /** Public key for password encryption, harvested from response headers. */
  passwordPublicKey: { id: number; publicKey: string } | null;
  /**
   * Session state Instagram returns as `ig-set-ig-u-*` headers and expects
   * echoed back as `IG-U-*`.
   *
   * This client does not use cookies for it — a response to /api/v1/qe/sync/
   * carries no Set-Cookie at all, only these headers. Keyed by the name to
   * send back, so new ones can be carried without code changes.
   */
  igU: Record<string, string>;
  locale: string;
  timezoneOffset: number;
  createdAt: string;
  updatedAt: string;
};

/**
 * Cookies worth keeping. Instagram also sets large, short-lived values
 * (urlgen and friends) that only bloat the stored row.
 */
const PERSISTED_COOKIES = new Set([
  "sessionid",
  "csrftoken",
  "ds_user_id",
  "mid",
  "rur",
  "shbid",
  "shbts",
  "ig_did",
  "ig_nrcb"
]);

export function createSessionState(params: {
  device: DeviceFingerprint;
  locale?: string;
  timezoneOffset?: number;
}): IgSessionState {
  const now = new Date().toISOString();

  return {
    device: params.device,
    cookies: {},
    authorization: null,
    wwwClaim: null,
    mid: null,
    dsUserId: null,
    passwordPublicKey: null,
    igU: {},
    locale: params.locale ?? DEFAULT_LOCALE,
    timezoneOffset: params.timezoneOffset ?? DEFAULT_TIMEZONE_OFFSET,
    createdAt: now,
    updatedAt: now
  };
}

/** Serialize the jar for a Cookie request header. */
export function serializeCookies(cookies: Record<string, string>): string {
  return Object.entries(cookies)
    .filter(([, value]) => value !== "")
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
}

/** Pull `name=value` out of one Set-Cookie line, ignoring the attributes. */
export function parseSetCookie(header: string): { name: string; value: string } | null {
  const [pair] = header.split(";");
  const separator = pair.indexOf("=");

  if (separator <= 0) return null;

  return {
    name: pair.slice(0, separator).trim(),
    value: pair.slice(separator + 1).trim()
  };
}

function readHeader(headers: Headers, name: string): string | null {
  const value = headers.get(name);
  return value && value.trim() ? value.trim() : null;
}

/**
 * Fold a response's credential headers back into the session.
 *
 * Returns a new state plus whether anything actually moved, so callers can skip
 * a database write on the common case where nothing rotated.
 */
/**
 * `ig-set-ig-u-rur` is echoed back as `IG-U-RUR`. Everything after the
 * `ig-set-` prefix is the name Instagram wants to receive.
 */
export function echoHeaderName(setHeaderName: string): string | null {
  const match = /^ig-set-(ig-u-.+)$/.exec(setHeaderName.toLowerCase());
  return match ? match[1].toUpperCase() : null;
}

export function harvestResponse(
  headers: Headers,
  state: IgSessionState
): { state: IgSessionState; changed: boolean } {
  const next: IgSessionState = {
    ...state,
    cookies: { ...state.cookies },
    igU: { ...(state.igU ?? {}) }
  };
  let changed = false;

  // Routing and shard hints Instagram tracks per session. Dropping them makes
  // follow-up requests look like they came from a different client, which
  // matters most during multi-step flows such as a verification challenge.
  for (const [name, value] of headers.entries()) {
    const echoName = echoHeaderName(name);
    if (!echoName || !value.trim()) continue;

    if (next.igU[echoName] !== value) {
      next.igU[echoName] = value;
      changed = true;
    }
  }

  const set = <K extends keyof IgSessionState>(key: K, value: IgSessionState[K]) => {
    if (value !== null && value !== state[key]) {
      next[key] = value;
      changed = true;
    }
  };

  // An empty ig-set-authorization means "keep what you have" — overwriting with
  // "" would silently log the session out.
  set("authorization", readHeader(headers, "ig-set-authorization"));
  set("wwwClaim", readHeader(headers, "x-ig-set-www-claim"));
  set("mid", readHeader(headers, "ig-set-x-mid"));
  set("dsUserId", readHeader(headers, "ig-set-ig-u-ds-user-id"));

  const keyId = readHeader(headers, "ig-set-password-encryption-key-id");
  const publicKey = readHeader(headers, "ig-set-password-encryption-pub-key");
  if (keyId && publicKey) {
    const parsedId = Number.parseInt(keyId, 10);
    if (Number.isInteger(parsedId) && publicKey !== state.passwordPublicKey?.publicKey) {
      next.passwordPublicKey = { id: parsedId, publicKey };
      changed = true;
    }
  }

  for (const line of headers.getSetCookie()) {
    const cookie = parseSetCookie(line);
    if (!cookie || !PERSISTED_COOKIES.has(cookie.name)) continue;

    // Instagram clears a cookie by setting it to a sentinel; treat that as a delete.
    const isCleared = cookie.value === "" || cookie.value === '""';

    if (isCleared) {
      if (cookie.name in next.cookies) {
        delete next.cookies[cookie.name];
        changed = true;
      }
      continue;
    }

    if (next.cookies[cookie.name] !== cookie.value) {
      next.cookies[cookie.name] = cookie.value;
      changed = true;
    }
  }

  if (changed) {
    next.updatedAt = new Date().toISOString();
  }

  return { state: next, changed };
}

/** The Instagram sessionid cookie — the value the legacy session_id column mirrors. */
export function getSessionId(state: IgSessionState): string | null {
  return state.cookies.sessionid ?? null;
}

/**
 * Instagram encodes the account's numeric id as the first segment of the
 * sessionid: `<ds_user_id>%3A<secret>%3A<version>%3A<signature>`.
 *
 * Recovering it matters when adopting a session that was established elsewhere:
 * `_uid` and IG-INTENDED-USER-ID would otherwise go out empty, which Instagram
 * treats as a malformed client.
 */
export function extractDsUserId(sessionId: string): string | null {
  const [first] = decodeURIComponent(sessionId).split(":");
  return first && /^\d+$/.test(first) ? first : null;
}

/**
 * Take over a sessionid that another client established.
 *
 * The cookie is a real Instagram credential and stays valid, even though the
 * device fingerprint accompanying it may be different. Instagram may respond
 * to that mismatch with a challenge — unavoidable when the original
 * fingerprint lived in a client that no longer exists.
 */
export function adoptSessionId(state: IgSessionState, sessionId: string): IgSessionState {
  const trimmed = sessionId.trim();
  if (!trimmed) return state;

  return {
    ...state,
    cookies: { ...state.cookies, sessionid: trimmed },
    dsUserId: state.dsUserId ?? extractDsUserId(trimmed),
    updatedAt: new Date().toISOString()
  };
}

/** A session is usable once Instagram has issued either credential. */
export function isAuthenticated(state: IgSessionState): boolean {
  return Boolean(state.authorization || state.cookies.sessionid);
}
