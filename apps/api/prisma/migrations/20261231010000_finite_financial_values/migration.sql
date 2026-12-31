-- PostgreSQL accepts NaN even in fixed-precision numeric columns. Validate
-- existing rows and all future writes together, preserving nullable fields.
BEGIN;

ALTER TABLE "Holding"
  ADD CONSTRAINT "Holding_quantity_finite" CHECK ("quantity" NOT IN ('NaN', 'Infinity', '-Infinity')),
  ADD CONSTRAINT "Holding_costBasis_finite" CHECK ("costBasis" NOT IN ('NaN', 'Infinity', '-Infinity'));

ALTER TABLE "Transaction"
  ADD CONSTRAINT "Transaction_quantity_finite" CHECK ("quantity" NOT IN ('NaN', 'Infinity', '-Infinity')),
  ADD CONSTRAINT "Transaction_price_finite" CHECK ("price" NOT IN ('NaN', 'Infinity', '-Infinity')),
  ADD CONSTRAINT "Transaction_amount_finite" CHECK ("amount" NOT IN ('NaN', 'Infinity', '-Infinity'));

ALTER TABLE "Price"
  ADD CONSTRAINT "Price_close_finite" CHECK ("close" NOT IN ('NaN', 'Infinity', '-Infinity'));

ALTER TABLE "Valuation"
  ADD CONSTRAINT "Valuation_value_finite" CHECK ("value" NOT IN ('NaN', 'Infinity', '-Infinity'));

COMMIT;
