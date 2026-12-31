import { prisma } from "../../db.js";
import { clean } from "./inspection.js";
import { readDocument, remove, store } from "./storage.js";

// Run offline after taking a consistent backup. Keep originals until a separate,
// explicit purge verifies that the decrypted content equals the original.
async function migrate() {
  const flags = process.argv.slice(2);
  const purge = flags.length === 1 && flags[0] === "--purge-legacy";
  if (flags.length && !purge) throw new Error("Unexpected arguments");
  const existing = await prisma.document.findFirst({ where: { encryptionVersion: 1 } });
  // Reject a different vault key before converting plaintext on a resumed run.
  if (existing) await readDocument(existing);
  if (purge && await prisma.document.count({ where: { encryptionVersion: { not: 1 } } })) {
    throw new Error("Complete vault:migrate before purging");
  }
  // Validate the complete vault before the first deletion. Re-read and
  // compare each pair again during removal. The service must be offline.
  if (purge) await walk("preflight");
  console.log(await walk(purge ? "purge" : "convert"));
}

async function walk(mode: "convert" | "preflight" | "purge") {
  let cursor: string | undefined;
  let converted = 0, removed = 0, verified = 0;
  for (;;) {
    const batch = await prisma.document.findMany({
      where: cursor ? { id: { gt: cursor } } : {},
      orderBy: { id: "asc" },
      take: 100,
    });
    if (!batch.length) break;
    for (const item of batch) {
      cursor = item.id;
      if (item.encryptionVersion === 0 && mode === "convert") {
        const old = await readDocument(item, true);
        if (!await clean(old)) throw new Error("File rejected by malware scanner");
        try {
          await store(item, old);
        } catch (err) {
          // A previous interrupted run may have already written this copy.
          if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
        }
        if (!old.equals(await readDocument(item))) throw new Error("Encrypted copy mismatch");
        await prisma.$transaction(async (tx) => {
          await tx.document.update({
            where: { id: item.id, encryptionVersion: 0 }, data: { encryptionVersion: 1 },
          });
          await tx.auditLog.create({ data: {
            householdId: item.householdId, action: "document.migrated",
            targetType: "Document", targetId: item.id,
          } });
        });
        converted++;
      } else if (item.encryptionVersion === 1) {
        const bytes = await readDocument(item);
        if (mode !== "convert") {
          const old = await readDocument(item, true).catch((err: NodeJS.ErrnoException) => {
            if (err.code === "ENOENT") return null;
            throw err;
          });
          if (old && !bytes.equals(old)) throw new Error("Original does not match encrypted copy");
          if (old && mode === "purge") {
            await prisma.auditLog.create({ data: {
              householdId: item.householdId, action: "document.purge.requested",
              targetType: "Document", targetId: item.id,
            } });
            await remove(item, true);
            removed++;
          }
        }
      } else {
        throw new Error("Unexpected encryption version. Complete vault:migrate before purging.");
      }
      verified++;
    }
  }
  return { verified, converted, removed };
}

migrate().catch((err) => {
  console.error("Vault migration stopped", err.message);
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());
