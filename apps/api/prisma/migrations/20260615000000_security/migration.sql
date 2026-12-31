BEGIN;

-- Normalize addresses before enabling case-insensitive sign-in. The existing
-- unique index intentionally stops this migration if manual reconciliation is needed.
UPDATE "User" SET "email" = lower(btrim("email"));
ALTER TABLE "Account" ADD CONSTRAINT "Account_one_owner"
  CHECK (num_nonnulls("ownerMemberId", "ownerEntityId") <= 1);

-- DropForeignKey
ALTER TABLE "User" DROP CONSTRAINT "User_memberId_fkey";

-- DropForeignKey
ALTER TABLE "InviteToken" DROP CONSTRAINT "InviteToken_createdById_fkey";

-- DropForeignKey
ALTER TABLE "Account" DROP CONSTRAINT "Account_ownerMemberId_fkey";

-- DropForeignKey
ALTER TABLE "Account" DROP CONSTRAINT "Account_ownerEntityId_fkey";

-- DropForeignKey
ALTER TABLE "Holding" DROP CONSTRAINT "Holding_accountId_fkey";

-- DropForeignKey
ALTER TABLE "Holding" DROP CONSTRAINT "Holding_instrumentId_fkey";

-- DropIndex
DROP INDEX "InviteToken_token_key";

-- DropIndex
DROP INDEX "InviteToken_token_idx";

-- DropIndex
DROP INDEX "Instrument_symbol_assetClass_key";

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "mfaLastStep" INTEGER,
ADD COLUMN     "mfaSecret" TEXT;

-- AlterTable
-- Invalidate all historical links without retaining bearer secrets.
ALTER TABLE "InviteToken" RENAME COLUMN "token" TO "tokenHash";
UPDATE "InviteToken"
SET "tokenHash" = 'revoked:' || "id",
    "expiresAt" = least("expiresAt", CURRENT_TIMESTAMP),
    "email" = coalesce(lower(btrim("email")), 'revoked@invalid.invalid');
ALTER TABLE "InviteToken"
ALTER COLUMN "email" SET NOT NULL;

-- AlterTable
ALTER TABLE "Instrument" ADD COLUMN     "householdId" TEXT;

-- AlterTable
ALTER TABLE "Holding" ADD COLUMN "householdId" TEXT;
UPDATE "Holding" h SET "householdId" = a."householdId"
FROM "Account" a WHERE a."id" = h."accountId";
ALTER TABLE "Holding" ALTER COLUMN "householdId" SET NOT NULL;

-- Preserve the original ID for the first household, copy instrument and prices
-- for any others. Unused instruments are retained, but not visible to any family.
CREATE TEMP TABLE instrument_map ON COMMIT DROP AS
SELECT old_id, household,
       CASE WHEN row_number() OVER (PARTITION BY old_id ORDER BY household) = 1
         THEN old_id ELSE gen_random_uuid()::text END AS new_id
FROM (SELECT DISTINCT "instrumentId" AS old_id, "householdId" AS household FROM "Holding") pairs;
UPDATE "Instrument" i SET "householdId" = m.household
FROM instrument_map m WHERE i.id = m.old_id AND m.old_id = m.new_id;
INSERT INTO "Instrument" (id, symbol, name, "assetClass", currency, "createdAt", "updatedAt", "householdId")
SELECT m.new_id, i.symbol, i.name, i."assetClass", i.currency, i."createdAt", i."updatedAt", m.household
FROM instrument_map m JOIN "Instrument" i ON i.id = m.old_id WHERE m.old_id <> m.new_id;
INSERT INTO "Price" (id, "instrumentId", date, close)
SELECT gen_random_uuid()::text, m.new_id, p.date, p.close
FROM instrument_map m JOIN "Price" p ON p."instrumentId" = m.old_id WHERE m.old_id <> m.new_id;
UPDATE "Holding" h SET "instrumentId" = m.new_id
FROM instrument_map m WHERE h."instrumentId" = m.old_id AND h."householdId" = m.household AND m.old_id <> m.new_id;

