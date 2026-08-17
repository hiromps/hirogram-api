import { constants, createCipheriv, createPublicKey, publicEncrypt, randomBytes } from "node:crypto";

/**
 * Instagram's `#PWD_INSTAGRAM:4` password envelope.
 *
 * A random 32-byte AES key is wrapped with Instagram's RSA public key
 * (PKCS#1 v1.5 — *not* OAEP) and the password is sealed with AES-256-GCM using
 * the timestamp as additional authenticated data.
 *
 * Byte layout, transcribed from aiograpi's `password_encrypt`:
 *
 *   0x01                      1 byte   version marker
 *   publicKeyId               1 byte   big-endian
 *   iv                       12 bytes
 *   len(rsaEncrypted)         2 bytes  little-endian
 *   rsaEncrypted             variable
 *   gcmTag                   16 bytes
 *   aesEncrypted             variable
 *
 * Any deviation in order or width is accepted by the transport and rejected by
 * Instagram as `bad_password`, so the layout is pinned by a fixed-vector test
 * in tests/instagram-password.test.ts.
 */

const SESSION_KEY_BYTES = 32;
const IV_BYTES = 12;

export type PasswordPublicKey = {
  /** Value of the `ig-set-password-encryption-key-id` response header. */
  id: number;
  /** Value of the `ig-set-password-encryption-pub-key` header: base64 of a PEM. */
  publicKey: string;
};

export type EncryptPasswordOptions = {
  /** Unix seconds. Injected by tests; defaults to now. */
  timestamp?: number;
  /** Injected by tests; defaults to a fresh random key. */
  sessionKey?: Buffer;
  /** Injected by tests; defaults to a fresh random IV. */
  iv?: Buffer;
};

function toKeyObject(publicKeyB64: string) {
  const decoded = Buffer.from(publicKeyB64, "base64");

  if (decoded.length === 0) {
    throw new Error("Instagramのパスワード暗号化公開鍵を取得できませんでした。");
  }

  // Instagram sends base64 of a PEM document; fall back to DER for safety.
  const text = decoded.toString("utf8");
  const isPem = text.includes("-----BEGIN");

  return createPublicKey(isPem ? text : { key: decoded, format: "der", type: "spki" });
}

export function encryptPassword(
  password: string,
  key: PasswordPublicKey,
  options: EncryptPasswordOptions = {}
): string {
  if (!Number.isInteger(key.id) || key.id < 0 || key.id > 255) {
    throw new Error(`公開鍵IDが不正です: ${key.id}`);
  }

  const sessionKey = options.sessionKey ?? randomBytes(SESSION_KEY_BYTES);
  const iv = options.iv ?? randomBytes(IV_BYTES);

  if (sessionKey.length !== SESSION_KEY_BYTES) {
    throw new Error(`セッション鍵は${SESSION_KEY_BYTES}バイトである必要があります。`);
  }
  if (iv.length !== IV_BYTES) {
    throw new Error(`IVは${IV_BYTES}バイトである必要があります。`);
  }

  const timestamp = String(options.timestamp ?? Math.floor(Date.now() / 1000));

  const rsaEncrypted = publicEncrypt(
    { key: toKeyObject(key.publicKey), padding: constants.RSA_PKCS1_PADDING },
    sessionKey
  );

  const cipher = createCipheriv("aes-256-gcm", sessionKey, iv);
  cipher.setAAD(Buffer.from(timestamp, "utf8"));
  const aesEncrypted = Buffer.concat([cipher.update(password, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();

  const sizeBuffer = Buffer.alloc(2);
  sizeBuffer.writeUInt16LE(rsaEncrypted.length, 0);

  const payload = Buffer.concat([
    Buffer.from([0x01]),
    Buffer.from([key.id]),
    iv,
    sizeBuffer,
    rsaEncrypted,
    tag,
    aesEncrypted
  ]);

  return `#PWD_INSTAGRAM:4:${timestamp}:${payload.toString("base64")}`;
}

/**
 * Split an envelope back into its parts. Used only by tests — the layout is
 * easier to assert on structurally than as an opaque base64 blob.
 */
export function parseEncryptedPassword(envelope: string): {
  timestamp: string;
  version: number;
  publicKeyId: number;
  iv: Buffer;
  rsaEncrypted: Buffer;
  tag: Buffer;
  aesEncrypted: Buffer;
} {
  const match = /^#PWD_INSTAGRAM:4:(\d+):(.+)$/.exec(envelope);

  if (!match) {
    throw new Error("パスワード暗号化データの形式が不正です。");
  }

  const payload = Buffer.from(match[2], "base64");
  const rsaLength = payload.readUInt16LE(14);
  const rsaStart = 16;
  const tagStart = rsaStart + rsaLength;

  return {
    timestamp: match[1],
    version: payload[0],
    publicKeyId: payload[1],
    iv: payload.subarray(2, 14),
    rsaEncrypted: payload.subarray(rsaStart, tagStart),
    tag: payload.subarray(tagStart, tagStart + 16),
    aesEncrypted: payload.subarray(tagStart + 16)
  };
}
