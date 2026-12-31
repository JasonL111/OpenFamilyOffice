-- Exercise the upgrade on an isolated database with psql -X -f ops/check-upgrade.sql
\set ON_ERROR_STOP on
CREATE SCHEMA ofo_upgrade_fixture;
SET search_path = ofo_upgrade_fixture;
\ir ../apps/api/prisma/migrations/20260614125436_init/migration.sql
\ir ../apps/api/prisma/migrations/20260614143627_add_invite_token/migration.sql
INSERT INTO "Household" (id,name,"updatedAt") VALUES ('a','A',now()),('b','B',now());
INSERT INTO "User" (id,"householdId",email,"updatedAt") VALUES ('u','a',' TEST@example.org ',now());
INSERT INTO "InviteToken" (id,token,"householdId","createdById","expiresAt")
  VALUES ('invite','old','a','u', now() + interval '1 day');
INSERT INTO "Account" (id,"householdId",name,type,"updatedAt")
  VALUES ('aa','a','A','BANK',now()),('bb','b','B','BANK',now());
INSERT INTO "Instrument" (id,symbol,name,"assetClass","updatedAt")
  VALUES ('i','TEST','Test','FUND',now()), ('orphan',NULL,'Unused','PRIVATE',now());
INSERT INTO "Price" VALUES ('p','i',now(),10.25);
INSERT INTO "Holding" (id,"accountId","instrumentId",quantity,"updatedAt")
  VALUES ('h1','aa','i',1,now()),('h2','bb','i',2,now());
\ir ../apps/api/prisma/migrations/20260615000000_security/migration.sql
\ir ../apps/api/prisma/migrations/20260615010000_audit_receipts/migration.sql
\ir ../apps/api/prisma/migrations/20261231000000_audit_rejections/migration.sql
DO $$
BEGIN
  ASSERT (SELECT count(DISTINCT "instrumentId") FROM "Holding") = 2;
  ASSERT (SELECT count(*) FROM "Price" WHERE close = 10.25) = 2;
  ASSERT EXISTS (SELECT FROM "Instrument" WHERE id='orphan' AND "householdId" IS NULL);
  ASSERT EXISTS (SELECT FROM "InviteToken" WHERE "tokenHash" <> 'old' AND "expiresAt" <= now());
  ASSERT (SELECT email FROM "User" WHERE id='u') = 'test@example.org';
  BEGIN
    UPDATE "Holding" SET "instrumentId" = 'i' WHERE "householdId"='b';
    RAISE EXCEPTION 'Composite constraint was not applied';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
END $$;
DROP SCHEMA ofo_upgrade_fixture CASCADE;
