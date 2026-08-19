import { randomUUID } from "node:crypto";

import { InstagramApiError } from "../errors.js";
import { extractChallengePath } from "./challenge.js";
import { DEFAULT_COUNTRY_CODE } from "./constants.js";
import { MESSAGES, mapIgError } from "./ig-errors.js";
import { encryptPassword } from "./password.js";
import { failureStatus, igRequest, type IgRequestContext } from "./request.js";
import { generateJazoest } from "./signature.js";
import { harvestResponse, type IgSessionState } from "./session.js";

/**
 * Password login against Instagram's private API.
 *
 * The sequence matters as much as the payloads. Instagram scores the whole
 * session: a client that posts credentials without the handshake the real app
 * performs first, or that skips the calls the app makes immediately after,
 * looks automated and gets challenged. The pre- and post-login steps are
 * therefore not optional decoration — they are transcribed from aiograpi and
 * kept even though nothing reads their responses.
 */

type Payload = Record<string, unknown>;

function asRecord(value: unknown): Payload {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Payload) : {};
}

/**
 * Make sure we hold the RSA key Instagram wants the password wrapped with.
 *
 * The key arrives on response headers rather than in a body, so any call can
 * supply it — the handshake usually already has. Only when it has not do we
 * spend an extra request on qe/sync/, which answers 405 to a GET but still
 * returns the headers we need.
 */
async function ensurePasswordKey(context: IgRequestContext): Promise<void> {
  if (!context.session.passwordPublicKey) {
    await igRequest({ path: "qe/sync/", anonymous: true, allowFailureBody: true }, context);
  }

  if (!context.session.passwordPublicKey) {
    throw new InstagramApiError({
      code: "BAD_GATEWAY",
      status: 502,
      retryable: true,
      message: "Instagramの暗号化キーを取得できませんでした。時間を空けて再度お試しください。"
    });
  }
}

/** The handshake the app performs before offering credentials. */
async function preLoginFlow(context: IgRequestContext): Promise<void> {
  await igRequest(
    {
      path: "launcher/sync/",
      method: "POST",
      anonymous: true,
      skipDefaultData: true,
      allowFailureBody: true,
      data: {
        id: context.session.device.uuid,
        server_config_retrieval: "1"
      }
    },
    context
  );
}

/**
 * The calls the app makes right after a successful login.
 * Failures are swallowed: the session is already established, and refusing to
 * return it because a warm-up call hiccupped would be worse than the mild
 * fingerprint difference.
 */
async function postLoginFlow(context: IgRequestContext): Promise<void> {
  for (const path of ["feed/reels_tray/", "feed/timeline/"]) {
    try {
      await igRequest({ path, method: "POST", allowFailureBody: true }, context);
    } catch {
      /* best effort */
    }
  }
}

function loggedInUser(payload: unknown): Payload | null {
  const user = asRecord(asRecord(payload).logged_in_user);
  return user.pk !== undefined || user.username !== undefined ? user : null;
}

/** aiograpi reads these flags leniently — bool / int / "1" / "true" all count. */
function asLooseBool(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") return value === "1" || value.toLowerCase() === "true";
  return false;
}

export type TwoFactorInfo = {
  identifier: string;
  totpOn: boolean;
  smsOn: boolean;
  whatsappOn: boolean;
  obfuscatedPhone: string | null;
  smsNotAllowedReason: string | null;
};

/**
 * Read the two_factor_info block of a login rejection.
 *
 * The method flags decide what the caller is told to do: totp means a code the
 * user can generate any time, sms means Instagram texted their registered
 * phone — which it does even for accounts that never enabled two-factor auth,
 * when the login looks unfamiliar. Without the identifier the second step
 * cannot be made at all, so that case reads as "not a two-factor response".
 */
