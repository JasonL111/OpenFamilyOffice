import { Router } from "express";
import type { Request, Response } from "express";
import type { User } from "@prisma/client";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { prisma } from "../../db.js";
import { config } from "../../config.js";
import { emailAddress, hashPassword, verifyPassword } from "../../auth/password.js";
import { openSecret, verifyStep } from "../../auth/mfa.js";
import { cookieOptions, issueSession, privileged, randomToken, readSessionHash, tokenHash } from "../../auth/session.js";
import { authenticate } from "../../middleware/authenticate.js";
import { authorize } from "../../middleware/authorize.js";
import { audit, auditFailure } from "../../middleware/audit.js";
import { inviteRouter } from "./invite.routes.js";

export const authRouter = Router();

const limits = {
  windowMs: 15 * 60_000,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Too many attempts. Try again later." },
} as const;

authRouter.use(["/register", "/login", "/invite"], rateLimit({ ...limits, limit: 40 }));

const accountLimit = rateLimit({
  ...limits, limit: 10, skipSuccessfulRequests: true,
  keyGenerator: req => tokenHash(emailAddress.safeParse(req.body?.email).data ?? "invalid"),
});
const credentials = z.object({
  email: emailAddress,
  password: z.string().min(1).max(256),
  otp: z.string().max(6).optional(),
});
const publicUser = { id: true, email: true, role: true, householdId: true } as const;
const dummyHash = hashPassword(randomToken());

authRouter.use(inviteRouter);

authRouter.post("/login", accountLimit, async (req, res, next) => {
  try {
    const { email, password, otp } = credentials.parse(req.body);
    const user = await prisma.user.findUnique({ where: { email } });
    const correct = await verifyPassword(password, user?.passwordHash ?? await dummyHash);
    const deny = async () => {
      await auditFailure(req, "auth.login.failed", user ?? undefined);
      return res.status(401).json({ error: "Invalid credentials or authenticator code" });
    };
    if (!correct || !user?.passwordHash || user.status !== "ACTIVE") return await deny();

    let step: number | null = null;
    if (privileged(user.role)) {
      if (!user.mfaSecret) return await deny();
      step = verifyStep(openSecret(user.mfaSecret, user.id), otp);
      if (step === null) return await deny();
    }

    const { id, role, householdId, passwordHash, mfaSecret } = user;
    const session = await prisma.$transaction(async tx => {
      // Recheck credentials under a row lock. A concurrent password reset,
      // suspension, or second use of the same OTP must not issue a session.
      const claim = await tx.user.updateMany({
        where: {
          id, passwordHash, role, householdId, mfaSecret, status: "ACTIVE",
          ...(step === null ? {} : { OR: [{ mfaLastStep: null }, { mfaLastStep: { lt: step } }] }),
        },
        data: { lastLoginAt: new Date(), mfaLastStep: step },
      });
      if (!claim.count) return null;
      req.session = { sub: id, householdId, role };
      await audit(req, "auth.login", undefined, undefined, tx);
      return issueSession(tx, req.session);
    });
    if (!session) return await deny();
    res.cookie(config.cookie.name, session.token, { ...cookieOptions, expires: session.expires });
    res.json({ id, email, householdId, role });
  } catch (err) { next(err); }
});

authRouter.post("/logout", async (req, res, next) => {
  try {
    const hash = readSessionHash(req);
    if (hash) {
      await prisma.$transaction(async tx => {
        const session = await tx.session.findUnique({ where: { tokenHash: hash } });
        if (!session) return;
        await tx.session.deleteMany({ where: { tokenHash: hash } });
        req.session = { sub: session.userId, role: session.role, householdId: session.householdId };
        await audit(req, "auth.logout", undefined, undefined, tx);
      });
    }
    res.clearCookie(config.cookie.name, cookieOptions);
    res.status(204).end();
  } catch (err) { next(err); }
});

authRouter.get("/me", authenticate, async (req, res, next) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.session!.sub, status: "ACTIVE", householdId: req.session!.householdId },
      select: publicUser,
    });
    if (!user) return res.status(401).json({ error: "Sign in required" });
    res.json(user);
  } catch (err) { next(err); }
});

// Only called after authenticate. Use one cutoff for the current session and its peers.
function personalSessions(req: Request) {
  const { sub: userId, householdId, role } = req.session!;
  const hash = readSessionHash(req)!;
  const scope = { userId, householdId, role, expiresAt: { gt: new Date() } };
  return {
    current: {
      ...scope, tokenHash: hash,
      user: { householdId, role, status: "ACTIVE" as const, ...(privileged(role) && { mfaSecret: { not: null } }) },
    },
    others: { ...scope, tokenHash: { not: hash } },
  };
}

