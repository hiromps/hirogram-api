import { describe, expect, it } from "vitest";

import { MESSAGES } from "../src/private/ig-errors.js";
import { TwoFactorSmsRequiredError } from "../src/private/login.js";
import type { IgSessionState } from "../src/private/session.js";
import { createInMemoryChallengeStore } from "../src/stores/memory.js";
import { completeChallenge } from "../src/challenge.js";
import { sendTwoFactorSms, TWO_FACTOR_SENTINEL_PATH } from "../src/two-factor.js";

/**
 * The SMS two-factor flow shares the ChallengeStore with the checkpoint flow.
 * What keeps them apart is the kind discriminator — mixing the two up would
 * drive challenge/… API calls with the "two_factor" sentinel path, or hand a
 * challenge record to accounts/two_factor_login/.
 */

const SESSION = { device: {}, cookies: {} } as unknown as IgSessionState;

describe("TwoFactorSmsRequiredError", () => {
  it("carries everything the pending record needs", () => {
    const info = {
      identifier: "abc123",
      totpOn: false,
      smsOn: true,
      whatsappOn: false,
      obfuscatedPhone: "+81 ** **** **34",
      smsNotAllowedReason: null
    };

    const error = new TwoFactorSmsRequiredError(info, SESSION);

    // The code is what createInstagramSession's caller branches on; info/session
    // are what it persists. The message must say this happens without 2FA
    // enabled — that misunderstanding is the whole reason this flow exists.
    expect(error.code).toBe("TWO_FACTOR_REQUIRED");
    expect(error.status).toBe(401);
    expect(error.info).toBe(info);
    expect(error.session).toBe(SESSION);
    expect(error.message).toBe(MESSAGES.smsVerification);
    expect(error.message).toContain("二段階認証を設定していなくても");
  });
});

describe("store records keep the two flows apart", () => {
  it("keeps a two-factor record out of the challenge flow", async () => {
    const store = createInMemoryChallengeStore();
    const id = await store.create({
      accountKey: "acct",
      username: "someone",
      challengePath: TWO_FACTOR_SENTINEL_PATH,
      session: SESSION,
      context: { kind: "two_factor", twoFactor: { identifier: "abc123", obfuscatedPhone: null } }
    });

    // The challenge driver must refuse it rather than POST to a challenge path
    // that is really the "two_factor" sentinel.
    await expect(
      completeChallenge({ challengeStore: store, accountKey: "acct", challengeId: id, code: "123456" })
    ).rejects.toThrow("本人確認の有効期限が切れました");
  });

  it("keeps a challenge record out of the two-factor flow", async () => {
    const store = createInMemoryChallengeStore();
    const id = await store.create({
      accountKey: "acct",
      username: "someone",
      challengePath: "challenge/AXABC/DEF/",
      session: SESSION,
      context: {} // no kind → a challenge record
    });

    await expect(
      sendTwoFactorSms({ challengeStore: store, accountKey: "acct", twoFactorId: id })
    ).rejects.toThrow("本人確認の有効期限が切れました");
  });
});
