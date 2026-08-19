import {
  requestChallengeCode,
  startChallenge,
  submitChallengeCode,
  type ChallengeMethod,
  type ChallengeState
} from "./private/challenge.js";
import type { IgRequestContext } from "./private/request.js";
import type { ChallengeStore, PendingChallenge } from "./stores/types.js";

export type { ChallengeMethod, ChallengeState };

/**
 * Drives a stored verification challenge to completion.
 *
 * Every step rebuilds the request context from the persisted session, because
 * Instagram ties the challenge to the device that triggered it — continuing
 * with a fresh device would restart verification from zero.
 */

function contextFor(
  pending: PendingChallenge,
  timeoutMs: number | undefined,
  onChange: (state: IgRequestContext["session"]) => Promise<void>
): IgRequestContext {
  return {
    session: pending.session,
    proxy: pending.context.proxy ?? null,
    timeoutMs,
    onSessionChanged: onChange
  };
}

async function withPending<T>(
  challengeStore: ChallengeStore,
  accountKey: string,
  challengeId: string,
  timeoutMs: number | undefined,
  run: (pending: PendingChallenge, context: IgRequestContext) => Promise<T>
): Promise<T> {
  const pending = await challengeStore.load(accountKey, challengeId);

  // Reject an SMS two-factor record: it shares the store but not the flow, and
  // driving it here would call challenge/… APIs with the "two_factor" sentinel
  // path. An id of the wrong kind reads as "not found".
  if (!pending || pending.context.kind === "two_factor") {
    throw new Error("本人確認の有効期限が切れました。もう一度ログインからやり直してください。");
  }

  const context = contextFor(pending, timeoutMs, (state) =>
    challengeStore.updateSession(challengeId, state)
  );

  return run(pending, context);
}

export type ChallengeParams = {
  challengeStore: ChallengeStore;
  accountKey: string;
  challengeId: string;
  timeoutMs?: number;
};

/** Read which verification methods Instagram is offering. */
export async function inspectChallenge(params: ChallengeParams): Promise<ChallengeState> {
  return withPending(
    params.challengeStore,
    params.accountKey,
    params.challengeId,
    params.timeoutMs,
    (pending, context) => startChallenge(pending.challengePath, context)
  );
}

export type SendCodeOutcome =
  | { status: "code_sent"; hint: string | null }
  /** The challenge was a confirmation, not a code — registration can finish now. */
  | { status: "resolved"; completion: ChallengeCompletion }
  /** Already satisfied (e.g. approved in the app); the login has to run again. */
  | { status: "cleared" }
  | { status: "unsupported"; stepName: string | null };

/** Answer the challenge's current step; only some kinds involve a code. */
export async function sendChallengeCode(
  params: ChallengeParams & { method: ChallengeMethod }
): Promise<SendCodeOutcome> {
  return withPending(
    params.challengeStore,
    params.accountKey,
    params.challengeId,
    params.timeoutMs,
    async (pending, context) => {
      const result = await requestChallengeCode(pending.challengePath, params.method, context);

      if (result.status !== "resolved") {
        return result;
      }

      const username = result.user && typeof result.user.username === "string" ? result.user.username : "";
      const pk = result.user?.pk ?? result.user?.pk_id;

      if (!username || pk === undefined || pk === null) {
        throw new Error(
          "本人確認は完了しましたが、アカウント情報を取得できませんでした。もう一度お試しください。"
        );
      }

      return {
        status: "resolved",
        completion: {
          username,
          userId: String(pk),
          session: { ...context.session, dsUserId: String(pk) },
          pending
        }
      };
    }
  );
}

export type ChallengeCompletion = {
  username: string;
  userId: string;
  session: IgRequestContext["session"];
  pending: PendingChallenge;
};

/** Submit the code and, on success, hand back everything registration needs. */
export async function completeChallenge(
  params: ChallengeParams & { code: string }
): Promise<ChallengeCompletion> {
  return withPending(
    params.challengeStore,
    params.accountKey,
    params.challengeId,
    params.timeoutMs,
    async (pending, context) => {
      const result = await submitChallengeCode(pending.challengePath, params.code, context);

      if (result.status !== "logged_in") {
        throw new Error(
          "本人確認は受理されましたが、Instagram側で追加の対応が必要です。公式アプリでログインして確認を完了してください。"
        );
      }

      const username = typeof result.user.username === "string" ? result.user.username : "";
      const pk = result.user.pk ?? result.user.pk_id;

      if (!username || pk === undefined || pk === null) {
        throw new Error("本人確認は完了しましたが、アカウント情報を取得できませんでした。");
      }

      return {
        username,
        userId: String(pk),
        session: { ...context.session, dsUserId: String(pk) },
        pending
      };
    }
  );
}