function parseTwoFactorInfo(payload: unknown): TwoFactorInfo | null {
  const info = asRecord(asRecord(payload).two_factor_info);
  const identifier = info.two_factor_identifier;
  if (typeof identifier !== "string" || !identifier) return null;

  return {
    identifier,
    totpOn: asLooseBool(info.totp_two_factor_on),
    smsOn: asLooseBool(info.sms_two_factor_on),
    whatsappOn: asLooseBool(info.whatsapp_two_factor_on),
    obfuscatedPhone:
      typeof info.obfuscated_phone_number === "string" && info.obfuscated_phone_number
        ? info.obfuscated_phone_number
        : null,
    smsNotAllowedReason:
      typeof info.sms_not_allowed_reason === "string" && info.sms_not_allowed_reason
        ? info.sms_not_allowed_reason
        : null
  };
}

/** 1 = SMS to the registered phone, 3 = authenticator app. */
export type TwoFactorMethod = "1" | "3";

function chooseVerificationMethod(info: TwoFactorInfo): TwoFactorMethod {
  // aiograpi's reading of the flags: SMS only when TOTP is not available.
  return info.smsOn && !info.totpOn ? "1" : "3";
}

export type LoginResult = {
  session: IgSessionState;
  username: string;
  userId: string;
};

/**
 * Instagram wants the login verified before it will hand over a session.
 *
 * Carries what is needed to continue: the challenge is bound to this attempt's
 * path *and* to the device that made it, so both have to survive to the next
 * request. A fresh attempt would only produce a different challenge.
 */
export class ChallengeRequiredError extends InstagramApiError {
  readonly challengePath: string;
  readonly session: IgSessionState;

  constructor(challengePath: string, session: IgSessionState) {
    super({
      code: "FORBIDDEN",
      status: 403,
      retryable: false,
      message: MESSAGES.challengeRequired
    });
    this.name = "ChallengeRequiredError";
    this.challengePath = challengePath;
    this.session = session;
  }
}

/**
 * Instagram wants an SMS code sent to the registered phone before it will hand
 * over a session — issued even for accounts that never enabled two-factor
 * auth, when the login looks unfamiliar.
 *
 * Like a challenge, the code is bound to this attempt's identifier *and* the
 * device that made it, so both have to survive to the completion request. A
 * fresh login attempt would invalidate the code the user is waiting for.
 * Catch it, persist `error.session` and `error.info`, and drive it to
 * completion with the functions in `./two-factor.js`.
 */
export class TwoFactorSmsRequiredError extends InstagramApiError {
  readonly info: TwoFactorInfo;
  readonly session: IgSessionState;

  constructor(info: TwoFactorInfo, session: IgSessionState) {
    super({
      code: "TWO_FACTOR_REQUIRED",
      status: 401,
      retryable: false,
      message: MESSAGES.smsVerification
    });
    this.name = "TwoFactorSmsRequiredError";
    this.info = info;
    this.session = session;
  }
}

function toResult(context: IgRequestContext, user: Payload): LoginResult {
  const username = typeof user.username === "string" ? user.username : "";
  const pk = user.pk ?? user.pk_id;

  if (!username || pk === undefined || pk === null) {
    throw new InstagramApiError({ code: "VERIFICATION_FAILED", status: 502, retryable: false });
  }

  return {
    session: { ...context.session, dsUserId: String(pk) },
    username,
    userId: String(pk)
  };
}

/**
 * Log in with a username and password, completing two-factor in the same call
 * when a verification code is supplied.
 *
 * Doing 2FA inline avoids having to carry a two_factor_identifier across
 * requests, which on serverless would mean persisting it somewhere.
 */
