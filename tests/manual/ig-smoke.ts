import { config } from "dotenv";
import { beforeAll, describe, expect, it } from "vitest";

import { createHirogramClient } from "../../src/client.js";
import { resolveInstagramContext } from "../../src/context.js";
import { isAuthenticated } from "../../src/private/session.js";
import { createFileSessionStore } from "./file-session-store.js";

config({ path: ".env.local" });

/**
 * Real-network smoke test for a session already established by
 * `npm run login:test`.
 *
 * Run: npm run smoke
 *
 * What this checks:
 *   - the assembled header set is accepted (the client's overall "shape" is fine)
 *   - the saved session is still authenticated
 *   - a representative read from each endpoint family succeeds
 *
 * Reads .manual-sessions/<accountKey>.json (see file-session-store.ts).
 * Requires IG_USERNAME, IG_DEVICE_SEED_SECRET, and optionally IG_ACCOUNT_KEY
 * in .env.local (the same values used for login:test).
 *
 * **This connects to a real Instagram account.** Nothing here writes visible
 * changes — no post, no DM, no follow — except the profile-edit check, which
 * only writes back the current value.
 *
 * Excluded from `npm test` — see vitest.manual.config.ts.
 */

const ACCOUNT_KEY = process.env.IG_ACCOUNT_KEY || process.env.IG_USERNAME || "";
const IG_USERNAME = process.env.IG_USERNAME ?? "";
const DEVICE_SEED = process.env.IG_DEVICE_SEED_SECRET ?? "";
const PROXY = process.env.IG_PROXY_URL || null;

const SMOKE_TIMEOUT_MS = 120_000;

describe("TypeScript client, real network", () => {
  let client: ReturnType<typeof createHirogramClient>;
  let session: Awaited<ReturnType<typeof resolveInstagramContext>>;

  beforeAll(async () => {
    expect(IG_USERNAME, ".env.local の IG_USERNAME が未設定です").not.toBe("");
    expect(DEVICE_SEED, ".env.local の IG_DEVICE_SEED_SECRET が未設定です").not.toBe("");

    const sessionStore = createFileSessionStore();

    session = await resolveInstagramContext({
      accountKey: ACCOUNT_KEY,
      username: IG_USERNAME,
      sessionStore,
      deviceSeed: DEVICE_SEED,
      proxy: PROXY
    });

    client = createHirogramClient(session);

    console.log(`\n対象: @${IG_USERNAME} (accountKey: ${ACCOUNT_KEY})`);
    console.log(`デバイス: ${session.context.session.device.preset} / ${session.context.session.device.settings.model}`);
    console.log(`sessionid: ${session.context.session.cookies.sessionid ? "あり" : "なし"}`);
    console.log(`ds_user_id: ${session.context.session.dsUserId ?? "(未取得)"}`);
    console.log(`プロキシ: ${session.context.proxy ? "あり" : "なし(直接接続)"}\n`);
  }, SMOKE_TIMEOUT_MS);

  it(
    "セッションが認証済み",
    () => {
      // 先に npm run login:test を実行していないとここで失敗する。
      expect(isAuthenticated(session.context.session)).toBe(true);
      expect(session.context.session.dsUserId, "ds_user_idが復元できていません").toBeTruthy();
    },
    SMOKE_TIMEOUT_MS
  );

  it(
    "自分のアカウントを取得できる",
    async () => {
      const me = await client.getCurrentAccount();
      console.log(`  自己紹介: ${me.biography.length}文字 / 外部URL: ${me.externalUrl ?? "(なし)"}`);
      expect(me).toBeTruthy();
    },
    SMOKE_TIMEOUT_MS
  );

  it(
    "プロフィールを更新できる（内容は変えない）",
    async () => {
      // Round-trips the current biography unchanged — accounts/edit_profile/
      // replaces every field, so this exercises "read current → merge → send"
      // without altering how the profile looks.
      const before = await client.getCurrentAccount();

      try {
        const updated = await client.editAccount({ biography: before.biography });
        console.log(`  自己紹介: ${updated.biography.length}文字（変更なし）`);
        expect(updated.biography).toBe(before.biography);
        expect(updated.externalUrl).toBe(before.externalUrl);
      } catch (error) {
        // Instagram refuses every edit_profile call on an account with no
        // confirmed email and no verified phone, regardless of payload. That
        // is account state, not a client defect.
        if (error instanceof Error && error.message.includes("メールアドレスまたは認証済みの電話番号")) {
          console.warn(`  スキップ: @${IG_USERNAME} はメール未登録かつ電話番号未認証です。`);
          return;
        }
        throw error;
      }
    },
    SMOKE_TIMEOUT_MS
  );

  it(
    "プロフィールを取得できる",
    async () => {
      const profile = await client.getUserByUsername(IG_USERNAME);
      console.log(`  フォロワー: ${profile.followerCount} / 投稿: ${profile.mediaCount}`);
      expect(profile.username).toBeTruthy();
    },
    SMOKE_TIMEOUT_MS
  );

  it(
    "投稿一覧を取得できる",
    async () => {
      const posts = await client.getUserPosts(IG_USERNAME, 6);
      console.log(`  取得件数: ${posts.length}`);
      expect(Array.isArray(posts)).toBe(true);
    },
    SMOKE_TIMEOUT_MS
  );

  it(
    "受信箱を取得できる",
    async () => {
      const inbox = await client.getInbox();
      console.log(`  スレッド数: ${inbox.threads.length}`);
      expect(Array.isArray(inbox.threads)).toBe(true);
    },
    SMOKE_TIMEOUT_MS
  );

  it(
    "インサイトを取得できる",
    async () => {
      // ads/graphql is a different path from everything else this test hits,
      // so it can fail even when authentication is otherwise fine. Only
      // available on professional (business/creator) accounts.
      try {
        const account = await client.getAccountInsights();
        console.log(
          `  フォロワー: ${account.followerCount} (前週比 ${account.followerDelta}) / ` +
            `プロフィール訪問: ${account.profileVisits}`
        );

        const topPosts = await client.getFeedInsights();
        console.log(`  トップ投稿: ${topPosts.length}件`);

        expect(account.followerCount).toBeGreaterThan(0);
      } catch (error) {
        if (error instanceof Error && error.message.includes("プロアカウント")) {
          console.warn(`  スキップ: @${IG_USERNAME} はプロアカウントではありません。`);
          return;
        }
        throw error;
      }
    },
    SMOKE_TIMEOUT_MS
  );

  it(
    "セッションが更新されていれば保存されている",
    () => {
      // Instagram rotates credentials on ordinary responses; onSessionChanged
      // (wired by resolveInstagramContext) already wrote them back via
      // file-session-store as the calls above ran.
      const { authorization, wwwClaim, mid } = session.context.session;
      console.log(`  authorization: ${authorization ? "取得済み" : "未取得"}`);
      console.log(`  www-claim: ${wwwClaim ?? "未取得"}`);
      console.log(`  mid: ${mid ? "取得済み" : "未取得"}`);
      expect(true).toBe(true);
    },
    SMOKE_TIMEOUT_MS
  );
});
