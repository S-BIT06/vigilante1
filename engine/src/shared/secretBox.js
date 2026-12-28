// @ts-check
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

/**
 * The keys of connected repositories, encrypted with AES-256-GCM. The app writes the same format
 * (server/src/security/crypto.ts), so both sides must run with the same ENCRYPTION_MASTER_KEY.
 */

/**
 * @typedef {Object} SecretBlob
 * @property {string} ciphertext Base64.
 * @property {string} iv Base64.
 * @property {string} authTag Base64.
 */

/**
 * @param {string} masterKey 64 hex digits, or any other text, which is hashed.
 * @returns {Buffer}
 */
function keyBytes(masterKey) {
  if (/^[0-9a-f]{64}$/i.test(masterKey)) return Buffer.from(masterKey, "hex");
  return createHash("sha256").update(masterKey).digest();
}

/**
 * @param {string} plaintext
 * @param {string} masterKey
 * @returns {SecretBlob}
 */
export function encryptSecret(plaintext, masterKey) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyBytes(masterKey), iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return { ciphertext: encrypted.toString("base64"), iv: iv.toString("base64"), authTag: cipher.getAuthTag().toString("base64") };
}

/**
 * @param {SecretBlob} blob
 * @param {string} masterKey
 * @returns {string}
 * @throws {Error} When the blob was encrypted with another key, or was changed.
 */
export function decryptSecret(blob, masterKey) {
  try {
    const decipher = createDecipheriv("aes-256-gcm", keyBytes(masterKey), Buffer.from(blob.iv, "base64"));
    decipher.setAuthTag(Buffer.from(blob.authTag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(blob.ciphertext, "base64")), decipher.final()]).toString("utf8");
  } catch {
    // The cause says nothing a reader can act on, and could describe the key.
    throw new Error("Cannot read a saved key: ENCRYPTION_MASTER_KEY differs between the app and the engine. Set the same value for both and connect the repository again.");
  }
}
