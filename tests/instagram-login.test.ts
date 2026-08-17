import { describe, expect, it } from "vitest";

import { __testing } from "../src/private/login.js";
import { MESSAGES, mapIgError } from "../src/private/ig-errors.js";

const { loggedInUser, twoFactorIdentifier } = __testing;

/**
 * The login response is the one place where reading Instagram's body correctly
 * decides what the caller is told to do: retype a password, enter a 2FA code,
 * or open the official app to clear a checkpoint.
 */

describe("loggedInUser", () => {
  it("recognises a successful login", () => {
    const user = loggedInUser({
      logged_in_user: { pk: 123, username: "someone", full_name: "Some One" },
      status: "ok"
    });

    expect(user).toMatchObject({ pk: 123, username: "someone" });
  });

  it("accepts a user identified only by pk", () => {
    expect(loggedInUser({ logged_in_user: { pk: 123 } })).toBeTruthy();
  });

  it("returns null for a rejection", () => {
    expect(loggedInUser({ status: "fail", message: "checkpoint_required" })).toBeNull();
    expect(loggedInUser({ logged_in_user: {} })).toBeNull();
    expect(loggedInUser(null)).toBeNull();
    expect(loggedInUser("garbage")).toBeNull();
  });
});

describe("twoFactorIdentifier", () => {
  it("extracts the identifier needed to finish two-factor", () => {
    // Without this value the second step cannot be made at all.
    expect(
      twoFactorIdentifier({
        two_factor_required: true,
        two_factor_info: { two_factor_identifier: "abc123", username: "someone" },
        status: "fail"
      })
    ).toBe("abc123");
  });

  it("returns null when the response is not a two-factor challenge", () => {
    expect(twoFactorIdentifier({ status: "fail", message: "bad_password" })).toBeNull();
    expect(twoFactorIdentifier({ two_factor_info: {} })).toBeNull();
    expect(twoFactorIdentifier(null)).toBeNull();
  });
});

describe("login rejections map to actionable messages", () => {
  it("wrong password", () => {
    const error = mapIgError(400, {
      error_type: "bad_password",
      message: "The password you entered is incorrect.",
      status: "fail"
    });

    expect(error.code).toBe("UNAUTHORIZED");
    expect(error.message).toBe(MESSAGES.badPassword);
  });

  it("checkpoint", () => {
    const error = mapIgError(400, {
      message: "checkpoint_required",
      checkpoint_url: "https://i.instagram.com/challenge/",
      status: "fail"
    });

    expect(error.code).toBe("FORBIDDEN");
    expect(error.message).toBe(MESSAGES.challengeRequired);
  });

  it("session no longer valid", () => {
    const error = mapIgError(403, {
      message: "login_required",
      error_title: "ログアウトされました",
      logout_reason: 8,
      status: "fail"
    });

    expect(error.code).toBe("UNAUTHORIZED");
    expect(error.message).toBe(MESSAGES.loginRequired);
  });

  it("two-factor without a supplied code explains the authenticator requirement", () => {
    const error = mapIgError(400, { two_factor_required: true, status: "fail" });

    expect(error.message).toBe(MESSAGES.twoFactor);
    // The "tap to approve" method issues no code, so the message has to say so.
    expect(error.message).toContain("認証アプリ");
  });
});
