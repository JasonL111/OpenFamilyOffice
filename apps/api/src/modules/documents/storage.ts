import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, unlink } from "node:fs/promises";
import { join } from "node:path";
import { config } from "../../config.js";

type Item = {
  id: string; householdId: string; storageKey: string; mimeType: string; sizeBytes: number;
};

// v1 envelope: AES-GCM wrapped 32-byte file key, then AES-GCM file contents.
// Each record has a 12-byte IV and a 16-byte tag. The tag must verify before
// any bytes are sent to a client. Bind the two records to immutable metadata.
const overhead = 12 + 16;
const wrappedSize = 32 + overhead;
const directory = join(config.dataDir, "documents");

function location(item: Item, legacy = false) {
  if (!/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(item.storageKey)) {
    throw new Error("Invalid document storage key");
  }
  return join(directory, item.storageKey + (legacy ? "" : ".v1"));
}

function aad(item: Item, purpose: "key" | "body") {
  return Buffer.from(JSON.stringify([
    "vault:v1", purpose, item.householdId, item.id, item.storageKey, item.mimeType, item.sizeBytes,
  ]));
}

function seal(key: Buffer, bytes: Buffer, binding: Buffer) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(binding);
  const result = cipher.update(bytes);
  return Buffer.concat([iv, result, cipher.final(), cipher.getAuthTag()]);
}

function unseal(key: Buffer, record: Buffer, binding: Buffer) {
  const cipher = createDecipheriv("aes-256-gcm", key, record.subarray(0, 12));
  cipher.setAuthTag(record.subarray(-16));
  cipher.setAAD(binding);
  const result = cipher.update(record.subarray(12, -16));
  cipher.final();
  return result;
}

export async function store(item: Item, bytes: Buffer) {
  if (item.sizeBytes !== bytes.length) throw new Error("Incorrect document size");
  const fileKey = randomBytes(32);
  const wrapped = seal(config.vaultKey, fileKey, aad(item, "key"));
  const encrypted = seal(fileKey, bytes, aad(item, "body"));
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const file = await open(location(item), "wx", 0o600);
  try {
    try {
      await file.writeFile(wrapped);
      await file.writeFile(encrypted);
      await file.sync();
    } finally {
      await file.close();
    }
  } catch (err) {
    await remove(item);
    throw err;
  }
}

export async function readDocument(item: Item, legacy = false) {
  const file = await open(location(item, legacy), constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await file.stat();
    const expected = item.sizeBytes + (legacy ? 0 : wrappedSize + overhead);
    // The original vault allowed uploads of up to 50 MiB.
    if (!stat.isFile() || stat.size !== expected || item.sizeBytes > 50 * 1024 * 1024) {
      throw new Error("Incorrect document size");
    }
    const record = await file.readFile();
    if (legacy) return record;
    const key = unseal(config.vaultKey, record.subarray(0, wrappedSize), aad(item, "key"));
    return unseal(key, record.subarray(wrappedSize), aad(item, "body"));
  } finally {
    await file.close();
  }
}

export async function remove(item: Item, legacy = false) {
  await unlink(location(item, legacy));
}