authRouter.get("/sessions", authenticate, async (req, res, next) => {
  try {
    const { current, others } = personalSessions(req);
    const [session, otherSessions] = await prisma.$transaction([
      prisma.session.findFirst({ where: current, select: { expiresAt: true } }),
      prisma.session.count({ where: others }),
    ], { isolationLevel: "RepeatableRead" });
    if (!session) return res.status(401).json({ error: "Sign in required" });
    res.json({ expiresAt: session.expiresAt, otherSessions });
  } catch (err) { next(err); }
});

authRouter.post("/sessions/revoke-others", authenticate, async (req, res, next) => {
  try {
    z.object({}).strict().parse(req.body ?? {});
    const { sub, householdId } = req.session!;
    const revoked = await prisma.$transaction(async tx => {
      // Serialize with login and competing sign-outs. Recheck after waiting so a
      // session that just lost the race cannot sign the surviving session out.
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${sub} AND "householdId" = ${householdId} FOR NO KEY UPDATE`;
      const { current, others } = personalSessions(req);
      if (!await tx.session.findFirst({ where: current, select: { expiresAt: true } })) return null;
      const { count } = await tx.session.deleteMany({ where: others });
      if (count) await audit(req, "auth.sessions.revoke-others", { type: "User", id: sub }, { revoked: count }, tx);
      return count;
    });
    if (revoked === null) return res.status(401).json({ error: "Sign in required" });
    res.json({ revoked });
  } catch (err) { next(err); }
});

authRouter.get("/users", authenticate, authorize("OWNER", "ADMIN"), async (req, res, next) => {
  try {
    res.json(await prisma.user.findMany({
      where: { householdId: req.session!.householdId },
      select: { id: true, email: true, role: true, status: true },
      orderBy: { email: "asc" },
    }));
  } catch (err) { next(err); }
});

const expectedAccount = z.object({
  email: z.string().min(1),
  role: z.enum(["OWNER", "ADMIN", "ADVISOR", "MEMBER", "VIEWER"]),
  status: z.enum(["ACTIVE", "SUSPENDED", "INVITED"]),
}).strict();
const revokeInput = z.object({ expected: expectedAccount.optional() });
const statusInput = revokeInput.extend({ status: z.enum(["ACTIVE", "SUSPENDED"]) });

async function revokeSessions(req: Request, res: Response, expected?: z.infer<typeof expectedAccount>, status?: "ACTIVE" | "SUSPENDED") {
  const where = { id: String(req.params.id), householdId: req.session!.householdId, role: { not: "OWNER" as const } };
  const result = await prisma.$transaction(async tx => {
    // Serialize decisions with changes to the selected account. Older clients
    // can omit the precondition, but must meet the same eligibility rules.
    const [user] = await tx.$queryRaw<Pick<User, "id" | "email" | "role" | "status">[]>`
      SELECT id, email, role, status FROM "User"
      WHERE id = ${where.id} AND "householdId" = ${where.householdId}
        AND role <> 'OWNER' AND status <> 'INVITED'
      FOR NO KEY UPDATE`;
    if (!user) return 404;
    if (expected && (user.email !== expected.email || user.role !== expected.role || user.status !== expected.status)) {
      return 409;
    }
    if (status) await tx.user.update({ where, data: { status } });
    await tx.session.deleteMany({ where: { userId: user.id } });
    if (status === "SUSPENDED") {
      await tx.inviteToken.updateMany({
        where: { createdById: user.id, usedAt: null, expiresAt: { gt: new Date() } },
        data: { expiresAt: new Date() },
      });
    }
    await audit(req, status ? "auth.status" : "auth.sessions.revoke",
      { type: "User", id: user.id }, status ? { status } : undefined, tx);
    return 204;
  });
  if (result === 404) return res.status(404).json({ error: "Account not available" });
  if (result === 409) return res.status(409).json({ error: "Account changed. Review the current account before confirming again." });
  res.status(204).end();
}

authRouter.post("/users/:id/status", authenticate, authorize("OWNER"), async (req, res, next) => {
  try {
    const { status, expected } = statusInput.parse(req.body);
    await revokeSessions(req, res, expected, status);
  }
  catch (err) { next(err); }
});

authRouter.post("/users/:id/revoke-sessions", authenticate, authorize("OWNER"), async (req, res, next) => {
  try { await revokeSessions(req, res, revokeInput.parse(req.body ?? {}).expected); }
  catch (err) { next(err); }
});
