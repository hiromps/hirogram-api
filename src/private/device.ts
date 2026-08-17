import { createHmac, randomUUID, randomBytes } from "node:crypto";

import {
  APP_VERSION,
  DEVICE_PRESETS,
  USER_AGENT_TEMPLATE,
  VERSION_CODE,
  type DevicePreset,
  type DeviceSettings
} from "./constants.js";

/**
 * The per-account identifiers Instagram uses to recognise a device.
 *
 * Instagram treats a change in these values as "same account, new phone" and
 * answers with a challenge. They are generated once when an account is added,
 * persisted, and never regenerated.
 */
export type DeviceFingerprint = {
  preset: DevicePreset;
  /** X-IG-Device-ID, and `guid` in the login payload. */
  uuid: string;
  /** X-IG-Family-Device-ID, and `phone_id` in the login payload. */
  phoneId: string;
  clientSessionId: string;
  advertisingId: string;
  /** X-IG-Android-ID, and `device_id` in the login payload. */
  androidDeviceId: string;
  settings: DeviceSettings;
  userAgent: string;
  appVersion: string;
  versionCode: string;
  locale: string;
};

/**
 * Build the User-Agent exactly the way aiograpi's USER_AGENT_BASE.format() does.
 * The placeholder names come from the upstream template, so they are snake_case
 * on purpose.
 */
export function buildUserAgent(settings: DeviceSettings, locale: string): string {
  const values: Record<string, string> = {
    app_version: APP_VERSION,
    version_code: VERSION_CODE,
    locale,
    android_version: String(settings.android_version),
    android_release: settings.android_release,
    dpi: settings.dpi,
    resolution: settings.resolution,
    manufacturer: settings.manufacturer,
    model: settings.model,
    device: settings.device,
    cpu: settings.cpu
  };

  return USER_AGENT_TEMPLATE.replace(/\{(\w+)\}/g, (match, key: string) => values[key] ?? match);
}

/** Shape 16 bytes into a canonical v4 UUID string. */
function uuidFromBytes(bytes: Buffer): string {
  const b = Buffer.from(bytes.subarray(0, 16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;

  const hex = b.toString("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32)
  ].join("-");
}

function derive(seed: string, scope: string, label: string): Buffer {
  return createHmac("sha256", seed).update(`${scope}:${label}`).digest();
}

/**
 * Derive a device fingerprint deterministically from the seed secret.
 *
 * This is what makes the fingerprint recoverable: the stored `ig_session` is
 * the source of truth, but if it is ever lost we can regenerate byte-identical
 * identifiers instead of presenting Instagram with a brand new device.
 * Consequently the device seed secret must never change once accounts exist.
 */
export function deriveDeviceFingerprint(params: {
  seed: string;
  userId: string;
  igUsername: string;
  preset: DevicePreset;
  locale: string;
}): DeviceFingerprint {
  const { seed, userId, igUsername, preset, locale } = params;

  // The preset belongs in the scope: a different preset is a different phone,
  // and deriving the same identifiers for both would claim one device id while
  // reporting two different models — an inconsistency Instagram can see.
  const scope = `${userId}:${igUsername.toLowerCase()}:${preset}`;

  const settings = { ...DEVICE_PRESETS[preset] };

  return {
    preset,
    uuid: uuidFromBytes(derive(seed, scope, "uuid")),
    phoneId: uuidFromBytes(derive(seed, scope, "phone_id")),
    clientSessionId: uuidFromBytes(derive(seed, scope, "client_session_id")),
    advertisingId: uuidFromBytes(derive(seed, scope, "advertising_id")),
    // aiograpi's format: "android-" + 16 hex chars
    androidDeviceId: `android-${derive(seed, scope, "android_device_id").toString("hex").slice(0, 16)}`,
    settings,
    userAgent: buildUserAgent(settings, locale),
    appVersion: APP_VERSION,
    versionCode: VERSION_CODE,
    locale
  };
}

/**
 * Generate a random device fingerprint, matching aiograpi's `set_uuids()`.
 * Prefer {@link deriveDeviceFingerprint} — this exists for the case where a
 * caller deliberately wants a fresh, unrecoverable device.
 */
export function generateDeviceFingerprint(params: {
  preset: DevicePreset;
  locale: string;
}): DeviceFingerprint {
  const settings = { ...DEVICE_PRESETS[params.preset] };

  return {
    preset: params.preset,
    uuid: randomUUID(),
    phoneId: randomUUID(),
    clientSessionId: randomUUID(),
    advertisingId: randomUUID(),
    androidDeviceId: `android-${randomBytes(8).toString("hex")}`,
    settings,
    userAgent: buildUserAgent(settings, params.locale),
    appVersion: APP_VERSION,
    versionCode: VERSION_CODE,
    locale: params.locale
  };
}
