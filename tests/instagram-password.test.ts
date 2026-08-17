import { describe, expect, it } from "vitest";
import {
  constants,
  createDecipheriv,
  generateKeyPairSync,
  privateDecrypt,
  randomBytes
} from "node:crypto";

import { encryptPassword, parseEncryptedPassword } from "../src/private/password.js";

// Instagram sends the public key as base64 of a PEM document, so the fixture
// mirrors that shape rather than handing over a raw key object.
function createKeyFixture() {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = publicKey.export({ type: "spki", format: "pem" }).toString();

  return {
    privateKey,
    key: { id: 218, publicKey: Buffer.from(pem, "utf8").toString("base64") }
  };
}

describe("encryptPassword", () => {
  it("produces the #PWD_INSTAGRAM:4 envelope with the exact byte layout", () => {
    const { key } = createKeyFixture();
    const iv = randomBytes(12);
    const sessionKey = randomBytes(32);

    const envelope = encryptPassword("hunter2", key, {
      timestamp: 1_700_000_000,
      sessionKey,
      iv
    });

    expect(envelope.startsWith("#PWD_INSTAGRAM:4:1700000000:")).toBe(true);

    const parsed = parseEncryptedPassword(envelope);

    expect(parsed.version).toBe(1);
    expect(parsed.publicKeyId).toBe(218);
    expect(parsed.timestamp).toBe("1700000000");
    expect(parsed.iv.equals(iv)).toBe(true);
    expect(parsed.tag).toHaveLength(16);
    // 2048-bit RSA with PKCS#1 v1.5 always yields a 256-byte block
    expect(parsed.rsaEncrypted).toHaveLength(256);
    expect(parsed.aesEncrypted).toHaveLength("hunter2".length);
  });

  it("round-trips: the recipient can recover the password", () => {
    const { key, privateKey } = createKeyFixture();
    const password = "pä$$w0rd-日本語";

    const envelope = encryptPassword(password, key, { timestamp: 1_700_000_000 });
    const parsed = parseEncryptedPassword(envelope);

    const sessionKey = privateDecrypt(
      { key: privateKey, padding: constants.RSA_PKCS1_PADDING },
      parsed.rsaEncrypted
    );
    expect(sessionKey).toHaveLength(32);

    const decipher = createDecipheriv("aes-256-gcm", sessionKey, parsed.iv);
    // The timestamp is the additional authenticated data — a mismatch here is
    // exactly the bug that shows up as "bad_password" against real Instagram.
    decipher.setAAD(Buffer.from(parsed.timestamp, "utf8"));
    decipher.setAuthTag(parsed.tag);

    const decrypted = Buffer.concat([
      decipher.update(parsed.aesEncrypted),
      decipher.final()
    ]).toString("utf8");

    expect(decrypted).toBe(password);
  });

  it("fails authentication when the timestamp AAD does not match", () => {
    const { key, privateKey } = createKeyFixture();

    const envelope = encryptPassword("hunter2", key, { timestamp: 1_700_000_000 });
    const parsed = parseEncryptedPassword(envelope);

    const sessionKey = privateDecrypt(
      { key: privateKey, padding: constants.RSA_PKCS1_PADDING },
      parsed.rsaEncrypted
    );

    const decipher = createDecipheriv("aes-256-gcm", sessionKey, parsed.iv);
    decipher.setAAD(Buffer.from("1700000001", "utf8"));
    decipher.setAuthTag(parsed.tag);
    decipher.update(parsed.aesEncrypted);

    expect(() => decipher.final()).toThrow();
  });

  it("uses a fresh session key and IV on every call", () => {
    const { key } = createKeyFixture();

    const first = parseEncryptedPassword(encryptPassword("same", key, { timestamp: 1 }));
    const second = parseEncryptedPassword(encryptPassword("same", key, { timestamp: 1 }));

    expect(first.iv.equals(second.iv)).toBe(false);
    expect(first.aesEncrypted.equals(second.aesEncrypted)).toBe(false);
  });

  it("rejects a public key id that does not fit in one byte", () => {
    const { key } = createKeyFixture();

    expect(() => encryptPassword("hunter2", { ...key, id: 256 })).toThrow(/公開鍵ID/);
  });
});
