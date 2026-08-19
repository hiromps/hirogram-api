export type InstagramErrorCode =
  | "INVALID_INPUT"
  | "UNAUTHORIZED"
  | "TWO_FACTOR_REQUIRED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "RATE_LIMITED"
  | "BAD_GATEWAY"
  | "SERVICE_UNAVAILABLE"
  | "TIMEOUT"
  | "VERIFICATION_FAILED"
  | "UNKNOWN";

const messages: Record<InstagramErrorCode, string> = {
  INVALID_INPUT: "入力されたユーザー名が正しくありません。",
  UNAUTHORIZED: "Instagramセッションが無効です。セッションを再作成してください。",
  TWO_FACTOR_REQUIRED: "Instagramが確認コードの入力を求めています。",
  FORBIDDEN: "Instagram側で追加確認が必要です。Instagram公式アプリを確認してください。",
  NOT_FOUND: "指定されたユーザーが見つかりませんでした。",
  RATE_LIMITED: "Instagram側またはこのクライアントのリクエスト上限に達しました。時間を空けて再度お試しください。",
  BAD_GATEWAY: "Instagram APIとの通信に失敗しました。",
  SERVICE_UNAVAILABLE: "Instagram APIサービスが起動していません。",
  TIMEOUT: "Instagram APIからの応答がタイムアウトしました。",
  VERIFICATION_FAILED: "ログインに成功しましたが、アカウント情報を取得できませんでした。",
  UNKNOWN: "Instagram APIとの通信に失敗しました。"
};

export class InstagramApiError extends Error {
  readonly status: number;
  readonly code: InstagramErrorCode;
  readonly retryable: boolean;
  readonly requestId?: string;
  /**
   * True when the failure is a session the caller's own store dropped
   * (e.g. after a restart) rather than a session Instagram invalidated. Such a
   * session can potentially be revived from a stored session id via
   * POST /auth/login/by/sessionid.
   */
  readonly revivable: boolean;

  constructor(options: {
    code: InstagramErrorCode;
    status: number;
    retryable: boolean;
    requestId?: string;
    message?: string;
    revivable?: boolean;
  }) {
    super(options.message ?? messages[options.code]);
    this.name = "InstagramApiError";
    this.code = options.code;
    this.status = options.status;
    this.retryable = options.retryable;
    this.requestId = options.requestId;
    this.revivable = options.revivable ?? false;
  }
}

export function messageForCode(code: InstagramErrorCode): string {
  return messages[code];
}
