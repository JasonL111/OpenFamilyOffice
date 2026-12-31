-- A separate receipt records acknowledged deliveries. The API role has no
-- privilege on this table, and events themselves remain append-only.
CREATE TABLE "AuditReceipt" (
  "eventId" TEXT PRIMARY KEY REFERENCES "AuditLog"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
