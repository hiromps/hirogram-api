import { InstagramApiError } from "../errors.js";
import { mapIgError } from "./ig-errors.js";
import { igRequest, type IgRequestContext } from "./request.js";

/**
 * Completing an Instagram verification challenge.
 *
 * When Instagram does not trust a login it answers `challenge_required` with a
 * per-attempt path. Each new attempt gets a *new* challenge, so approving an
 * earlier one in the official app can never rescue a later attempt — the only
 * way through is to walk this flow for the attempt that is actually in progress.
 *
 * That flow is Instagram's own verification path, the same shape as two-factor:
 * pick a delivery method, receive a code, send it back. It confirms the owner
 * rather than working around the check.
 */

type Payload = Record<string, unknown>;

function asRecord(value: unknown): Payload {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Payload) : {};
}

export type ChallengeMethod = "email" | "sms";

/** Instagram's numeric choice codes for the delivery method. */
const CHOICE = { sms: "0", email: "1" } as const;

export type ChallengeState = {
  /** Path under /api/v1, e.g. "challenge/AXxx/Afxx/". */
  path: string;
  /** Delivery methods Instagram offers, when it says. */
  methods: ChallengeMethod[];
  /** Masked destination Instagram shows, e.g. "a••••@example.com". */
  hint: string | null;
  /** Instagram's own name for the current step; decides what it expects next. */
  stepName: string | null;
  /** Instagram considers the challenge finished; the login just needs retrying. */
  cleared: boolean;
};

/**
 * Not every challenge asks for a code.
 *
 * `delta_login_review` is a yes/no confirmation — answering it resolves the
 * check outright and no code is ever sent. Treating that as "code sent" leaves
 * the caller waiting for a message that will never arrive, so it is told which
 * kind it is.
 */
export type ChallengeStepKind = "select_method" | "enter_code" | "review" | "cleared" | "unknown";

/**
 * `{"action":"close","status":"ok"}` means the challenge no longer needs
 * anything — typically because the user approved the login in the official app.
 * Nothing is left to answer here; the login simply has to be retried.
 */
export function isChallengeCleared(payload: unknown): boolean {
  const record = asRecord(payload);
  return record.action === "close" && record.status === "ok";
}

export function classifyStep(stepName: string | null): ChallengeStepKind {
  if (!stepName) return "unknown";
  if (stepName === "select_verify_method" || stepName === "select_email_confirm") return "select_method";
  if (stepName === "verify_code" || stepName === "verify_email" || stepName === "submit_phone") {
    return "enter_code";
  }
  if (stepName === "delta_login_review" || stepName === "review_login") return "review";
  return "unknown";
}

/**
 * Instagram reports the challenge as an absolute path (`/challenge/A/B/`) but
 * serves it under the private API prefix. Strip the leading slash so the request
 * layer resolves it against /api/v1 rather than the site root.
 */
export function normalizeChallengePath(apiPath: string): string {
  return apiPath.replace(/^\/+/, "");
}

/** Pull the challenge path out of a `challenge_required` response. */
export function extractChallengePath(payload: unknown): string | null {
  const challenge = asRecord(asRecord(payload).challenge);
  const apiPath = challenge.api_path ?? challenge.url;

  if (typeof apiPath !== "string" || !apiPath) return null;

  // `url` is absolute; keep only the path portion.
  const path = apiPath.startsWith("http") ? new URL(apiPath).pathname : apiPath;
  return normalizeChallengePath(path);
}

function readMethods(payload: unknown): { methods: ChallengeMethod[]; hint: string | null } {
  const stepData = asRecord(asRecord(payload).step_data);
  const methods: ChallengeMethod[] = [];

  // Instagram lists a contact per available method; an empty string means the
  // account has none of that kind.
  if (typeof stepData.email === "string" && stepData.email) methods.push("email");
  if (typeof stepData.phone_number === "string" && stepData.phone_number) methods.push("sms");

  const hint =
    (typeof stepData.contact_point === "string" && stepData.contact_point) ||
    (typeof stepData.email === "string" && stepData.email) ||
    (typeof stepData.phone_number === "string" && stepData.phone_number) ||
    null;

  // No default: claiming "email" when nothing was found made the logs read as a
  // real detection and hid that the response had no step data at all.
  return { methods, hint };
}

/**
 * Record what the challenge endpoint actually returned.
 *
 * The step is invisible from the outside, and Instagram has more than one
 * challenge protocol — the legacy step API and a Bloks-rendered flow that has
 * no step_name. Guessing between them from a mapped error is not possible.
 */
function logChallengePayload(stage: string, payload: unknown): void {
  const record = asRecord(payload);
  const keys = Object.keys(record).join(",") || "(なし)";
  const body = JSON.stringify(payload ?? null);

  console.error(`[hirogram-api] challenge ${stage} keys=${keys} body=${body?.slice(0, 2000) ?? ""}`);
}

/**
 * Open a challenge and find out how Instagram is willing to verify.
 * Some challenges skip method selection and go straight to asking for a code.
 */
