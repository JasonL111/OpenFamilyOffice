import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { Secret, TOTP } from "otpauth";
import { config } from "../config.js";

export const newSecret = () => new Secret({ size: 20 }).base32;

// AAD binds each sealed authenticator to its account (or a single pending invitation).
export function sealSecret(secret: string, context: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", config.mfaKey, nonce);
  cipher.setAAD(Buffer.from(context));
  const ciphertext = Buffer.concat([cipher.update(secret, "ascii"), cipher.final()]);
  return Buffer.concat([nonce, ciphertext, cipher.getAuthTag()]).toString("base64url");
}

export function openSecret(value: string, context: string) {
  const data = Buffer.from(value, "base64url");
  const decipher = createDecipheriv("aes-256-gcm", config.mfaKey, data.subarray(0, 12));
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(data.subarray(-16));
  return Buffer.concat([decipher.update(data.subarray(12, -16)), decipher.final()]).toString("ascii");
}

// Compare the accepted step against the stored counter atomically in the caller.
export function verifyStep(secret: string, token: string | undefined) {
  if (!token || !/^\d{6}$/.test(token)) return null;
  const timestamp = Date.now();
  const totp = new TOTP({ secret: Secret.fromBase32(secret), period: 30, digits: 6 });
  const delta = totp.validate({ token, timestamp, window: 1 });
  return delta === null ? null : Math.floor(timestamp / 30_000) + delta;
}
