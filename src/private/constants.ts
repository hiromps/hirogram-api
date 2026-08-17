/**
 * Instagram Private API constants.
 *
 * These values are transcribed verbatim from aiograpi (the Python client this
 * module replaces) so that Instagram sees an identical client fingerprint
 * before and after the migration. Changing any of them makes Instagram treat
 * the caller as a different app/device, which raises a challenge on the
 * account. Do not "modernise" them without a deliberate rollout.
 *
 * Source: subzeroid/aiograpi — aiograpi/config.py and aiograpi/mixins/private.py
 */

export const API_DOMAIN = "i.instagram.com";
export const BASE_URL = `https://${API_DOMAIN}`;
export const API_V1_PREFIX = "/api/v1";

/** X-IG-App-ID. This is the Instagram *Android* app id, not the web one. */
export const APP_ID = "567067343352427";

export const APP_VERSION = "428.0.0.47.67";
export const VERSION_CODE = "961145276";
export const BLOKS_VERSIONING_ID =
  "7189b949425f9bf80ea8bd880cf5a3080b292d9b1c4b38a18d112f7c4b71e7a8";

export const CAPABILITIES = "3brTv10=";
export const CONNECTION_TYPE = "WIFI";

export const USER_AGENT_TEMPLATE =
  "Instagram {app_version} Android ({android_version}/{android_release}; " +
  "{dpi}; {resolution}; {manufacturer}; {model}; {device}; {cpu}; {locale}; {version_code})";

export type DeviceSettings = {
  android_version: number;
  android_release: string;
  dpi: string;
  resolution: string;
  manufacturer: string;
  device: string;
  model: string;
  cpu: string;
};

/** aiograpi's config.DEVICE_SETTINGS default (a Pixel 8 Pro). */
export const DEFAULT_DEVICE_SETTINGS: DeviceSettings = {
  android_version: 34,
  android_release: "14",
  dpi: "480dpi",
  resolution: "1344x2992",
  manufacturer: "Google/google",
  device: "husky",
  model: "Pixel 8 Pro",
  cpu: "husky"
};

export type DevicePreset = "android" | "ios";

/**
 * Device presets, matching docker/patch_auth.py exactly.
 *
 * aiograpi's `set_device()` merges the supplied dict over the defaults rather
 * than replacing them, so the "ios" preset keeps the Pixel's dpi/resolution/
 * device/cpu while claiming to be an iPhone. That combination is nonsensical
 * as a real device, but it is what the current production deployment sends,
 * so it is reproduced verbatim rather than corrected — an account that logged
 * in under this fingerprint must keep seeing it.
 */
export const DEVICE_PRESETS: Record<DevicePreset, DeviceSettings> = {
  android: { ...DEFAULT_DEVICE_SETTINGS },
  ios: {
    ...DEFAULT_DEVICE_SETTINGS,
    android_version: 26,
    android_release: "8.0.0",
    manufacturer: "Apple",
    model: "iPhone 15 Pro Max"
  }
};

/** Locale and timezone are supplied per account; these mirror the app's own defaults. */
export const DEFAULT_LOCALE = "ja_JP";
export const DEFAULT_TIMEZONE_OFFSET = 32400; // Asia/Tokyo

/**
 * Country stays at aiograpi's default. The current login route sends only
 * locale and timezone, so every existing session was established with US/1 —
 * switching to JP/81 would change the login payload for accounts that already
 * exist. Left as-is deliberately.
 */
export const DEFAULT_COUNTRY = "US";
export const DEFAULT_COUNTRY_CODE = 1;
