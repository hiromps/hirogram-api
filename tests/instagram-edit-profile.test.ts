import { describe, expect, it } from "vitest";

import { __testing } from "../src/private/account.js";

const { buildEditProfilePayload, toSubmittableUrl } = __testing;

/**
 * `accounts/edit_profile/` replaces the entire profile with the payload it is
 * given, and rejects the whole request over any single field it dislikes —
 * always with HTTP 400 and no indication of which value was at fault. Each
 * rule below was established against the live API and is invisible from the
 * code alone, so they are pinned here rather than rediscovered.
 */

/** A profile shaped like what the live API returns for a personal account. */
const CURRENT = {
  username: "oc.eat",
  full_name: "おっしー",
  gender: 1,
  biography: "現在の自己紹介",
  email: "",
  public_email: "",
  phone_number: "+818061362479",
  country_code: 81,
  external_url: "http://www.tiktok.com/@oc.eat"
};

describe("toSubmittableUrl", () => {
  it("upgrades the http links Instagram itself still returns", () => {
    // Instagram hands back http:// URLs saved years ago but its current
    // validator refuses them, so echoing one back verbatim fails the request.
    expect(toSubmittableUrl("http://example.com/x")).toBe("https://example.com/x");
  });

  it("leaves https and empty values alone", () => {
    expect(toSubmittableUrl("https://example.com")).toBe("https://example.com");
    expect(toSubmittableUrl("")).toBe("");
  });
});

describe("buildEditProfilePayload", () => {
  it("carries over the fields the caller did not touch", () => {
    // The endpoint overwrites everything, so an unmentioned field that is
    // absent from the payload is deleted from the profile.
    const data = buildEditProfilePayload({ biography: "新しい自己紹介" }, CURRENT);

    expect(data.username).toBe("oc.eat");
    expect(data.first_name).toBe("おっしー");
    expect(data.biography).toBe("新しい自己紹介");
    expect(data.external_url).toBe("https://www.tiktok.com/@oc.eat");
  });

  it("omits optional fields that are empty rather than sending an empty string", () => {
    // An empty string is validated, not ignored: sending email="" makes
    // Instagram reject the request for having no email.
    const data = buildEditProfilePayload({}, CURRENT);

    expect(data).not.toHaveProperty("email");
    expect(Object.values(data)).not.toContain("");
  });

  it("sends country_code alongside the E.164 phone number", () => {
    // The number is unparseable to Instagram without it, and the account then
    // reads as having neither email nor phone.
    const data = buildEditProfilePayload({}, CURRENT);

    expect(data.phone_number).toBe("+818061362479");
    expect(data.country_code).toBe("81");
  });

  it("falls back to public_email on accounts that report it there", () => {
    const data = buildEditProfilePayload({}, { ...CURRENT, public_email: "a@example.com" });
    expect(data.email).toBe("a@example.com");
  });

  it("distinguishes clearing the URL from leaving it alone", () => {
    // undefined means "keep it"; null means "the user cleared the field".
    expect(buildEditProfilePayload({ externalUrl: null }, CURRENT).external_url).toBe("");
    expect(buildEditProfilePayload({}, CURRENT).external_url).toBe(
      "https://www.tiktok.com/@oc.eat"
    );
  });

  it("keeps the current biography when none is supplied", () => {
    expect(buildEditProfilePayload({}, CURRENT).biography).toBe("現在の自己紹介");
  });

  it("survives a profile with nothing in it", () => {
    const data = buildEditProfilePayload({}, {});
    expect(data.gender).toBe("0");
    expect(data.biography).toBe("");
    expect(data).not.toHaveProperty("external_url");
  });
});