export async function loginWithPassword(params: {
  username: string;
  password: string;
  verificationCode?: string;
  context: IgRequestContext;
}): Promise<LoginResult> {
  const { username, password, verificationCode, context } = params;

  // Handshake first, then the key — the order aiograpi uses, and the handshake
  // response often carries the key already.
  await preLoginFlow(context);
  await ensurePasswordKey(context);

  const encrypted = encryptPassword(password, context.session.passwordPublicKey!);

  const payload = await igRequest(
    {
      path: "accounts/login/",
      method: "POST",
      skipDefaultData: true,
      allowFailureBody: true,
      data: {
        jazoest: generateJazoest(context.session.device.phoneId),
        country_codes: JSON.stringify([
          { country_code: String(DEFAULT_COUNTRY_CODE), source: ["default"] }
        ]),
        phone_id: context.session.device.phoneId,
        enc_password: encrypted,
        username,
        adid: context.session.device.advertisingId,
        guid: context.session.device.uuid,
        device_id: context.session.device.androidDeviceId,
        google_tokens: "[]",
        login_attempt_count: "0"
      }
    },
    context
  );

  const user = loggedInUser(payload);
  if (user) {
    await postLoginFlow(context);
    return toResult(context, user);
  }

  const twoFactor = parseTwoFactorInfo(payload);

  if (twoFactor) {
    if (verificationCode?.trim()) {
      return completeTwoFactor({
        username,
        verificationCode: verificationCode.trim(),
        identifier: twoFactor.identifier,
        method: chooseVerificationMethod(twoFactor),
        context
      });
    }

    if (twoFactor.totpOn) {
      // User-enabled 2FA: the code comes from an authenticator app and can be
      // generated at any moment, so the inline contract (resubmit the
      // credentials together with the code) still works.
      throw new InstagramApiError({
        code: "TWO_FACTOR_REQUIRED",
        status: 401,
        retryable: false,
        message: MESSAGES.twoFactor
      });
    }

    if (twoFactor.smsOn) {
      // Forced SMS verification — the account may have no 2FA at all. The code
      // Instagram just texted is bound to this attempt's identifier, so the
      // caller has to persist the state and continue; retrying the login would
      // only invalidate it.
      throw new TwoFactorSmsRequiredError(twoFactor, context.session);
    }

    // Neither a TOTP app nor SMS is available (e.g. WhatsApp-only, or SMS is
    // disallowed for this account). Nothing this flow can complete.
    console.error(
      `[hirogram-api] two_factor 完了不能 totp=${twoFactor.totpOn} sms=${twoFactor.smsOn} ` +
        `whatsapp=${twoFactor.whatsappOn} reason=${twoFactor.smsNotAllowedReason ?? "(無し)"}`
    );
    throw new InstagramApiError({
      code: "FORBIDDEN",
      status: 403,
      retryable: false,
      message: MESSAGES.twoFactorUnsupported
    });
  }

  // A checkpoint is recoverable through the verification flow, so surface the
  // path rather than collapsing it into a generic rejection.
  const challengePath = extractChallengePath(payload);
  if (challengePath) {
    // The challenge object says which flow Instagram intends (flow_render_type,
    // native_flow). The request log truncates before those fields, and they
    // decide whether the code path this module implements is even applicable.
    const challenge = asRecord(asRecord(payload).challenge);
    console.error(
      `[hirogram-api] challenge 発行 keys=${Object.keys(challenge).join(",")} ` +
        `native_flow=${String(challenge.native_flow)} ` +
        `flow_render_type=${String(challenge.flow_render_type)} ` +
        `lock=${String(challenge.lock)} logout=${String(challenge.logout)} ` +
        `challenge_type=${String(challenge.challenge_type ?? challenge.challengeType)}`
    );

    throw new ChallengeRequiredError(challengePath, context.session);
  }

  // Anything else — bad password, IP block, rate limit — is described by the
  // body. Pass the real HTTP status when there was one: Instagram localises the
  // body to the account's language, so a Japanese rejection matches none of the
  // English wording `mapIgError` looks for, and only the status distinguishes a
  // 429 from a genuine transport failure. Body-only failures keep the 400 the
  // rest of this module has always assumed.
  throw mapIgError(failureStatus(payload) ?? 400, payload);
}

