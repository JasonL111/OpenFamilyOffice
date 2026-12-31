-- Run with psql -X -f against a restored database before upgrading.
-- Count affected rows once per table. Never print financial details.
\set ON_ERROR_STOP on
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
-- Fail if row policies would hide any part of the dataset.
SET LOCAL row_security = off;
DO $$
DECLARE
  special CONSTANT numeric[] := ARRAY['NaN', 'Infinity', '-Infinity']::numeric[];
  holdings bigint;
  transactions bigint;
  prices bigint;
  valuations bigint;
BEGIN
  SELECT count(*) INTO holdings FROM "Holding"
    WHERE "quantity" = ANY(special) OR "costBasis" = ANY(special);
  SELECT count(*) INTO transactions FROM "Transaction"
    WHERE "quantity" = ANY(special) OR "price" = ANY(special) OR "amount" = ANY(special);
  SELECT count(*) INTO prices FROM "Price" WHERE "close" = ANY(special);
  SELECT count(*) INTO valuations FROM "Valuation" WHERE "value" = ANY(special);

  IF holdings + transactions + prices + valuations > 0 THEN
    RAISE EXCEPTION 'Non-finite financial rows (Holding %, Transaction %, Price %, Valuation %). Reconcile before upgrading.',
      holdings, transactions, prices, valuations;
  END IF;
END $$;
COMMIT;
