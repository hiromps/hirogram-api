import { InstagramApiError } from "../errors.js";

/**
 * Instagram error bodies to InstagramApiError.
 *
 * Instagram answers most failures with HTTP 400 and puts the real reason in the
 * JSON body, so the status code alone tells you almost nothing. Branching on
 * `message` / `error_type` is what makes "wrong password" distinguishable from
 * "your account needs a checkpoint".
 *
 * The Japanese wording is carried over verbatim from the source project: users
 * recognise these messages and they double as documentation of what each
 * failure actually means.
 */

export type IgErrorBody = {
  message?: unknown;
  error_type?: unknown;
  status?: unknown;
  spam?: unknown;
  feedback_title?: unknown;
  feedback_message?: unknown;
  checkpoint_url?: unknown;
  challenge?: unknown;
  two_factor_required?: unknown;
};

export const MESSAGES = {
  feedbackRequired:
    "Instagram側で追加の確認が必要です。Instagram公式アプリから一度ログインし、「自分であることを確認」を完了させてから再度お試しください。",
  twoFactor:
    "二段階認証が必要です。\n\n" +
    "■ 認証アプリ（Google Authenticator / Authy）をお使いの場合：\n" +
    "アプリに表示された6桁のコードを「確認コード」欄に入力し、再度「追加する」を押してください。\n\n" +
    "■ Instagramアプリの「承認をタップ」方式をお使いの場合：\n" +
    "この方式ではコードが発行されず、本アプリからはログインできません。以下の手順で「認証アプリ」に切り替えてください。\n" +
    "1. Instagramアプリ → 設定 → アカウントセンター → パスワードとセキュリティ → 二段階認証\n" +
    "2. 「認証アプリ」を追加（Google Authenticator / Authy 等をインストール）\n" +
    "3. 表示される6桁のコードをこの画面の「確認コード」欄に入力",
  smsVerification:
    "Instagramによる本人確認が必要です。二段階認証を設定していなくても、見慣れないログインに対して求められることがあります。登録済みの電話番号に届いた確認コードを入力してください。",
  twoFactorUnsupported:
    "Instagramが本人確認を求めていますが、この確認方式には対応していません。Instagram公式アプリから一度ログインして確認を完了させてから、再度お試しください。",
  ipBlocked:
    "サーバーのIPアドレスがInstagramにブロックされています。プロキシを設定して別のIPから接続するか、24時間ほど待ってIPブロックが解除されるのを待ってください。",
  challengeRequired:
    "Instagram側で追加の本人確認が必要です。Instagram公式アプリからログインし、表示される確認（位置情報の許可など）をすべて完了させてから再度お試しください。",
  badPassword: "ログインに失敗しました。ユーザー名とパスワードを確認してください。",
  loginRequired: "Instagramセッションの有効期限が切れました。アカウントを再登録してください。",
  rateLimited:
    "Instagram側のリクエスト上限に達しました。しばらく時間を空けてから再度お試しください。",
  consentRequired:
    "Instagram側で利用規約への同意が必要です。Instagram公式アプリからログインし、表示される案内を完了させてください。",
  notFound: "指定されたユーザーが見つかりませんでした。",
  generic: "Instagram APIとの通信に失敗しました。"
} as const;

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/**
 * Instagram sometimes returns `message` as `{"errors": ["…", "…"]}` rather than
 * a string — form validation does this, and the entries are already localised
 * and specific ("a valid website URL is required"). Losing them leaves the user
 * with a generic failure and no idea what to fix.
 */
export function extractFieldErrors(body: IgErrorBody): string[] {
  const message = body.message;

  if (Array.isArray(message)) {
    return message.filter((entry): entry is string => typeof entry === "string");
  }

  if (message && typeof message === "object") {
    const errors = (message as { errors?: unknown }).errors;
    if (Array.isArray(errors)) {
      return errors.filter((entry): entry is string => typeof entry === "string");
    }
  }

  return [];
}

/** Everything the body says, lowercased, for substring matching. */
function haystack(body: IgErrorBody): string {
  return [
    asString(body.message),
    asString(body.error_type),
    asString(body.feedback_title),
    asString(body.feedback_message)
  ]
    .join(" ")
    .toLowerCase();
}

export function parseIgErrorBody(body: unknown): IgErrorBody {
  if (body && typeof body === "object") return body as IgErrorBody;
  if (typeof body === "string") return { message: body };
  return {};
}

