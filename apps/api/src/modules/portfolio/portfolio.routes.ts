import { Router } from "express";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../db.js";
import { authenticate } from "../../middleware/authenticate.js";
import { authorize } from "../../middleware/authorize.js";
import { audit } from "../../middleware/audit.js";
import { amount, checkCurrency, currencyCode, Decimal, FinanceError, financeErrors, quantity, unitPrice } from "../accounts/finance.js";

export const portfolioRouter = Router();
portfolioRouter.use(authenticate);
const managers = authorize("OWNER", "ADMIN");

const holdingDetails = {
  instrument: true,
  account: { select: { id: true, name: true, currency: true } },
} as const;

portfolioRouter.get("/holdings", managers, async (req, res, next) => {
  try {
    const { householdId } = req.session!;
    const holdings = await prisma.holding.findMany({
      where: { householdId, account: { householdId }, instrument: { householdId } },
      include: holdingDetails,
    });
    res.json(holdings.map(h => ({ ...h, quantity: h.quantity.toFixed(), costBasis: h.costBasis?.toFixed(2) ?? null })));
  } catch (e) {
    next(e);
  }
});

const holdingInput = z.object({
  accountId: z.string().min(1),
  instrumentName: z.string().trim().min(1).max(200),
  symbol: z.string().trim().min(1).max(100).optional(),
  assetClass: z.enum([
    "EQUITY", "FIXED_INCOME", "FUND", "CASH",
    "CRYPTO", "REAL_ESTATE", "PRIVATE", "COMMODITY", "OTHER",
  ]),
  quantity,
  costBasis: amount.optional(),
  currency: currencyCode.optional(),
}).strict();

portfolioRouter.post("/holdings", managers, async (req, res, next) => {
  try {
    const body = holdingInput.parse(req.body);
    const { householdId } = req.session!;
    const holding = await prisma.$transaction(async tx => {
      const account = await tx.account.findFirst({
        where: { id: body.accountId, householdId },
        select: { currency: true, household: { select: { baseCurrency: true } } },
      });
      if (!account) throw new FinanceError(404, "Account not found");
      checkCurrency(account.household.baseCurrency, account.currency, body.currency);

      // A missing ticker is not a shared identifier for private investments.
      const { symbol, assetClass } = body;
      const quote = { householdId, symbol, assetClass, name: body.instrumentName, currency: account.currency };
      if (symbol) {
        // Concurrent first entries share the winning insert. Read it in the
        // next statement without overwriting an existing name or currency.
        await tx.instrument.createMany({ data: [quote], skipDuplicates: true });
      }
      const instrument = symbol
        ? await tx.instrument.findUniqueOrThrow({
            where: { householdId_symbol_assetClass: { householdId, symbol, assetClass } },
          })
        : await tx.instrument.create({ data: quote });
      checkCurrency(account.household.baseCurrency, instrument.currency);

      const created = await tx.holding.create({
        data: {
          householdId,
          accountId: body.accountId,
          instrumentId: instrument.id,
          quantity: body.quantity,
          costBasis: body.costBasis,
        },
        include: holdingDetails,
      });
      await audit(req, "holding.create", { type: "Holding", id: created.id }, undefined, tx);
      return created;
    });
    res.status(201).json({
      ...holding,
      quantity: holding.quantity.toFixed(),
      costBasis: holding.costBasis?.toFixed(2) ?? null,
    });
  } catch (e) {
    next(e);
  }
});

const latest = { orderBy: { date: "desc" }, take: 1, select: { id: true, date: true, close: true } } as const;
const priceInput = z.object({
  close: unitPrice,
  currency: currencyCode,
  expectedLatestId: z.string().min(1).nullable(),
}).strict();

function quote({ id, date, close }: { id: string; date: Date; close: Prisma.Decimal }) {
  return { id, date, close: close.toFixed(8) };
}

