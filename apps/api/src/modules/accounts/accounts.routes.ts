import { Router } from "express";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../db.js";
import { authenticate } from "../../middleware/authenticate.js";
import { authorize } from "../../middleware/authorize.js";
import { audit } from "../../middleware/audit.js";
import {
  amount, checkCurrency, currencyCode, FinanceError, financeErrors, netWorth, netWorthHistory,
} from "./finance.js";

export const accountsRouter = Router();
accountsRouter.use(authenticate);
const managers = authorize("OWNER", "ADMIN");

const accountInput = z.object({
  name: z.string().trim().min(1).max(200),
  type: z.enum([
    "CASH", "BANK", "BROKERAGE", "RETIREMENT", "CRYPTO",
    "REAL_ESTATE", "PRIVATE_EQUITY", "LOAN", "OTHER",
  ]),
  currency: currencyCode.optional(),
  institution: z.string().max(200).optional(),
  ownerMemberId: z.string().min(1).optional(),
  ownerEntityId: z.string().min(1).optional(),
}).strict().refine(data => !(data.ownerMemberId && data.ownerEntityId), "Conflicting account owners");

accountsRouter.get("/", managers, async (req, res, next) => {
  try {
    const accounts = await prisma.account.findMany({
      where: { householdId: req.session!.householdId },
      include: { valuations: { orderBy: { date: "desc" }, take: 1 } },
      orderBy: { createdAt: "asc" },
    });
    res.json(accounts.map(account => ({
      ...account,
      valuations: account.valuations.map(v => ({ ...v, value: v.value.toFixed(2) })),
    })));
  } catch (e) {
    next(e);
  }
});

accountsRouter.post("/", managers, async (req, res, next) => {
  try {
    const data = accountInput.parse(req.body);
    const { householdId } = req.session!;
    const account = await prisma.$transaction(async tx => {
      const { baseCurrency } = await tx.household.findUniqueOrThrow({
        where: { id: householdId }, select: { baseCurrency: true },
      });
      checkCurrency(baseCurrency, data.currency);
      if (data.ownerMemberId && !await tx.member.findFirst({
        where: { id: data.ownerMemberId, householdId }, select: { id: true },
      })) throw new FinanceError(404, "Owner not found");
      if (data.ownerEntityId && !await tx.entity.findFirst({
        where: { id: data.ownerEntityId, householdId }, select: { id: true },
      })) throw new FinanceError(404, "Owner not found");

      const created = await tx.account.create({
        data: { ...data, householdId, currency: baseCurrency },
      });
      await audit(req, "account.create", { type: "Account", id: created.id }, undefined, tx);
      return created;
    });
    res.status(201).json(account);
  } catch (e) {
    next(e);
  }
});

function loadSummary(householdId: string, history: boolean, db: Prisma.TransactionClient = prisma) {
  return db.household.findUniqueOrThrow({
    where: { id: householdId },
    select: {
      baseCurrency: true,
      accounts: {
        select: {
          type: true, currency: true,
          valuations: {
            orderBy: { date: history ? "asc" : "desc" },
            take: history ? undefined : 1,
            select: { date: true, currency: true, value: true },
          },
        },
      },
    },
  });
}

accountsRouter.get("/net-worth", async (req, res, next) => {
  try {
    const { baseCurrency, accounts } = await loadSummary(req.session!.householdId, false);
    res.json(netWorth(baseCurrency, accounts));
  } catch (e) {
    next(e);
  }
});

accountsRouter.get("/net-worth/history", async (req, res, next) => {
  try {
    const { baseCurrency, accounts } = await loadSummary(req.session!.householdId, true);
    res.json(netWorthHistory(baseCurrency, accounts));
  } catch (e) {
    next(e);
  }
});

accountsRouter.get("/net-worth/snapshot", async (req, res, next) => {
  try {
    // Prisma can read the household, accounts and valuations in separate
    // statements. Keep them on one snapshot, then compute outside the transaction.
    const { baseCurrency, accounts } = await prisma.$transaction(
      tx => loadSummary(req.session!.householdId, true, tx),
      { isolationLevel: "RepeatableRead" },
    );
    res.json({
      summary: netWorth(baseCurrency, accounts),
      history: netWorthHistory(baseCurrency, accounts),
    });
  } catch (e) {
    next(e);
  }
});

const historyPageSize = 25;
const historyQuery = z.object({
  before: z.string().datetime({ precision: 3 }).transform(value => new Date(value)).optional(),
}).strict();

accountsRouter.get("/:id/valuations", managers, async (req, res, next) => {
  try {
    const { before } = historyQuery.parse(req.query);
    const rows = await prisma.$transaction(async tx => {
      const account = await tx.account.findFirst({
        where: { id: req.params.id, householdId: req.session!.householdId },
        select: { id: true },
      });
      if (!account) throw new FinanceError(404, "Account not found");
      // Account and timestamp form a unique key. An exclusive boundary keeps
      // an insertion at the top from repeating the previous page's last row.
      return tx.valuation.findMany({
        where: { accountId: account.id, date: before ? { lt: before } : undefined },
        select: { date: true, value: true, currency: true },
        orderBy: { date: "desc" }, take: historyPageSize + 1,
      });
    }, { isolationLevel: "RepeatableRead" });
    res.json({
      valuations: rows.slice(0, historyPageSize).map(v => ({ ...v, value: v.value.toFixed(2) })),
      nextBefore: rows.length > historyPageSize ? rows[historyPageSize - 1].date : null,
    });
  } catch (e) {
    next(e);
  }
});

const valuationInput = z.object({
  // The timestamp is part of the upsert key. Both JS Date and TIMESTAMP(3)
  // store milliseconds, so only trailing zeros may follow the third digit.
  date: z.union([z.string().date(), z.string().datetime()])
    .refine(s => !/\.\d{3}0*[1-9]/.test(s), "Valuation time must be exact to the millisecond")
    .transform(s => new Date(s)),
  value: amount,
  currency: currencyCode.optional(),
}).strict();

accountsRouter.post("/:id/valuations", managers, async (req, res, next) => {
  try {
    const body = valuationInput.parse(req.body);
    const valuation = await prisma.$transaction(async tx => {
      const account = await tx.account.findFirst({
        where: { id: req.params.id, householdId: req.session!.householdId },
        select: { id: true, currency: true, household: { select: { baseCurrency: true } } },
      });
      if (!account) throw new FinanceError(404, "Account not found");
      checkCurrency(account.household.baseCurrency, account.currency, body.currency);
      const key = { accountId: account.id, date: body.date };
      const data = { value: body.value, currency: account.currency };
      const saved = await tx.valuation.upsert({
        where: { accountId_date: key }, create: { ...key, ...data }, update: data,
      });
      await audit(req, "valuation.upsert", { type: "Account", id: account.id },
        { valuationId: saved.id }, tx);
      return saved;
    });
    res.status(201).json({ ...valuation, value: valuation.value.toFixed(2) });
  } catch (e) {
    next(e);
  }
});

accountsRouter.use(financeErrors);
