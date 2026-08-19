import type { DevicePreset } from "./private/constants.js";
import { deriveDeviceFingerprint } from "./private/device.js";
import { ChallengeRequiredError, TwoFactorSmsRequiredError, loginWithPassword } from "./private/login.js";
import { createSessionState, getSessionId, isAuthenticated, type IgSessionState } from "./private/session.js";
import { timezoneToOffsetSeconds } from "./private/timezone.js";

export { ChallengeRequiredError, TwoFactorSmsRequiredError };

/**
 * Password login against Instagram, producing a fresh session.
 *
 * The device fingerprint is derived from `deviceSeed` plus the account
 * identity rather than generated randomly, so the same account always
 * presents the same phone — including across a database restore. Instagram
 * treats a changed fingerprint as a new device and challenges the login.
 *
 * Throws {@link ChallengeRequiredError} when Instagram demands additional
 * verification; catch it, persist `error.session` and `error.challengePath`
 * (typically via a {@link import("./stores/types.js").ChallengeStore}), and
 * drive the challenge to completion with the functions in `./challenge.js`.
 *
 * Throws {@link TwoFactorSmsRequiredError} when Instagram forces an SMS code
 * to the registered phone — which it does even for accounts without 2FA when
 * the login looks unfamiliar. Catch it, persist `error.session` and
 * `error.info` (with `context.kind = "two_factor"`), and drive it with the
 * functions in `./two-factor.js`. Authenticator-app 2FA stays inline: pass
 * `verificationCode` and it completes in this call.
 */
export type CreateInstagramSessionParams = {
  /** Same opaque key you will later pass as `accountKey` to {@link import("./context.js").resolveInstagramContext}. */
  accountKey: string;
  username: string;
  password: string;
  /** Required only when Instagram's initial response demands two-factor. */
  verificationCode?: string;
  /**
   * Secret used to derive a stable device fingerprint for this account.
   * **Must never change once accounts exist.**
   */
  deviceSeed: string;
  proxy?: string | null;
  devicePreset?: DevicePreset;
  language?: string;
  timezone?: string;
  timeoutMs?: number;
};

export type CreateInstagramSessionResult = {
  /**
   * The Instagram sessionid cookie, when Instagram issued one. Null when the
   * session was granted as an `Authorization: Bearer IGT:2:…` header instead
   * — the usual case, since this API sets no cookies at all. The real
   * credential lives in `state` either way.
   */
  sessionId: string | null;
  /** The username Instagram says the session belongs to. */
  actualUsername: string;
  state: IgSessionState;
};

export async function createInstagramSession(
  params: CreateInstagramSessionParams
): Promise<CreateInstagramSessionResult> {
  const locale = (params.language ?? "ja-JP").replace("-", "_");

  const session = createSessionState({
    device: deriveDeviceFingerprint({
      seed: params.deviceSeed,
      userId: params.accountKey,
      igUsername: params.username,
      preset: params.devicePreset ?? "android",
      locale
    }),
    locale,
    timezoneOffset: timezoneToOffsetSeconds(params.timezone)
  });

  const context = {
    session,
    proxy: params.proxy ?? null,
    timeoutMs: params.timeoutMs
  };

  const result = await loginWithPassword({
    username: params.username,
    password: params.password,
    verificationCode: params.verificationCode,
    context
  });

  // result.session is the state after every credential Instagram issued
  // during the login has been folded in — not the value passed in above.
  //
  // Either credential counts as logged in. Requiring the cookie specifically
  // would reject perfectly good sessions, since Instagram commonly hands out
  // a bearer token and no cookies at all.
  if (!isAuthenticated(result.session)) {
    throw new Error(
      "ログインに成功しましたが、認証情報を取得できませんでした。もう一度お試しください。"
    );
  }

  return {
    sessionId: getSessionId(result.session),
    actualUsername: result.username,
    state: result.session
  };
}
