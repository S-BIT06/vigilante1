import crypto from 'node:crypto';
import { config } from '../config.js';

function getMasterKeyBuffer(keySource = config.encryptionMasterKey): Buffer {
  if (/^[0-9a-fA-F]{64}$/.test(keySource)) {
    return Buffer.from(keySource, 'hex');
  }
  return crypto.createHash('sha256').update(keySource).digest();
}

export interface EncryptedBlob {
  ciphertext: string;
  iv: string;
  authTag: string;
  last4: string;
}

export function encryptSecret(plaintext: string, keySource?: string): EncryptedBlob {
  const key = getMasterKeyBuffer(keySource);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const trimmed = plaintext.trim();
  const last4 = trimmed.length >= 4 ? trimmed.slice(-4) : '••••';
  return {
    ciphertext: encrypted.toString('base64'),
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
    last4,
  };
}

export function decryptSecret(
  blob: Pick<EncryptedBlob, 'ciphertext' | 'iv' | 'authTag'>,
  keySource?: string,
): string {
  const key = getMasterKeyBuffer(keySource);
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(blob.iv, 'base64'),
  );
  decipher.setAuthTag(Buffer.from(blob.authTag, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(blob.ciphertext, 'base64')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

export function hashToken(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

export function randomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('hex');
}

export function redactSecrets(input: string, secrets: string[]): string {
  let output = input;
  for (const s of secrets) {
    if (s && s.length >= 6) {
      output = output.split(s).join('[REDACTED]');
    }
  }
  return output;
}
