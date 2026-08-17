import { describe, expect, it } from "vitest";

import { MESSAGES, mapIgError } from "../src/private/ig-errors.js";

describe("mapIgError — body wins over status", () => {
  // Instagram answers most failures with HTTP 400 and puts the reason in the
  // body, so branching on the status alone would collapse every case into one.
  it("distinguishes causes that all arrive as 400", () => {
    expect(mapIgError(400, { message: "checkpoint_required" }).message).toBe(
      MESSAGES.challengeRequired
    );
    expect(mapIgError(400, { message: "feedback_required" }).message).toBe(
      MESSAGES.feedbackRequired
    );
    expect(mapIgError(400, { error_type: "bad_password" }).message).toBe(MESSAGES.badPassword);
    expect(mapIgError(400, { message: "login_required" }).message).toBe(MESSAGES.loginRequired);
  });
});

describe("mapIgError — challenges", () => {
  it("detects challenge and checkpoint wording", () => {
    for (const body of [
      { message: "challenge_required" },
      { message: "checkpoint_required" },
      { checkpoint_url: "https://i.instagram.com/challenge/" },
      { challenge: { url: "https://i.instagram.com/challenge/" } }
    ]) {
      const error = mapIgError(400, body);
      expect(error.code).toBe("FORBIDDEN");
      expect(error.message).toBe(MESSAGES.challengeRequired);
    }
  });

  it("treats a spam flag as feedback_required", () => {
    const error = mapIgError(400, { spam: true, feedback_title: "アクションをブロックしました" });
    expect(error.message).toBe(MESSAGES.feedbackRequired);
  });

  it("prefers feedback_required over a challenge mention", () => {
    // A soft block and a checkpoint need different user instructions.
    const error = mapIgError(400, { message: "feedback_required", checkpoint_url: "x" });
    expect(error.message).toBe(MESSAGES.feedbackRequired);
  });
});

describe("mapIgError — credentials", () => {
  it("maps two-factor to the migration instructions", () => {
    expect(mapIgError(400, { two_factor_required: true }).message).toBe(MESSAGES.twoFactor);
    expect(mapIgError(400, { message: "two_factor_required" }).message).toBe(MESSAGES.twoFactor);
  });

  it("maps an IP block to the proxy guidance", () => {
    const error = mapIgError(403, {
      message: "Your IP address has been flagged, please change your IP address"
    });
    expect(error.code).toBe("FORBIDDEN");
    expect(error.message).toBe(MESSAGES.ipBlocked);
  });
});

describe("mapIgError — throttling", () => {
  it("recognises the wait-a-few-minutes wording as a rate limit", () => {
    const error = mapIgError(400, { message: "Please wait a few minutes before you try again." });
    expect(error.code).toBe("RATE_LIMITED");
    expect(error.message).toBe(MESSAGES.rateLimited);
  });

  it("maps HTTP 429 even with an unhelpful body", () => {
    expect(mapIgError(429, {}).code).toBe("RATE_LIMITED");
  });

  // The client sends the account's own locale, so Instagram rejects a throttled
  // login in Japanese. This exact body previously reached a user as the
  // generic fallback message because every needle here was English.
  it("recognises the Japanese wait-and-retry wording", () => {
    const error = mapIgError(400, {
      message: "数分してからもう一度実行してください。",
      status: "fail"
    });
    expect(error.code).toBe("RATE_LIMITED");
    expect(error.message).toBe(MESSAGES.rateLimited);
  });

  // A Japanese action block reads similarly but needs different instructions,
  // and only the ordering of the branches keeps the two apart.
  it("still prefers feedback_required over the Japanese throttle wording", () => {
    const error = mapIgError(400, {
      message: "feedback_required",
      feedback_message: "しばらく時間をおいてからもう一度実行してください。"
    });
    expect(error.message).toBe(MESSAGES.feedbackRequired);
  });
});

describe("mapIgError — field validation errors", () => {
  // Instagram returns form errors as `message: {errors: [...]}`, already
  // localised and specific. Reading `message` as a string discards them and
  // leaves the user with a generic failure.
  it("surfaces the messages Instagram supplied", () => {
    const error = mapIgError(400, {
      message: {
        errors: ["正しいウェブサイトURLを入力してください。", "メールアドレスまたは認証済みの電話番号が必要です。"]
      },
      status: "fail"
    });

    expect(error.code).toBe("INVALID_INPUT");
    expect(error.message).toContain("正しいウェブサイトURL");
    expect(error.message).toContain("メールアドレスまたは認証済みの電話番号");
  });

  it("handles the errors arriving as a bare array", () => {
    const error = mapIgError(400, { message: ["ひとつめ", "ふたつめ"], status: "fail" });
    expect(error.message).toBe("ひとつめ\nふたつめ");
  });

  it("falls through when there are no field errors", () => {
    expect(mapIgError(400, { message: { errors: [] }, status: "fail" }).code).toBe("BAD_GATEWAY");
    expect(mapIgError(400, { message: {} }).code).toBe("BAD_GATEWAY");
  });

  it("does not mistake a string message for field errors", () => {
    expect(mapIgError(400, { message: "checkpoint_required" }).code).toBe("FORBIDDEN");
  });
});

describe("mapIgError — fallbacks", () => {
  it("marks server-side failures retryable", () => {
    expect(mapIgError(500, {}).retryable).toBe(true);
    expect(mapIgError(503, {}).code).toBe("SERVICE_UNAVAILABLE");
    expect(mapIgError(502, {}).code).toBe("BAD_GATEWAY");
  });

  it("does not mark user-actionable failures retryable", () => {
    expect(mapIgError(400, { message: "challenge_required" }).retryable).toBe(false);
    expect(mapIgError(400, { error_type: "bad_password" }).retryable).toBe(false);
  });

  it("maps 404 to not-found", () => {
    expect(mapIgError(404, {}).code).toBe("NOT_FOUND");
    expect(mapIgError(400, { message: "User not found" }).code).toBe("NOT_FOUND");
  });

  it("survives a non-object body", () => {
    expect(mapIgError(500, "<html>502 Bad Gateway</html>").code).toBe("BAD_GATEWAY");
    expect(mapIgError(400, null).code).toBe("BAD_GATEWAY");
    expect(mapIgError(400, undefined).code).toBe("BAD_GATEWAY");
  });

  it("always produces a Japanese message", () => {
    for (const body of [{}, null, { message: "something unrecognised" }]) {
      expect(mapIgError(400, body).message).toMatch(/[ぁ-んァ-ン一-龠]/);
    }
  });
});
