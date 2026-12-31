import { pathToFileURL } from "node:url";
import { prisma } from "./db.js";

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
    orderBy: [{ rejection: { lastAttemptAt: "asc" } }, { id: "asc" }], take: 20,
  });
  const fresh = await prisma.auditLog.findMany({
    where: { receipt: null, rejection: null },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 100 - retries.length,
  });
  const events = [...fresh, ...retries];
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
    await response.body?.cancel();
    if ([400, 413, 415, 422].includes(response.status)) {
      // Store no response text or request payload. A rejection is not a receipt.
      await prisma.auditRejection.upsert({
        where: { eventId: event.id },
        create: { eventId: event.id, lastStatus: response.status },
        update: { lastStatus: response.status, attempts: { increment: 1 }, lastAttemptAt: new Date() },
      });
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
