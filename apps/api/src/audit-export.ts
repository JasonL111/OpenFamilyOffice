import { pathToFileURL } from "node:url";
import { prisma } from "./db.js";

const batchSize = 100;
const retryLimit = 20;

// Separate scheduled job, never started by the API. One event per request.
// A retry after a crash may repeat an event; the receiver must deduplicate by id.
export async function deliverBatch(endpoint: URL, token: string, send = fetch) {
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || !token.trim()) {
    throw Error("Invalid audit destination");
  }
  // Reserve room for new events even if the entire previous batch was
  // rejected. Rotate rejected records so the same bad rows cannot monopolize retries.
  const retries = await prisma.auditLog.findMany({
    where: { receipt: null, rejection: { isNot: null } },
    orderBy: [
      { rejection: { lastAttemptAt: "asc" } },
      { rejection: { attempts: "asc" } },
      { id: "asc" },
    ],
    take: retryLimit,
  });
  const fresh = await prisma.auditLog.findMany({
    where: { receipt: null, rejection: null },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: batchSize - retries.length,
  });
  // Start with a fresh event, then interleave retries so they can make
  // progress even when the receiver rate-limits partway through a batch.
  const events = [...fresh];
  for (const [index, retry] of retries.entries()) {
    events.splice(1 + index * (batchSize / retryLimit), 0, retry);
  }
  let rejected = 0;
  for (const event of events) {
    const response = await send(endpoint, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000),
      headers: {
        Authorization: "Bearer " + token,
        "Idempotency-Key": event.id,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(event),
    });
    // The status carries the acknowledgement. Discarding an unused body
    // must not delay or override the result of a completed request.
    void response.body?.cancel().catch(() => {});
    if ([400, 413, 415, 422].includes(response.status)) {
      // Use the database clock for both initial and subsequent rejections.
      // A worker clock behind the database must not move a retry backwards.
      await prisma.$executeRaw`
        INSERT INTO "AuditRejection" ("eventId", "lastStatus", "lastAttemptAt")
        VALUES (${event.id}, ${response.status}, CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
        ON CONFLICT ("eventId") DO UPDATE SET
          "lastStatus" = EXCLUDED."lastStatus",
          "lastAttemptAt" = EXCLUDED."lastAttemptAt",
          "attempts" = "AuditRejection"."attempts" + 1
      `;
      rejected++;
      continue;
    }
    if (!response.ok) throw Error("Audit sink did not acknowledge delivery");
    await prisma.auditReceipt.createMany({ data: [{ eventId: event.id }], skipDuplicates: true });
  }
  if (rejected) throw Error("Audit sink rejected individual records");
  return events.length;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const endpoint = new URL(process.env.AUDIT_URL ?? "");
    const count = await deliverBatch(endpoint, process.env.AUDIT_TOKEN ?? "");
    console.log(JSON.stringify({ delivered: count }));
  } catch {
    console.error("Audit export failed. Pending events will be retried on the next run.");
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}
