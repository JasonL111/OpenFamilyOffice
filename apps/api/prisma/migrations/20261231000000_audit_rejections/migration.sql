-- Keep record-level delivery failures separate from immutable events and
-- completed receipts. The latest rejection remains available for operators.
CREATE TABLE "AuditRejection" (
    "eventId" TEXT PRIMARY KEY REFERENCES "AuditLog"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "lastStatus" INTEGER NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "lastAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "AuditRejection_lastAttemptAt_idx" ON "AuditRejection"("lastAttemptAt");
