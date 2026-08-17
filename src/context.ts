import type { DevicePreset } from "./private/constants.js";
import { deriveDeviceFingerprint } from "./private/device.js";
import type { IgRequestContext } from "./private/request.js";
import { createSessionState, type IgSessionState } from "./private/session.js";
import type { SessionStore } from "./stores/types.js";

/**
 * A resolved, ready-to-use Instagram session bound to one account.
 * Pass `.context` to any `private/**` endpoint function, or use
 * {@link import("./client.js").createHirogramClient} for the higher-level API.
 */
export type InstagramContext = {
  accountKey: string;
  username: string;
  context: IgRequestContext;
};

export type ResolveInstagramContextParams = {
  /**
   * Opaque key your application uses to scope this account — your own user
   * id, a tenant id, or the Instagram username itself for single-tenant use.
   * Also seeds device-fingerprint derivation, so keep it stable for a given
   * account.
   */
  accountKey: string;
  username: string;
  sessionStore: SessionStore;
  /**
   * Secret used to derive a stable device fingerprint for this account.
   * Instagram treats a changed fingerprint as a new device and raises a
   * challenge, so **this value must never change once accounts exist**.
   */
  deviceSeed: string;
  /** Residential proxy URL for this account; requests go direct when omitted. */
  proxy?: string | null;
  timeoutMs?: number;
  /** Used only the first time a session is created for this account. */
  devicePreset?: DevicePreset;
  locale?: string;
  timezoneOffset?: number;
  /**
   * Invoked once per HTTP request that reaches Instagram (including
   * retries), so the caller can track API usage. Must not throw.
   */
  onApiCall?: () => void;
};

/**
 * Resolve (or materialize) the session for one Instagram account and build
 * the request context the rest of this package needs.
 *
 * When no session is stored yet, one is derived deterministically from
 * `deviceSeed` + `accountKey` + `username` — the same inputs always produce
 * the same device fingerprint, so a session that is lost and recreated still
 * presents Instagram with the device it has already seen for this account.
 */
export async function resolveInstagramContext(
  params: ResolveInstagramContextParams
): Promise<InstagramContext> {
  const stored = await params.sessionStore.load(params.accountKey);

  const session: IgSessionState = stored?.device?.uuid
    ? stored
    : createSessionState({
        device: deriveDeviceFingerprint({
          seed: params.deviceSeed,
          userId: params.accountKey,
          igUsername: params.username,
          preset: params.devicePreset ?? "android",
          locale: params.locale ?? "ja_JP"
        }),
        locale: params.locale,
        timezoneOffset: params.timezoneOffset
      });

  return {
    accountKey: params.accountKey,
    username: params.username,
    context: {
      session,
      proxy: params.proxy ?? null,
      timeoutMs: params.timeoutMs,
      onSessionChanged: (state) => params.sessionStore.save(params.accountKey, state),
      onApiCall: params.onApiCall
    }
  };
}
