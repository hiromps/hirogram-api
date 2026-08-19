import { describe, expect, it } from "vitest";

import { __testing } from "../src/private/login.js";
import { MESSAGES, mapIgError } from "../src/private/ig-errors.js";

const { loggedInUser, parseTwoFactorInfo, chooseVerificationMethod, isWrongCodeBody } = __testing;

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

describe("parseTwoFactorInfo", () => {
  it("extracts the identifier needed to finish two-factor", () => {
    // Without this value the second step cannot be made at all.
    expect(
      parseTwoFactorInfo({
        two_factor_required: true,
        two_factor_info: { two_factor_identifier: "abc123", username: "someone" },
        status: "fail"
      })
    ).toMatchObject({ identifier: "abc123" });
  });

  it("distinguishes forced SMS from an authenticator app", () => {
    // Instagram sends this shape to accounts that never enabled 2FA when the
    // login looks unfamiliar — the code goes to the registered phone.
    const info = parseTwoFactorInfo({
      two_factor_required: true,
      two_factor_info: {
        two_factor_identifier: "abc123",
        sms_two_factor_on: true,
        totp_two_factor_on: false,
        obfuscated_phone_number: "+81 ** **** **34"
      },
      status: "fail"
    });

    expect(info).toMatchObject({
      smsOn: true,
      totpOn: false,
      obfuscatedPhone: "+81 ** **** **34"
    });
  });

  it("reads the method flags leniently, the way aiograpi does", () => {
    // bool / int / "1" / "true" all count as on.
    const info = parseTwoFactorInfo({
      two_factor_info: {
        two_factor_identifier: "abc123",
        sms_two_factor_on: "1",
        totp_two_factor_on: 0,
        whatsapp_two_factor_on: "true"
      }
    });

    expect(info).toMatchObject({ smsOn: true, totpOn: false, whatsappOn: true });
  });

  it("returns null when the response is not a two-factor challenge", () => {
    expect(parseTwoFactorInfo({ status: "fail", message: "bad_password" })).toBeNull();
    expect(parseTwoFactorInfo({ two_factor_info: {} })).toBeNull();
    expect(parseTwoFactorInfo(null)).toBeNull();
  });
});

describe("chooseVerificationMethod", () => {
  const base = {
    identifier: "abc123",
    whatsappOn: false,
    obfuscatedPhone: null,
    smsNotAllowedReason: null
  };

  it("picks SMS only when TOTP is not available", () => {
    expect(chooseVerificationMethod({ ...base, smsOn: true, totpOn: false })).toBe("1");
  });

  it("prefers the authenticator app whenever it is on", () => {
    expect(chooseVerificationMethod({ ...base, smsOn: true, totpOn: true })).toBe("3");
    expect(chooseVerificationMethod({ ...base, smsOn: false, totpOn: true })).toBe("3");
  });
});

describe("isWrongCodeBody", () => {
  it("recognises Instagram's wrong-code phrasings", () => {
    expect(
      isWrongCodeBody({ status: "fail", message: "Please check the code we sent you and try again." })
    ).toBe(true);
    expect(
      isWrongCodeBody({ status: "fail", error_type: "sms_code_validation_code_invalid" })
    ).toBe(true);
  });

  it("does not swallow unrelated failures", () => {
    // These have to fall through to mapIgError so the real cause is reported.
    expect(isWrongCodeBody({ status: "fail", message: "rate_limit" })).toBe(false);
    expect(isWrongCodeBody({ status: "ok" })).toBe(false);
    expect(isWrongCodeBody(null)).toBe(false);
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

    // The structured code is what callers key the inline code field on — it
    // used to string-match the message, which broke on any rewording.
    expect(error.code).toBe("TWO_FACTOR_REQUIRED");
    expect(error.message).toBe(MESSAGES.twoFactor);
    // The "tap to approve" method issues no code, so the message has to say so.
    expect(error.message).toContain("認証アプリ");
  });
});
