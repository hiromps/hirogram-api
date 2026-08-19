# Hirogram-API

Instagramの非公開API(スマホアプリが使っているAPI)をTypeScriptから叩くためのクライアントです。デバイス指紋の生成、リクエスト署名、セッションの永続化までを面倒みます。

## できること・できないこと

このパッケージがカバーするのは**自分が管理しているInstagramアカウントに対する、認証済み操作**です。プロフィール編集、投稿(写真・動画・ストーリー・アルバム)、DM、フォロー/フォロワー、コメント、インサイト、ハッシュタグ検索。第三者アカウントの公開データを大量に収集するスクレイパーではなく、大量フォロー・大量DM送信のための自動化ツールでもありません。

抽出元のプロジェクトから意図的に引き継いでいる非対応方針:

- 大量フォロー・大量いいね・大量コメント・大量DM送信はしません。書き込み系のメソッドは必ず1件ずつしか受け付けません。
- CAPTCHA突破・チェックポイント回避・レート制限の迂回といった機能は持ちません。
- 上流(Instagram)の生レスポンスをそのまま返すことはありません。必ず型付きの形へマッピングしてから返します。
- 失敗は必ず1種類の `InstagramApiError`(安定した `code` 付き)に正規化されます。

非公開・非公式のAPIを相手に自動化を行う以上、アカウントがチャレンジ(本人確認)を要求されたり、レート制限を受けたり、最悪停止させられたりするリスクは常にあります。このパッケージが保証するのは「自動化の仕組みが壊れずに動くこと」であって、「その自動化行為自体が安全であること」ではありません。Instagramの利用規約を踏まえたうえで、自己責任で使ってください。

## インストール

```bash
npm install hirogram-api
```

Node.js 20以上が必要です。アップロード前の画像変換に `sharp` を使っているため、ネイティブのビルド済みバイナリが一緒に入ります。純粋なJSだけのパッケージよりインストールサイズは大きくなります。

## クイックスタート

```ts
import { resolveInstagramContext, createHirogramClient } from "hirogram-api";
import { createInMemorySessionStore } from "hirogram-api/stores/memory";

const sessionStore = createInMemorySessionStore();

const session = await resolveInstagramContext({
  accountKey: "my-account-1",       // 自分で決める任意の固定文字列
  username: "the_instagram_username",
  sessionStore,
  deviceSeed: process.env.DEVICE_SEED_SECRET!, // 詳しくは下記「デバイス指紋」を参照
  proxy: process.env.RESIDENTIAL_PROXY_URL      // 推奨。下記「プロキシ」を参照
});

const client = createHirogramClient(session);

const profile = await client.getUserByUsername("instagram");
console.log(profile.followerCount);
```

ある `accountKey` に対して初めて呼び出したときはまだセッションが無い状態です。その場合は `deviceSeed` + `accountKey` + `username` から決定的に(毎回同じ値が)導出されます。実際にInstagramへログインするには、先にログイン処理を行います:

```ts
import { createInstagramSession, ChallengeRequiredError } from "hirogram-api";

try {
  const login = await createInstagramSession({
    accountKey: "my-account-1",
    username: "the_instagram_username",
    password: "...",
    deviceSeed: process.env.DEVICE_SEED_SECRET!
  });

  await sessionStore.save("my-account-1", login.state);
} catch (error) {
  if (error instanceof ChallengeRequiredError) {
    // Instagram側が追加の本人確認を要求してきた場合。下記「ログイン・2段階認証・本人確認」を参照
  }
  throw error;
}
```

## 本番環境でのセッション永続化

`createInMemorySessionStore()` はプロセスを再起動すると中身が消えます。ローカル開発やテストには十分ですが、本番運用には向きません。自前のストレージに対して `SessionStore` インターフェースを実装してください:

```ts
import type { SessionStore } from "hirogram-api";

const sessionStore: SessionStore = {
  async load(accountKey) {
    const row = await db.query("select ig_session from accounts where key = $1", [accountKey]);
    return row?.ig_session ?? null;
  },
  async save(accountKey, state) {
    await db.query("update accounts set ig_session = $2 where key = $1", [accountKey, state]);
  }
};
```

Instagramはログイン時だけでなく、通常のレスポンスの中でも認証情報(アクセストークンの更新、"www-claim"の再発行など)を更新してきます。つまり `save` はほぼどのリクエストの後でも呼ばれ得るので、軽量かつ確実に動く実装にしておいてください。

ログイン確認待ちの状態を扱う `ChallengeStore` も同じ考え方です。形については型定義を参照してください。

## デバイス指紋について(重要)

**`src/private/constants.ts` と `src/private/device.ts` の値は絶対に変更しないでください。**

これらの値は実際のInstagram Androidアプリの挙動を写し取ったもので、Instagram側に一貫したクライアントの見え方をさせるためのものです。一見どうでもよさそうな値でも変更すると、Instagramはそれを別のアプリ・別の端末として扱い、アカウントに本人確認(チャレンジ)を要求してきます。

`resolveInstagramContext` / `createInstagramSession` に渡す `deviceSeed` は、アカウントごとに安定したデバイス指紋(UUID・phone ID・Android device IDなど)を導出するための種です。**このシークレットは、一度アカウントを作った後は絶対に変更しないでください。** Instagramは指紋が変わると「同じアカウントなのに新しい端末が現れた」と解釈し、ログインにチャレンジを課してきます。この仕組みの目的はあくまで「復元可能にすること」で、保存していたセッションを万一失っても、同じシードから同じ端末識別子を再生成できるため、Instagramに新しい端末として見せずに済みます。

## プロキシについて

