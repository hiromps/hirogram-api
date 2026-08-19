import { completeTwoFactor, sendTwoFactorLoginSms } from "./private/login.js";
import type { IgRequestContext } from "./private/request.js";
import type { ChallengeStore, PendingChallenge } from "./stores/types.js";

/**
 * Drives a stored SMS two-factor login to completion.
 *
 * Mirrors `./challenge.js`: Instagram forces an SMS code to the registered
 * phone before it will hand over a session — issued even for accounts that
 * never enabled two-factor auth, when the login looks unfamiliar. Catch
 * {@link import("./private/login.js").TwoFactorSmsRequiredError} from
 * {@link import("./login.js").createInstagramSession}, persist its `session`
 * and `info` via a {@link ChallengeStore} (with `context.kind = "two_factor"`
 * and `context.twoFactor`), then drive it to completion here.
 *
 * The flow spans multiple requests with the user reading their SMS in between,
 * so the login attempt's session is persisted rather than held in memory. It
 * must be the *same* session throughout: Instagram binds the code to the
 * identifier *and* the device of the attempt that triggered it.
 */

/**
 * challengePath is required by {@link ChallengeStore.create} and meaningless
 * for a two-factor record, so those records carry this self-describing
 * sentinel instead of an Instagram path.
 */
export const TWO_FACTOR_SENTINEL_PATH = "two_factor";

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

async function withPendingTwoFactor<T>(
  challengeStore: ChallengeStore,
  accountKey: string,
  twoFactorId: string,
  timeoutMs: number | undefined,
  run: (pending: PendingChallenge, context: IgRequestContext) => Promise<T>
): Promise<T> {
  const pending = await challengeStore.load(accountKey, twoFactorId);

  // A two-factor record shares the store with the challenge flow. Reject a
  // record of the wrong kind so a challenge id cannot be driven through the
  // SMS flow (or vice versa).
  if (
    !pending ||
    pending.context.kind !== "two_factor" ||
    !pending.context.twoFactor?.identifier
  ) {
    throw new Error("本人確認の有効期限が切れました。もう一度ログインからやり直してください。");
  }

  const context = contextFor(pending, timeoutMs, (state) =>
    challengeStore.updateSession(twoFactorId, state)
  );

  return run(pending, context);
}

export type TwoFactorParams = {
  challengeStore: ChallengeStore;
  accountKey: string;
  twoFactorId: string;
  timeoutMs?: number;
};

/**
 * Ask Instagram to (re)send the SMS. The first code is texted together with
 * the login response, so this is only needed when that message never arrived.
 * If Instagram rotates the identifier, the rotated value is persisted.
 */
export async function sendTwoFactorSms(
  params: TwoFactorParams
): Promise<{ obfuscatedPhone: string | null }> {
  return withPendingTwoFactor(
    params.challengeStore,
    params.accountKey,
    params.twoFactorId,
    params.timeoutMs,
    async (pending, context) => {
      const twoFactor = pending.context.twoFactor!;

      const { identifier } = await sendTwoFactorLoginSms({
        username: pending.username,
        identifier: twoFactor.identifier,
        context
      });

      // Instagram rotated the identifier — the completion request has to use
      // the new one. Persist it in place when the store can; a store without
      // updateContext keeps the old identifier and the resend simply has to be
      // the last one before completion.
      if (identifier !== twoFactor.identifier) {
        await params.challengeStore.updateContext?.(params.twoFactorId, {
          ...pending.context,
          twoFactor: { ...twoFactor, identifier }
        });
      }

      return { obfuscatedPhone: twoFactor.obfuscatedPhone };
    }
  );
}

export type TwoFactorCompletion = {
  username: string;
  userId: string;
  session: IgRequestContext["session"];
  pending: PendingChallenge;
};

/** Submit the SMS code and, on success, hand back everything registration needs. */
export async function completeTwoFactorLogin(
  params: TwoFactorParams & { code: string }
): Promise<TwoFactorCompletion> {
  return withPendingTwoFactor(
    params.challengeStore,
    params.accountKey,
    params.twoFactorId,
    params.timeoutMs,
    async (pending, context) => {
      const result = await completeTwoFactor({
        username: pending.username,
        verificationCode: params.code.trim(),
        identifier: pending.context.twoFactor!.identifier,
        // This flow only exists for the SMS-forced case; TOTP stays inline in
        // createInstagramSession.
        method: "1",
        context
      });

      return {
        username: result.username,
        userId: result.userId,
        session: { ...context.session, dsUserId: result.userId },
        pending
      };
    }
  );
}