portfolioRouter.post("/instruments/:id/prices", managers, async (req, res, next) => {
  try {
    const body = priceInput.parse(req.body);
    const instrumentId = req.params.id;
    const { householdId } = req.session!;
    const price = await prisma.$transaction(async tx => {
      // All positions in this instrument share the same price history. Read
      // the latest revision only after the preceding writer has committed.
      await tx.$queryRaw`SELECT id FROM "Instrument" WHERE id = ${instrumentId} AND "householdId" = ${householdId} FOR NO KEY UPDATE`;
      const instrument = await tx.instrument.findFirst({
        where: { id: instrumentId, householdId },
        select: {
          currency: true, household: { select: { baseCurrency: true } },
          holdings: {
            where: { householdId, account: { householdId } },
            select: { account: { select: { currency: true } } },
          },
          prices: latest,
        },
      });
      if (!instrument?.household || !instrument.holdings.length) throw new FinanceError(404, "Instrument not found");
      const { baseCurrency } = instrument.household;
      checkCurrency(baseCurrency, body.currency, instrument.currency);
      for (const { account } of instrument.holdings) checkCurrency(baseCurrency, account.currency);

      const [previous] = instrument.prices;
      if ((previous?.id ?? null) !== body.expectedLatestId) {
        throw new FinanceError(409, "Price changed. Refresh the portfolio before recording a new price.");
      }
      const date = new Date();
      if (previous && previous.date >= date) throw new FinanceError(409, "Review the latest price timestamp before adding a price.");
      const created = await tx.price.create({ data: { instrumentId, date, close: body.close } });
      await audit(req, "price.create", { type: "Price", id: created.id }, undefined, tx);
      return created;
    });
    res.status(201).json(quote(price));
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002" && e.meta?.modelName === "Price") {
      return next(new FinanceError(409, "Price changed. Refresh the portfolio before recording a new price."));
    }
    next(e);
  }
});

async function positions(householdId: string) {
  return prisma.$transaction(async tx => {
    const { baseCurrency } = await tx.household.findUniqueOrThrow({
      where: { id: householdId }, select: { baseCurrency: true },
    });
    const holdings = await tx.holding.findMany({
      where: { householdId, account: { householdId }, instrument: { householdId } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: {
        id: true, quantity: true,
        account: { select: { id: true, name: true, currency: true } },
        instrument: {
          select: { id: true, name: true, symbol: true, currency: true, assetClass: true, prices: latest },
        },
      },
    });
    return { baseCurrency, holdings };
  }, { isolationLevel: "RepeatableRead" });
}

// Round once, after summing all priced positions in each class.
function allocation({ baseCurrency, holdings }: Awaited<ReturnType<typeof positions>>) {
  const totals = new Map<string, InstanceType<typeof Decimal>>();
  for (const { instrument, account, quantity } of holdings) {
    checkCurrency(baseCurrency, account.currency, instrument.currency);
    const [price] = instrument.prices;
    if (!price) throw new FinanceError(409, "Allocation unavailable until all holdings have prices.");
    const value = new Decimal(quantity).times(price.close);
    totals.set(instrument.assetClass, value.plus(totals.get(instrument.assetClass) ?? 0));
  }
  return {
    currency: baseCurrency,
    byClass: Object.fromEntries([...totals].map(([key, value]) => [key, value.toFixed(2)])),
  };
}

portfolioRouter.get("/allocation", async (req, res, next) => {
  try {
    res.json(allocation(await positions(req.session!.householdId)));
  } catch (e) { next(e); }
});

portfolioRouter.get("/snapshot", managers, async (req, res, next) => {
  try {
    const snapshot = await positions(req.session!.householdId);
    // Managers still need the rows to supply a missing price.
    let totals = null;
    let allocationError = null;
    try {
      totals = allocation(snapshot);
    } catch (e) {
      if (!(e instanceof FinanceError) || e.status !== 409) throw e;
      allocationError = e.message;
    }
    res.json({
      holdings: snapshot.holdings.map(({ instrument: { prices, ...instrument }, id, account, quantity }) => ({
        id, account, instrument, quantity: quantity.toFixed(), latestPrice: prices.length ? quote(prices[0]) : null,
      })),
      allocation: totals, allocationError,
    });
  } catch (e) {
    next(e);
  }
});

portfolioRouter.use(financeErrors);
