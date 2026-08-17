import { describe, expect, it } from "vitest";

import { DEVICE_PRESETS } from "../src/private/constants.js";
import {
  buildUserAgent,
  deriveDeviceFingerprint,
  generateDeviceFingerprint
} from "../src/private/device.js";

const SEED = "0123456789abcdef0123456789abcdef";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("buildUserAgent", () => {
  it("matches aiograpi's USER_AGENT_BASE for the android preset", () => {
    expect(buildUserAgent(DEVICE_PRESETS.android, "ja_JP")).toBe(
      "Instagram 428.0.0.47.67 Android (34/14; 480dpi; 1344x2992; Google/google; " +
        "Pixel 8 Pro; husky; husky; ja_JP; 961145276)"
    );
  });

  it("keeps the Pixel hardware fields on the ios preset", () => {
    // patch_auth.py only overrides four fields and aiograpi's set_device merges
    // over the defaults, so the rest stays Pixel. Reproduced deliberately.
    expect(buildUserAgent(DEVICE_PRESETS.ios, "ja_JP")).toBe(
      "Instagram 428.0.0.47.67 Android (26/8.0.0; 480dpi; 1344x2992; Apple; " +
        "iPhone 15 Pro Max; husky; husky; ja_JP; 961145276)"
    );
  });

  it("leaves no unresolved placeholders", () => {
    expect(buildUserAgent(DEVICE_PRESETS.android, "en_US")).not.toMatch(/[{}]/);
  });
});

describe("deriveDeviceFingerprint", () => {
  const base = {
    seed: SEED,
    userId: "user-1",
    igUsername: "example",
    preset: "android" as const,
    locale: "ja_JP"
  };

  it("is deterministic for the same account", () => {
    expect(deriveDeviceFingerprint(base)).toEqual(deriveDeviceFingerprint(base));
  });

  it("is case-insensitive on the Instagram username", () => {
    expect(deriveDeviceFingerprint({ ...base, igUsername: "EXAMPLE" }).uuid).toBe(
      deriveDeviceFingerprint(base).uuid
    );
  });

  it("gives different accounts different identifiers", () => {
    const other = deriveDeviceFingerprint({ ...base, igUsername: "someone-else" });
    const another = deriveDeviceFingerprint({ ...base, userId: "user-2" });

    expect(other.uuid).not.toBe(deriveDeviceFingerprint(base).uuid);
    expect(another.uuid).not.toBe(deriveDeviceFingerprint(base).uuid);
  });

  it("keeps each identifier distinct within one account", () => {
    const device = deriveDeviceFingerprint(base);
    const ids = [device.uuid, device.phoneId, device.clientSessionId, device.advertisingId];

    expect(new Set(ids).size).toBe(ids.length);
  });

  it("emits canonical v4 UUIDs and an aiograpi-shaped android device id", () => {
    const device = deriveDeviceFingerprint(base);

    expect(device.uuid).toMatch(UUID_PATTERN);
    expect(device.phoneId).toMatch(UUID_PATTERN);
    expect(device.clientSessionId).toMatch(UUID_PATTERN);
    expect(device.advertisingId).toMatch(UUID_PATTERN);
    expect(device.androidDeviceId).toMatch(/^android-[0-9a-f]{16}$/);
  });

  it("changes the fingerprint when the seed changes", () => {
    // Guards the operational rule: rotating the device seed looks like a new
    // phone to Instagram and triggers a challenge.
    const rotated = deriveDeviceFingerprint({ ...base, seed: `${SEED}-rotated` });

    expect(rotated.uuid).not.toBe(deriveDeviceFingerprint(base).uuid);
  });

  it("carries the preset's device settings and user agent", () => {
    const device = deriveDeviceFingerprint({ ...base, preset: "ios" });

    expect(device.settings.model).toBe("iPhone 15 Pro Max");
    expect(device.userAgent).toContain("iPhone 15 Pro Max");
  });

  it("treats a different preset as a different device", () => {
    // Sharing identifiers across presets would report one device id under two
    // phone models, which is self-contradictory to Instagram.
    const android = deriveDeviceFingerprint({ ...base, preset: "android" });
    const ios = deriveDeviceFingerprint({ ...base, preset: "ios" });

    expect(ios.uuid).not.toBe(android.uuid);
    expect(ios.androidDeviceId).not.toBe(android.androidDeviceId);
  });
});

describe("generateDeviceFingerprint", () => {
  it("produces a fresh, well-formed device each time", () => {
    const first = generateDeviceFingerprint({ preset: "android", locale: "ja_JP" });
    const second = generateDeviceFingerprint({ preset: "android", locale: "ja_JP" });

    expect(first.uuid).toMatch(UUID_PATTERN);
    expect(first.androidDeviceId).toMatch(/^android-[0-9a-f]{16}$/);
    expect(first.uuid).not.toBe(second.uuid);
  });
});
