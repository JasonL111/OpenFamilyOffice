import { pathToFileURL } from "node:url";
import { prisma } from "./db.js";

// Separate scheduled job, never started by the API. One event per request.
// A retry after a crash may repeat an event; the receiver must deduplicate by id.
export async function deliverBatch(endpoint: URL, token: string, send = fetch) {
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || !token.trim()) {
    throw Error("Invalid audit destination");
  }
  const events = await prisma.auditLog.findMany({
    where: { receipt: null }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 100,
  });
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
    if (!response.ok) throw Error("Audit sink did not acknowledge delivery");
    await prisma.auditReceipt.createMany({ data: [{ eventId: event.id }], skipDuplicates: true });
  }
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
