# Hirogram-API

A TypeScript client for Instagram's private (mobile-app) API — device-fingerprinted, request-signed, and session-persisting.

## Scope

This package covers **authenticated operations on Instagram accounts you control**: profile editing, posting (photo/video/story/album), direct messages, the follow graph, comments, insights, and hashtag search. It is not a public-data scraper and it is not a bulk-automation toolkit.

Non-goals, carried over deliberately from the project this was extracted from:

- No bulk/mass follow, like, comment, or DM sending. Every write method takes exactly one target.
- No CAPTCHA-solving, checkpoint-bypassing, or rate-limit-evasion features.
- Responses are always mapped into typed shapes — this package never hands back raw, undocumented Instagram JSON.
- Failures always normalize to a single `InstagramApiError` type with a stable `code`.

Automating an Instagram account against undocumented, unofficial APIs carries real risk of the account being challenged, rate-limited, or disabled. This package makes the mechanics of that automation reliable; it does not make the automation itself safe. Use it in accordance with Instagram's Terms of Service and at your own risk.

## Install

```bash
npm install hirogram-api
```

Node.js 20+ is required. `sharp` (used to transcode non-JPEG images before upload) pulls in a native prebuilt binary, so install size is larger than a pure-JS package.

## Quick start

```ts
import { resolveInstagramContext, createHirogramClient } from "hirogram-api";
import { createInMemorySessionStore } from "hirogram-api/stores/memory";

const sessionStore = createInMemorySessionStore();

const session = await resolveInstagramContext({
  accountKey: "my-account-1",       // any stable string you choose
  username: "the_instagram_username",
  sessionStore,
  deviceSeed: process.env.DEVICE_SEED_SECRET!, // see "Device fingerprint" below
  proxy: process.env.RESIDENTIAL_PROXY_URL      // recommended — see "Proxying"
});

const client = createHirogramClient(session);

const profile = await client.getUserByUsername("instagram");
console.log(profile.followerCount);
```

The first call for a given `accountKey` has no session yet — one is derived deterministically from `deviceSeed` + `accountKey` + `username`. To actually authenticate, log in first:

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
    // Instagram wants additional verification — see "Login, 2FA and challenges" below.
  }
  throw error;
}
```

## Persisting sessions in production

`createInMemorySessionStore()` loses everything on process restart — fine for local development and tests, not for a real deployment. Implement the `SessionStore` interface against your own storage:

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

Instagram rotates credentials (a refreshed bearer token, a new "www-claim") on ordinary responses, not just at login — `save` can be called after almost any request, so it should be cheap and reliable.

`ChallengeStore` follows the same pattern for in-flight login verification challenges — see its type definition for the shape.

## Device fingerprint

**Do not modify `src/private/constants.ts` or `src/private/device.ts`.**

These values are transcribed from real Instagram Android app behavior so that Instagram sees a consistent client fingerprint. Changing them — even values that look cosmetic — makes Instagram treat the caller as a different app or device, which raises a verification challenge on the account.

The `deviceSeed` you pass to `resolveInstagramContext` / `createInstagramSession` derives a stable, per-account device fingerprint (UUID, phone ID, Android device ID, etc). **This secret must never change once accounts exist** — Instagram treats a changed fingerprint as "same account, new phone" and challenges the login. Its only purpose is recoverability: if a stored session is ever lost, the same seed regenerates byte-identical device identifiers instead of presenting Instagram with a brand-new device.

## Proxying

Instagram treats a change of source IP as a suspicious login. If you operate more than one account, pin each account to one stable residential proxy (`proxy` on `resolveInstagramContext`/`createInstagramSession`) rather than rotating IPs or sharing a datacenter IP across accounts.

## Login, 2FA, and challenges

`createInstagramSession` can throw:

- A plain `InstagramApiError` with `code: "UNAUTHORIZED"` when two-factor is required and no `verificationCode` was supplied — pass the code the user received on a retried call.
- `ChallengeRequiredError` (extends `InstagramApiError`) when Instagram wants additional verification. It carries `.challengePath` and `.session` — persist both (typically via a `ChallengeStore`) and drive the challenge with `inspectChallenge` → `sendChallengeCode` → `completeChallenge` from the package root.

```ts
import { inspectChallenge, sendChallengeCode, completeChallenge } from "hirogram-api";
import { createInMemoryChallengeStore } from "hirogram-api/stores/memory";

const challengeStore = createInMemoryChallengeStore();

// after catching ChallengeRequiredError:
const challengeId = await challengeStore.create({
  accountKey: "my-account-1",
  username: "the_instagram_username",
  challengePath: error.challengePath,
  session: error.session,
  context: {}
});

const state = await inspectChallenge({ challengeStore, accountKey: "my-account-1", challengeId });
// state.methods tells you which delivery methods ("email" | "sms") are offered

await sendChallengeCode({ challengeStore, accountKey: "my-account-1", challengeId, method: "email" });

const completion = await completeChallenge({
  challengeStore,
  accountKey: "my-account-1",
  challengeId,
  code: "123456" // from the email/SMS
});

await sessionStore.save("my-account-1", completion.session);
```

## Error handling

Every failure is an `InstagramApiError` (extends `Error`) with:

- `code` — a stable `InstagramErrorCode` (`"UNAUTHORIZED"`, `"RATE_LIMITED"`, `"FORBIDDEN"`, etc). Branch on this, not on `message`.
- `status` — the HTTP status Instagram (or this package) associated with the failure.
- `retryable` — whether retrying the same request might succeed.
- `message` — a human-readable Japanese description, carried over from the source project. Catch the error and supply your own copy if you need a different language.

## What's not included

- `client.impl` migration flags, `canAutoReplyProceed`, and other business rules specific to the project this was extracted from — those belong in your application, not this package.
- Progress reporting for `getAllUserPosts` is a plain callback (`onProgress`) instead of a persisted, poll-able job — build that layer yourself if you need it across separate requests/processes.
- Public-data scraping (arbitrary users' full post history without following them, hashtag research at scale, etc). Use a dedicated public-data provider for that; this package only covers the authenticated private API.

## License

MIT — see [LICENSE](./LICENSE).