Instagramは接続元IPアドレスの変化を「怪しいログイン」として扱います。複数アカウントを運用する場合は、IPをローテーションしたりデータセンターIPを複数アカウントで使い回したりせず、1アカウントにつき1つの安定したレジデンシャルプロキシを固定で割り当ててください(`resolveInstagramContext`/`createInstagramSession` の `proxy` オプション)。

## ログイン・2段階認証・本人確認(チャレンジ)

`createInstagramSession` は以下の例外を投げることがあります:

- **認証アプリ(TOTP)の2段階認証**が必要なのに `verificationCode` を渡していない場合、`code: "TWO_FACTOR_REQUIRED"` を持つ通常の `InstagramApiError`。認証アプリのコードはいつでも生成できるので、ユーザーが受け取ったコードを `verificationCode` に渡して再度呼び出してください(インライン方式)。
- **Instagramが強制するSMS認証**の場合、`TwoFactorSmsRequiredError`(`InstagramApiError` を継承、`code: "TWO_FACTOR_REQUIRED"`)。**2段階認証を設定していないアカウントでも、見慣れないログインに対して発行されます。** `.info`(識別子・マスク済み電話番号など)と `.session` を持つので、これらを `ChallengeStore` へ `context.kind = "two_factor"` で保存し、`sendTwoFactorSms`(SMSが届かないときの再送)→ `completeTwoFactorLogin` の順で完了させてください。最初のコードはログイン応答と同時にIGが送信します。
- Instagram側が追加の本人確認を要求してきた場合、`ChallengeRequiredError`(`InstagramApiError` を継承)。`.challengePath` と `.session` を持っているので、この2つを(通常は `ChallengeStore` 経由で)保存し、パッケージ本体が提供する `inspectChallenge` → `sendChallengeCode` → `completeChallenge` の順で本人確認を進めてください。

```ts
import { inspectChallenge, sendChallengeCode, completeChallenge } from "hirogram-api";
import { createInMemoryChallengeStore } from "hirogram-api/stores/memory";

const challengeStore = createInMemoryChallengeStore();

// ChallengeRequiredError を catch した後:
const challengeId = await challengeStore.create({
  accountKey: "my-account-1",
  username: "the_instagram_username",
  challengePath: error.challengePath,
  session: error.session,
  context: {}
});

const state = await inspectChallenge({ challengeStore, accountKey: "my-account-1", challengeId });
// state.methods に、選べる確認方法("email" | "sms")が入っている

await sendChallengeCode({ challengeStore, accountKey: "my-account-1", challengeId, method: "email" });

const completion = await completeChallenge({
  challengeStore,
  accountKey: "my-account-1",
  challengeId,
  code: "123456" // メールやSMSに届いたコード
});

await sessionStore.save("my-account-1", completion.session);
```

強制SMS認証(`TwoFactorSmsRequiredError`)は同じ `ChallengeStore` を使い、`context.kind` で区別します:

```ts
import { sendTwoFactorSms, completeTwoFactorLogin, TWO_FACTOR_SENTINEL_PATH } from "hirogram-api";

// TwoFactorSmsRequiredError を catch した後:
const twoFactorId = await challengeStore.create({
  accountKey: "my-account-1",
  username: "the_instagram_username",
  challengePath: TWO_FACTOR_SENTINEL_PATH, // 2FAレコードにIGのパスは無いので番兵値
  session: error.session,
  context: {
    kind: "two_factor",
    twoFactor: { identifier: error.info.identifier, obfuscatedPhone: error.info.obfuscatedPhone }
  }
});

// SMSが数分待っても届かないときだけ再送(最初のコードはログイン時に送信済み)
// await sendTwoFactorSms({ challengeStore, accountKey: "my-account-1", twoFactorId });

const completion = await completeTwoFactorLogin({
  challengeStore,
  accountKey: "my-account-1",
  twoFactorId,
  code: "123456" // SMSに届いたコード
});

await sessionStore.save("my-account-1", completion.session);
```

> **注意:** SMS再送エンドポイントと `verification_method: "1"`(SMS)は aiograpi 由来ではなく、実アカウントでの確認が済んでいません。どちらも安全側に劣化します(再送は任意・method は失敗時に `"3"` へ一度フォールバック)。

## エラーハンドリング

すべての失敗は `InstagramApiError`(`Error` を継承)として表現され、以下を持ちます:

- `code` — 安定した `InstagramErrorCode`(`"UNAUTHORIZED"`、`"RATE_LIMITED"`、`"FORBIDDEN"` など)。分岐はこちらで行ってください。`message` の文字列で分岐しないこと。
- `status` — Instagram(または本パッケージ)がその失敗に紐づけたHTTPステータス。
- `retryable` — 同じリクエストをリトライすれば成功する可能性があるかどうか。
- `message` — 抽出元プロジェクトからそのまま引き継いだ、人間向けの日本語の説明文。別の言語で表示したい場合は、エラーを catch して `code` を見て自前の文言を出してください。

## 含まれていないもの

- `client.impl` の移行フラグ、`canAutoReplyProceed` など、抽出元プロジェクト固有のビジネスルール。これらはアプリ側で実装すべきもので、本パッケージの責務ではありません。
- `getAllUserPosts` の進捗報告は、永続化されてポーリング可能なジョブではなく、単純な `onProgress` コールバックです。複数のリクエスト・プロセスをまたいで進捗を追いたい場合は、その仕組みは自前で構築してください。
- 公開データの大規模収集(フォローしていない任意ユーザーの全投稿取得、大規模なハッシュタグリサーチなど)。そうした用途には専用の公開データ提供サービスを使ってください。本パッケージがカバーするのは、あくまで認証済みの非公開APIだけです。

## ライセンス

MIT — [LICENSE](./LICENSE) を参照してください。