-- AlterTable
ALTER TABLE "Document" ADD COLUMN     "encryptionVersion" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "readerIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "Session" (
    "tokenHash" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" "Role" NOT NULL,
    "householdId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Session_pkey" PRIMARY KEY ("tokenHash")
);

-- CreateIndex
CREATE INDEX "Session_userId_idx" ON "Session"("userId");

-- CreateIndex
CREATE INDEX "Session_expiresAt_idx" ON "Session"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "User_memberId_householdId_key" ON "User"("memberId", "householdId");

-- CreateIndex
CREATE UNIQUE INDEX "User_id_householdId_key" ON "User"("id", "householdId");

-- CreateIndex
CREATE UNIQUE INDEX "InviteToken_tokenHash_key" ON "InviteToken"("tokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "Member_id_householdId_key" ON "Member"("id", "householdId");

-- CreateIndex
CREATE UNIQUE INDEX "Entity_id_householdId_key" ON "Entity"("id", "householdId");

-- CreateIndex
CREATE UNIQUE INDEX "Account_id_householdId_key" ON "Account"("id", "householdId");

-- CreateIndex
CREATE UNIQUE INDEX "Instrument_id_householdId_key" ON "Instrument"("id", "householdId");

-- CreateIndex
CREATE UNIQUE INDEX "Instrument_householdId_symbol_assetClass_key" ON "Instrument"("householdId", "symbol", "assetClass");

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_memberId_householdId_fkey" FOREIGN KEY ("memberId", "householdId") REFERENCES "Member"("id", "householdId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InviteToken" ADD CONSTRAINT "InviteToken_createdById_householdId_fkey" FOREIGN KEY ("createdById", "householdId") REFERENCES "User"("id", "householdId") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Account" ADD CONSTRAINT "Account_ownerMemberId_householdId_fkey" FOREIGN KEY ("ownerMemberId", "householdId") REFERENCES "Member"("id", "householdId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Account" ADD CONSTRAINT "Account_ownerEntityId_householdId_fkey" FOREIGN KEY ("ownerEntityId", "householdId") REFERENCES "Entity"("id", "householdId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Instrument" ADD CONSTRAINT "Instrument_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "Household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Holding" ADD CONSTRAINT "Holding_accountId_householdId_fkey" FOREIGN KEY ("accountId", "householdId") REFERENCES "Account"("id", "householdId") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Holding" ADD CONSTRAINT "Holding_instrumentId_householdId_fkey" FOREIGN KEY ("instrumentId", "householdId") REFERENCES "Instrument"("id", "householdId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Document" ADD CONSTRAINT "Document_relatedMemberId_householdId_fkey" FOREIGN KEY ("relatedMemberId", "householdId") REFERENCES "Member"("id", "householdId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Document" ADD CONSTRAINT "Document_relatedEntityId_householdId_fkey" FOREIGN KEY ("relatedEntityId", "householdId") REFERENCES "Entity"("id", "householdId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Document" ADD CONSTRAINT "Document_relatedAccountId_householdId_fkey" FOREIGN KEY ("relatedAccountId", "householdId") REFERENCES "Account"("id", "householdId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Document" ADD CONSTRAINT "Document_uploadedById_householdId_fkey" FOREIGN KEY ("uploadedById", "householdId") REFERENCES "User"("id", "householdId") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- Re-enabling a user or restoring a role must never reactivate old sessions.
CREATE FUNCTION revoke_changed_sessions() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM "Session" WHERE "userId" = OLD.id;
  RETURN NEW;
END;
$$;
CREATE TRIGGER user_security_change AFTER UPDATE ON "User"
FOR EACH ROW WHEN (
  (OLD."status", OLD."role", OLD."passwordHash", OLD."householdId", OLD."mfaSecret", OLD."email")
  IS DISTINCT FROM
  (NEW."status", NEW."role", NEW."passwordHash", NEW."householdId", NEW."mfaSecret", NEW."email")
) EXECUTE FUNCTION revoke_changed_sessions();

COMMIT;