/** Instagram phrases a wrong 2FA code as a message rather than an error code. */
function isWrongCodeBody(payload: unknown): boolean {
  const record = asRecord(payload);
  if (record.status !== "fail") return false;

  const message = typeof record.message === "string" ? record.message : "";
  const errorType = typeof record.error_type === "string" ? record.error_type : "";

  return (
    /code_invalid|invalid_verification_code|invalid_code/i.test(errorType) ||
    /check the code|コード|incorrect|invalid/i.test(message)
  );
}

export async function completeTwoFactor(params: {
  username: string;
  verificationCode: string;
  identifier: string;
  method: TwoFactorMethod;
  context: IgRequestContext;
}): Promise<LoginResult> {
  const { username, verificationCode, identifier, method, context } = params;

  const attempt = (verificationMethod: TwoFactorMethod) =>
    igRequest(
      {
        path: "accounts/two_factor_login/",
        method: "POST",
        skipDefaultData: true,
        allowFailureBody: true,
        data: {
          verification_code: verificationCode,
          phone_id: context.session.device.phoneId,
          _csrftoken: context.session.cookies.csrftoken ?? "",
          two_factor_identifier: identifier,
          username,
          trust_this_device: "0",
          guid: context.session.device.uuid,
          device_id: context.session.device.androidDeviceId,
          waterfall_id: randomUUID(),
          // 1 = SMS, 3 = authenticator app. The "tap to approve" method issues
          // no code and cannot be completed from here; ig-errors explains that
          // to the caller.
          verification_method: verificationMethod
        }
      },
      context
    );

  let payload = await attempt(method);
  let user = loggedInUser(payload);

  // The SMS method value ("1") is cross-library knowledge, not transcribed
  // from aiograpi — which sends "3" unconditionally, even for SMS codes. If
  // Instagram rejected the method itself rather than the code, retry once the
  // aiograpi way before giving up.
  if (!user && method === "1" && !isWrongCodeBody(payload)) {
    console.error(
      "[hirogram-api] two_factor_login method=1 が拒否されました。method=3 で再試行します。"
    );
    payload = await attempt("3");
    user = loggedInUser(payload);
  }

  if (!user) {
    if (isWrongCodeBody(payload)) {
      // Leaves the pending state (if any) intact — the user just retypes.
      throw new InstagramApiError({
        code: "UNAUTHORIZED",
        status: 401,
        retryable: false,
        message: "確認コードが正しくありません。届いたコードを確認して、もう一度入力してください。"
      });
    }
    throw mapIgError(failureStatus(payload) ?? 400, payload);
  }

  await postLoginFlow(context);
  return toResult(context, user);
}

/**
 * Ask Instagram to (re)send the SMS for a pending two-factor login.
 *
 * Not transcribed from aiograpi — it drives SMS resend through a Bloks flow
 * this module does not implement. The endpoint and payload follow the
 * instagram-private-api lineage and are pending confirmation against a real
 * account. The primary path does not depend on it: Instagram texts the first
 * code together with the two_factor_required response.
 */
export async function sendTwoFactorLoginSms(params: {
  username: string;
  identifier: string;
  context: IgRequestContext;
}): Promise<{ identifier: string }> {
  const { username, identifier, context } = params;

  const payload = await igRequest(
    {
      path: "accounts/send_two_factor_login_sms/",
      method: "POST",
      skipDefaultData: true,
      allowFailureBody: true,
      data: {
        two_factor_identifier: identifier,
        username,
        device_id: context.session.device.androidDeviceId,
        guid: context.session.device.uuid,
        _csrftoken: context.session.cookies.csrftoken ?? ""
      }
    },
    context
  );

  if (asRecord(payload).status === "fail") {
    throw mapIgError(failureStatus(payload) ?? 400, payload);
  }

  // Instagram may rotate the identifier when it issues a new SMS; the rotated
  // value is the one the completion request has to use.
  const rotated = parseTwoFactorInfo(payload);
  return { identifier: rotated?.identifier ?? identifier };
}

export const __testing = {
  loggedInUser,
  parseTwoFactorInfo,
  chooseVerificationMethod,
  isWrongCodeBody,
  harvestResponse
};
