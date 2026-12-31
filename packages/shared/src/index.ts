// Types shared between the API and web app. Keep this dependency-free so both
// the Express backend and the Vite frontend can import it.

export type Role = "OWNER" | "ADMIN" | "ADVISOR" | "MEMBER" | "VIEWER";

export type AccountType =
  | "CASH" | "BANK" | "BROKERAGE" | "RETIREMENT" | "CRYPTO"
  | "REAL_ESTATE" | "PRIVATE_EQUITY" | "LOAN" | "OTHER";

export type AssetClass =
  | "EQUITY" | "FIXED_INCOME" | "FUND" | "CASH"
  | "CRYPTO" | "REAL_ESTATE" | "PRIVATE" | "COMMODITY" | "OTHER";

export type DocCategory =
  | "LEGAL" | "TAX" | "INSURANCE" | "ESTATE"
  | "STATEMENT" | "CONTRACT" | "IDENTITY" | "OTHER";

export interface SessionUser {
  id: string;
  email: string;
  role: Role;
  householdId: string;
}

// Fixed, two-place decimal strings on the wire. Never coerce these to a
// JavaScript number for arithmetic, form submissions or display.
export interface NetWorth {
  assets: string;
  liabilities: string;
  netWorth: string;
  currency: string;
  partial: boolean;
}

export interface NetWorthHistoryPoint {
  date: string;
  netWorth: string;
  currency: string;
  partial: boolean;
}

export interface NetWorthSnapshot {
  summary: NetWorth;
  history: NetWorthHistoryPoint[];
}

export function formatAmount(value: string, currency: string) {
  const [units, fraction] = value.split(".");
  const grouped = units.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${currency} ${grouped}.${fraction}`;
}
