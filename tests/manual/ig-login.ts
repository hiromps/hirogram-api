import { config } from "dotenv";
import { beforeAll, describe, expect, it } from "vitest";

import { ChallengeRequiredError, createInstagramSession } from "../../src/login.js";
import { createFileSessionStore } from "./file-session-store.js";

config({ path: ".env.local" });

/**
 * Real-network login test.
 *
 * Run: npm run login:test
 *
 * Reads credentials from .env.local:
 *   IG_USERNAME / IG_PASSWORD        — required
 *   IG_DEVICE_SEED_SECRET            — required, any long random string (see README)
 *   IG_VERIFICATION_CODE             — only if two-factor is enabled (expires in ~30s)
 *   IG_ACCOUNT_KEY                   — optional, defaults to IG_USERNAME
 *
 * **This logs into a real Instagram account.** Repeated failed attempts can
 * lock the account, so do not blindly re-run this. On success the session is
 * written to `.manual-sessions/<accountKey>.json` so `npm run smoke` can use
 * it. Excluded from `npm test` — see vitest.manual.config.ts.
 */

const ACCOUNT_KEY = process.env.IG_ACCOUNT_KEY || process.env.IG_USERNAME || "";
const IG_USERNAME = process.env.IG_USERNAME ?? "";
const IG_PASSWORD = process.env.IG_PASSWORD ?? "";
const DEVICE_SEED = process.env.IG_DEVICE_SEED_SECRET ?? "";
const VERIFICATION_CODE = process.env.IG_VERIFICATION_CODE?.trim() || undefined;

const LOGIN_TIMEOUT_MS = 180_000;

describe("Native login, real network", () => {
  beforeAll(() => {
    expect(IG_USERNAME, ".env.local の IG_USERNAME が未設定です").not.toBe("");
    expect(IG_PASSWORD, ".env.local の IG_PASSWORD が未設定です").not.toBe("");
    expect(DEVICE_SEED, ".env.local の IG_DEVICE_SEED_SECRET が未設定です").not.toBe("");

    console.log(`\n対象: @${IG_USERNAME} (accountKey: ${ACCOUNT_KEY})`);
    console.log(`確認コード: ${VERIFICATION_CODE ? "あり" : "なし"}\n`);
  });

  it(
    "ログインしてセッションを確立できる",
    async () => {
      const sessionStore = createFileSessionStore();

      let result;
      try {
        result = await createInstagramSession({
          accountKey: ACCOUNT_KEY,
          username: IG_USERNAME,
          password: IG_PASSWORD,
          deviceSeed: DEVICE_SEED,
          verificationCode: VERIFICATION_CODE
        });
      } catch (error) {
        if (error instanceof ChallengeRequiredError) {
          console.warn(
            `  Instagramが追加の本人確認を要求しました(challengePath=${error.challengePath})。\n` +
              "  この手動スクリプトはチャレンジ完了フローを実装していません — " +
              "README.md の「Login, 2FA, and challenges」を参照し、\n" +
              "  ChallengeStore + inspectChallenge/sendChallengeCode/completeChallenge を使って実装してください。"
          );
          throw error;
        }
        throw error;
      }

      console.log(`  ログイン成功: @${result.actualUsername}`);
      console.log(`  ds_user_id: ${result.state.dsUserId}`);
      console.log(`  sessionid: ${result.sessionId ? "取得" : "なし"}`);
      console.log(`  authorization: ${result.state.authorization ? "取得" : "なし"}`);
      console.log(`  www-claim: ${result.state.wwwClaim ?? "なし"}`);
      console.log(`  cookies: ${Object.keys(result.state.cookies).join(", ")}`);

      expect(result.actualUsername.toLowerCase()).toBe(IG_USERNAME.toLowerCase());
      // sessionId is legitimately null: Instagram issues the credential as an
      // Authorization header and sets no cookies. The bearer token is what
      // proves the session exists.
      expect(result.state.authorization ?? result.sessionId).toBeTruthy();

      // A successful session is always saved — repeated login attempts risk
      // an account lock, so nothing that was obtained should be discarded.
      await sessionStore.save(ACCOUNT_KEY, result.state);
      console.log(`  → .manual-sessions/${ACCOUNT_KEY}.json へ保存しました`);
    },
    LOGIN_TIMEOUT_MS
  );
});