export async function startChallenge(
  path: string,
  context: IgRequestContext
): Promise<ChallengeState> {
  const payload = await igRequest({ path, allowFailureBody: true }, context);
  const record = asRecord(payload);
  const stepName = typeof record.step_name === "string" ? record.step_name : null;
  const { methods, hint } = readMethods(payload);
  const cleared = isChallengeCleared(payload);

  // Which step Instagram is on decides everything downstream, and it is not
  // visible from the outside otherwise.
  console.error(
    `[hirogram-api] challenge step=${stepName ?? (cleared ? "(解決済み)" : "(なし)")} methods=${methods.join(",") || "(なし)"}`
  );
  // Logged for the cleared case too: a brand-new challenge answering "close"
  // means this endpoint is not where the verification actually lives, and the
  // full body is the only way to tell which flow Instagram intends.
  if (!stepName) logChallengePayload("開始", payload);

  return {
    path,
    methods: classifyStep(stepName) === "select_method" ? methods : [],
    hint,
    stepName,
    cleared
  };
}

export type CodeRequestResult =
  | { status: "code_sent"; hint: string | null }
  /** The challenge was a confirmation and is now cleared; no code involved. */
  | { status: "resolved"; user: Payload | null }
  /** Already satisfied elsewhere (e.g. approved in the app); retry the login. */
  | { status: "cleared" }
  | { status: "unsupported"; stepName: string | null };

/**
 * Answer the challenge's current step.
 *
 * For a delivery-method step this asks Instagram to send a code. For a
 * yes/no review it confirms the login, which resolves the challenge outright —
 * reporting "code sent" there would leave the caller waiting forever.
 */
export async function requestChallengeCode(
  path: string,
  method: ChallengeMethod,
  context: IgRequestContext
): Promise<CodeRequestResult> {
  const current = await startChallenge(path, context);
  const kind = classifyStep(current.stepName);

  // Nothing left to answer. The password login has to run again — this session
  // was never authenticated, it only carried the challenge.
  if (current.cleared) {
    return { status: "cleared" };
  }

  // Instagram already sent one — asking again would only restart the step.
  if (kind === "enter_code") {
    return { status: "code_sent", hint: current.hint };
  }

  if (kind === "review") {
    // choice 0 = "It was me" on the login review step.
    const payload = await igRequest(
      { path, method: "POST", allowFailureBody: true, skipDefaultData: false, data: { choice: "0" } },
      context
    );
    const record = asRecord(payload);

    if (record.status === "fail") {
      throw mapIgError(400, payload);
    }

    const user = asRecord(record.logged_in_user);
    return { status: "resolved", user: user.username !== undefined ? user : null };
  }

  if (kind !== "select_method") {
    // A challenge with no step_name is Instagram's Bloks-rendered flow, which
    // does not speak the step API this module implements.
    console.error(`[hirogram-api] 未対応のチャレンジ段階: ${current.stepName ?? "(なし)"}`);
    return { status: "unsupported", stepName: current.stepName };
  }

  const payload = await igRequest(
    {
      path,
      method: "POST",
      allowFailureBody: true,
      data: { choice: CHOICE[method] }
    },
    context
  );

  const record = asRecord(payload);

  if (record.status === "fail") {
    throw mapIgError(400, payload);
  }

  const after = typeof record.step_name === "string" ? record.step_name : null;
  console.error(`[hirogram-api] challenge 選択後 step=${after ?? "(なし)"}`);

  // Only claim a code was sent when Instagram actually moved to asking for one.
  if (classifyStep(after) !== "enter_code") {
    return { status: "unsupported", stepName: after };
  }

  const { hint } = readMethods(payload);
  return { status: "code_sent", hint: hint ?? current.hint };
}

export type ChallengeResolution =
  | { status: "logged_in"; user: Payload }
  | { status: "pending" };

/**
 * Submit the code the user received.
 *
 * A successful challenge returns the account under `logged_in_user`, which is
 * the same shape a plain login returns — so the caller can finish registration
 * without repeating the password step.
 */
export async function submitChallengeCode(
  path: string,
  code: string,
  context: IgRequestContext
): Promise<ChallengeResolution> {
  const payload = await igRequest(
    {
      path,
      method: "POST",
      allowFailureBody: true,
      data: { security_code: code.trim() }
    },
    context
  );

  const record = asRecord(payload);

  if (record.status === "fail") {
    const message = typeof record.message === "string" ? record.message : "";

    // Instagram phrases a wrong code as a plain message rather than a code.
    if (/check the code|コード|incorrect|invalid/i.test(message)) {
      throw new InstagramApiError({
        code: "UNAUTHORIZED",
        status: 401,
        retryable: false,
        message: "確認コードが正しくありません。メールまたはSMSに届いたコードを確認してください。"
      });
    }

    throw mapIgError(400, payload);
  }

  const user = asRecord(record.logged_in_user);
  if (user.pk !== undefined || user.username !== undefined) {
    return { status: "logged_in", user };
  }

  // Instagram accepted the code but wants another step (rare, e.g. a further
  // review). There is nothing more this flow can do automatically.
  return { status: "pending" };
}

export const __testing = { readMethods };
