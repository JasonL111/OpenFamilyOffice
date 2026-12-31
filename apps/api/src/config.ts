import "dotenv/config";
import { readFileSync } from "node:fs";

function readKey(name: string) {
  const file = process.env[name + "_FILE"];
  const value = file ? readFileSync(file, "utf8").trim() : process.env[name];
  const bytes = Buffer.from(value ?? "", "base64");
  if (bytes.length !== 32 || bytes.toString("base64") !== value || new Set(bytes).size < 12) {
    throw Error(`${name} must be an independent 32-byte random key encoded as base64`);
  }
  return bytes;
}

const env = process.env.NODE_ENV ?? "development";
if (!["production", "development", "test"].includes(env)) throw Error("Invalid NODE_ENV");
const production = env === "production";
const webOrigin = process.env.WEB_ORIGIN ?? "http://localhost:5173";
const origin = new URL(webOrigin);
const secure = process.env.COOKIE_SECURE === "true";
const clamavHost = process.env.CLAMAV_HOST?.trim();
if (origin.origin !== webOrigin || !["http:", "https:"].includes(origin.protocol)) {
  throw Error("WEB_ORIGIN must be a canonical HTTP(S) origin without a trailing slash");
}
if (!process.env.DATABASE_URL?.trim()) throw Error("Missing DATABASE_URL");
if (production && (!secure || origin.protocol !== "https:" || !clamavHost)) {
  throw Error("Production requires HTTPS WEB_ORIGIN, COOKIE_SECURE=true and CLAMAV_HOST");
}

const vaultKey = readKey("VAULT_KEY");
const mfaKey = readKey("MFA_KEY");
if (vaultKey.equals(mfaKey)) throw Error("MFA_KEY and VAULT_KEY must differ");

export const config = {
  env, webOrigin, vaultKey, mfaKey, clamavHost,
  port: Number(process.env.API_PORT ?? 4000),
  dataDir: process.env.DATA_DIR ?? "./data",
  cookie: { name: secure ? "__Host-fo_session" : "fo_session", secure },
} as const;
