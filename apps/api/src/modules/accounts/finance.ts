import { Prisma } from "@prisma/client";
import type { NextFunction, Request, Response } from "express";
import { z } from "zod";

// A quantity times a price may need 56 significant digits before summing.
// Leave headroom for aggregation without changing Prisma's global precision.
export const Decimal = Prisma.Decimal.clone({ precision: 80, rounding: Prisma.Decimal.ROUND_HALF_EVEN });

// Bound scale and magnitude *before* PostgreSQL can round a decimal column.
// Strings carry all significant digits. Integers are exact up to MAX_SAFE_INTEGER.
const decimalInput = (pattern: RegExp) => z.union([
  z.string(),
  z.number().int().safe().transform(String),
]).pipe(z.string().regex(pattern));
export const amount = decimalInput(/^-?\d{1,26}(?:\.\d{1,2})?$/);
export const unitPrice = decimalInput(/^-?\d{1,20}(?:\.\d{1,8})?$/);
export const quantity = decimalInput(/^\d{1,20}(?:\.\d{1,8})?$/)
  .refine((value) => /[1-9]/.test(value), "Quantity must be positive");
export const currencyCode = z.string().regex(/^[A-Z]{3}$/);

export class FinanceError extends Error {
  constructor(readonly status: 404 | 409, message: string) {
    super(message);
  }
}

export function financeErrors(err: unknown, _req: Request, res: Response, next: NextFunction) {
  if (err instanceof FinanceError) return res.status(err.status).json({ error: err.message });
  next(err);
}

export function checkCurrency(base: string, ...currencies: (string | undefined)[]) {
  if (!currencyCode.safeParse(base).success || currencies.some(c => c !== undefined && c !== base)) {
    throw new FinanceError(409, "All amounts must be in the household base currency. Review currencies before reporting.");
  }
}

interface SummaryAccount {
  type: string;
  currency: string;
  valuations: { date: Date; value: Prisma.Decimal; currency: string }[];
}

export function netWorth(currency: string, accounts: SummaryAccount[]) {
  let assets = new Decimal(0);
  let liabilities = new Decimal(0);
  let partial = false;
  for (const account of accounts) {
    // Either the latest valuation alone or a history in chronological order.
    const latest = account.valuations.at(-1);
    checkCurrency(currency, account.currency, latest?.currency);
    if (!latest) {
      partial = true;
      continue;
    }
    const value = new Decimal(latest.value);
    if (account.type === "LOAN") liabilities = liabilities.plus(value.abs());
    else assets = assets.plus(value);
  }
  return {
    assets: assets.toFixed(2),
    liabilities: liabilities.toFixed(2),
    netWorth: assets.minus(liabilities).toFixed(2),
    currency,
    partial,
  };
}

// Apply changes, carrying prior balances forward between observations. Input
// valuations are ascending per account, so each UTC day ends on its last value.
export function netWorthHistory(currency: string, accounts: SummaryAccount[]) {
  const changes = new Map<string, Prisma.Decimal>();
  // A day is complete once every account has had at least one valuation.
  let firstCompleteDay = "";
  let missingValuation = false;
  for (const account of accounts) {
    checkCurrency(currency, account.currency);
    const firstDay = account.valuations[0]?.date.toISOString().slice(0, 10);
    if (!firstDay) missingValuation = true;
    else if (firstDay > firstCompleteDay) firstCompleteDay = firstDay;
    let previous = new Decimal(0);
    for (const snapshot of account.valuations) {
      checkCurrency(currency, snapshot.currency);
      const day = snapshot.date.toISOString().slice(0, 10);
      const value = new Decimal(snapshot.value);
      const current = account.type === "LOAN" ? value.abs().negated() : value;
      const delta = current.minus(previous);
      changes.set(day, delta.plus(changes.get(day) ?? 0));
      previous = current;
    }
  }
  let total = new Decimal(0);
  return [...changes.keys()].sort().map(date => {
    total = total.plus(changes.get(date)!);
    const partial = missingValuation || date < firstCompleteDay;
    return { date, netWorth: total.toFixed(2), currency, partial };
  });
}