export function isChallengeRequired(body: IgErrorBody): boolean {
  const text = haystack(body);
  return (
    text.includes("challenge_required") ||
    text.includes("checkpoint_required") ||
    Boolean(body.checkpoint_url) ||
    Boolean(body.challenge)
  );
}

export function isLoginRequired(body: IgErrorBody): boolean {
  return haystack(body).includes("login_required");
}

/**
 * Turn an Instagram failure into the package's error type.
 * `status` is the HTTP status; it only decides the outcome when the body says
 * nothing useful.
 */
export function mapIgError(status: number, body: unknown): InstagramApiError {
  const parsed = parseIgErrorBody(body);
  const text = haystack(parsed);

  // Field-level validation errors are more useful than anything this function
  // could infer, and Instagram already localises them.
  const fieldErrors = extractFieldErrors(parsed);
  if (fieldErrors.length > 0) {
    return new InstagramApiError({
      code: "INVALID_INPUT",
      status: 400,
      retryable: false,
      message: fieldErrors.join("\n")
    });
  }

  const fail = (
    code: InstagramApiError["code"],
    httpStatus: number,
    message: string,
    retryable = false
  ) => new InstagramApiError({ code, status: httpStatus, retryable, message });

  // Order matters: a checkpoint body can also mention "login", and a
  // feedback_required body is a soft block rather than a bad credential.
  if (text.includes("feedback_required") || parsed.spam === true) {
    return fail("FORBIDDEN", 403, MESSAGES.feedbackRequired);
  }

  if (isChallengeRequired(parsed)) {
    return fail("FORBIDDEN", 403, MESSAGES.challengeRequired);
  }

  if (text.includes("consent_required")) {
    return fail("FORBIDDEN", 403, MESSAGES.consentRequired);
  }

  // Fallback for two-factor bodies whose two_factor_info the login flow could
  // not parse — the structured path in login.ts branches before reaching here.
  if (
    parsed.two_factor_required === true ||
    text.includes("two_factor") ||
    text.includes("two-factor")
  ) {
    return fail("TWO_FACTOR_REQUIRED", 401, MESSAGES.twoFactor);
  }

  if (text.includes("bad_password") || text.includes("incorrect password")) {
    return fail("UNAUTHORIZED", 401, MESSAGES.badPassword);
  }

  // Instagram blocks a source IP with wording like
  // "Your IP address has been flagged" / "please change your IP address".
  if (
    text.includes("blacklist") ||
    text.includes("change your ip") ||
    text.includes("ip address")
  ) {
    return fail("FORBIDDEN", 403, MESSAGES.ipBlocked);
  }

  if (isLoginRequired(parsed)) {
    return fail("UNAUTHORIZED", 401, MESSAGES.loginRequired);
  }

  // Japanese wording is not a nicety here. The client sends the account's own
  // locale headers, so ja_JP accounts get ja_JP rejections — Instagram answers
  // a throttled login with 「数分してからもう一度実行してください。」, which
  // matches none of the English needles above it. The status is the reliable
  // signal; these strings only cover the case where the throttle arrives as a
  // 200 with {"status":"fail"} and there is no status to read.
  //
  // 「後でもう一度…」-style wording also shows up in action-block messages. That
  // does not collide today only because the feedback_required check runs
  // earlier in this function — do not reorder these branches.
  if (
    status === 429 ||
    text.includes("rate_limit") ||
    text.includes("please wait a few minutes") ||
    text.includes("try again later") ||
    text.includes("数分してからもう一度実行してください") ||
    text.includes("しばらく時間をおいて") ||
    text.includes("後でもう一度実行してください")
  ) {
    return fail("RATE_LIMITED", 429, MESSAGES.rateLimited);
  }

  if (status === 404 || text.includes("not found")) {
    return fail("NOT_FOUND", 404, MESSAGES.notFound);
  }

  if (status === 401) {
    return fail("UNAUTHORIZED", 401, MESSAGES.loginRequired);
  }

  if (status === 403) {
    return fail("FORBIDDEN", 403, MESSAGES.challengeRequired);
  }

  if (status === 503) {
    return fail("SERVICE_UNAVAILABLE", 503, MESSAGES.generic, true);
  }

  if (status >= 500) {
    return fail("BAD_GATEWAY", 502, MESSAGES.generic, true);
  }

  return fail("BAD_GATEWAY", 502, MESSAGES.generic, true);
}
