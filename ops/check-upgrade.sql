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
INSERT INTO "Holding" (id,"accountId","instrumentId",quantity,"costBasis","updatedAt")
  VALUES ('h1','aa','i',1,-1.25,now()),('h2','bb','i',2,NULL,now());
INSERT INTO "Transaction" (id,"accountId",type,"tradeDate",quantity,price,amount)
  VALUES ('t1','aa','BUY',now(),0.00000001,99999999999999999999.99999999,-9007199254740993.01),
         ('t2','aa','TRANSFER',now(),NULL,NULL,0);
INSERT INTO "Valuation" (id,"accountId",date,value) VALUES ('v','aa',now(),0);
\ir ../apps/api/prisma/migrations/20260615000000_security/migration.sql
\ir ../apps/api/prisma/migrations/20260615010000_audit_receipts/migration.sql
\ir ../apps/api/prisma/migrations/20261231000000_audit_rejections/migration.sql
\ir check-financial-values.sql
\ir ../apps/api/prisma/migrations/20261231010000_finite_financial_values/migration.sql
DO $$
DECLARE
  rel text;
  col text;
BEGIN
  ASSERT (SELECT count(DISTINCT "instrumentId") FROM "Holding") = 2;
  ASSERT (SELECT count(*) FROM "Price" WHERE close = 10.25) = 2;
  ASSERT EXISTS (SELECT FROM "Holding" WHERE id='h1' AND quantity=1 AND "costBasis"=-1.25);
  ASSERT EXISTS (SELECT FROM "Holding" WHERE id='h2' AND quantity=2 AND "costBasis" IS NULL);
  ASSERT EXISTS (SELECT FROM "Transaction" WHERE id='t1' AND quantity=0.00000001
    AND price=99999999999999999999.99999999 AND amount=-9007199254740993.01);
  ASSERT EXISTS (SELECT FROM "Transaction" WHERE id='t2' AND quantity IS NULL AND price IS NULL AND amount=0);
  ASSERT EXISTS (SELECT FROM "Valuation" WHERE id='v' AND value=0);
  ASSERT EXISTS (SELECT FROM "Instrument" WHERE id='orphan' AND "householdId" IS NULL);
  ASSERT EXISTS (SELECT FROM "InviteToken" WHERE "tokenHash" <> 'old' AND "expiresAt" <= now());
  ASSERT (SELECT email FROM "User" WHERE id='u') = 'test@example.org';
  BEGIN
    UPDATE "Holding" SET "instrumentId" = 'i' WHERE "householdId"='b';
    RAISE EXCEPTION 'Composite constraint was not applied';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  FOR rel, col IN VALUES
    ('Holding','quantity'), ('Holding','costBasis'), ('Price','close'), ('Valuation','value'),
    ('Transaction','quantity'), ('Transaction','price'), ('Transaction','amount')
  LOOP
    BEGIN
      EXECUTE format('UPDATE %I SET %I = $1', rel, col) USING 'NaN'::numeric;
      RAISE EXCEPTION 'NaN update accepted on %.%', rel, col;
    EXCEPTION WHEN check_violation THEN NULL;
    END;
  END LOOP;
  BEGIN
    INSERT INTO "Valuation" (id,"accountId",date,value) VALUES ('invalid','bb',now(),'NaN');
    RAISE EXCEPTION 'NaN valuation insert accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END $$;
DROP SCHEMA ofo_upgrade_fixture CASCADE;
