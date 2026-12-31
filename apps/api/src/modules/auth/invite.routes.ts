import { Router } from "express";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../db.js";
import { config } from "../../config.js";
import { emailAddress, hashPassword, newPassword } from "../../auth/password.js";
import { newSecret, openSecret, sealSecret, verifyStep } from "../../auth/mfa.js";
import { cookieOptions, issueSession, randomToken, tokenHash } from "../../auth/session.js";
import { authenticate } from "../../middleware/authenticate.js";
import { authorize } from "../../middleware/authorize.js";
import { audit, auditFailure } from "../../middleware/audit.js";

export const inviteRouter = Router();

const inviteInput = z.object({
  email: emailAddress,
  role: z.enum(["ADMIN", "ADVISOR", "MEMBER", "VIEWER"]).default("MEMBER"),
  expiresInSeconds: z.number().int().min(1).max(86400).default(86400),
  otp: z.string().max(6).optional(),
});
const registration = z.object({
  email: emailAddress,
  password: newPassword,
  token: z.string().regex(/^[a-f0-9]{64}$/),
  enrollment: z.string().max(100).optional(),
  otp: z.string().max(6).optional(),
});

inviteRouter.post("/invite", authenticate, authorize("OWNER", "ADMIN"), async (req, res, next) => {
  try {
    const { role, email, expiresInSeconds, otp } = inviteInput.parse(req.body);
    const { sub, householdId } = req.session!;
    const token = randomToken();
    const invite = await prisma.$transaction(async tx => {
      if (role === "ADMIN") {
        const owner = await tx.user.findUnique({ where: { id: sub, householdId, role: "OWNER", status: "ACTIVE" } });
        if (!owner?.mfaSecret) return null;
        const step = verifyStep(openSecret(owner.mfaSecret, owner.id), otp);
        if (step === null) return null;
        const claim = await tx.user.updateMany({
          where: {
            id: sub, role: "OWNER", status: "ACTIVE", mfaSecret: owner.mfaSecret,
            OR: [{ mfaLastStep: null }, { mfaLastStep: { lt: step } }],
          },
          data: { mfaLastStep: step },
        });
        if (!claim.count) return null;
      }
      const issued = await tx.inviteToken.create({
        data: {
          email, role, householdId, createdById: sub, tokenHash: tokenHash(token),
          expiresAt: new Date(Date.now() + expiresInSeconds * 1000),
        },
        select: { id: true, role: true, email: true, expiresAt: true },
      });
      await audit(req, "auth.invite", { type: "InviteToken", id: issued.id }, { role }, tx);
      return issued;
    });
    if (!invite) {
      await auditFailure(req, "auth.invite.denied", { id: sub, householdId });
      return res.status(403).json({ error: "Administrator invites require a fresh owner authenticator code." });
    }
    res.status(201).json({ ...invite, token });
  } catch (err) { next(err); }
});

inviteRouter.get("/invites", authenticate, authorize("OWNER", "ADMIN"), async (req, res, next) => {
  try {
    res.json(await prisma.inviteToken.findMany({
      where: {
        householdId: req.session!.householdId,
        ...(req.query.pending === "true" ? { usedAt: null, expiresAt: { gt: new Date() } } : {}),
      },
      orderBy: { createdAt: "desc" },
      select: { id: true, createdById: true, email: true, role: true, usedAt: true, expiresAt: true, createdAt: true },
    }));
  } catch (err) { next(err); }
});

inviteRouter.post("/invites/:id/revoke", authenticate, authorize("OWNER", "ADMIN"), async (req, res, next) => {
  try {
    const { role, householdId, sub } = req.session!;
    const id = String(req.params.id);
    const revoked = await prisma.$transaction(async tx => {
      const result = await tx.inviteToken.updateMany({
        where: {
          id, householdId, usedAt: null, expiresAt: { gt: new Date() },
          ...(role === "OWNER" ? {} : { createdById: sub }),
        },
        data: { expiresAt: new Date() },
      });
      if (result.count) await audit(req, "auth.invite.revoke", { type: "InviteToken", id }, undefined, tx);
      return result.count;
    });
    if (!revoked) return res.status(404).json({ error: "Invite not available" });
    res.status(204).end();
  } catch (err) { next(err); }
});

inviteRouter.post("/register", async (req, res, next) => {
  const invalid = () => res.status(400).json({ error: "Invitation not available for this email" });
  try {
    const { email, password, token, otp, enrollment } = registration.parse(req.body);
    const hash = tokenHash(token);
    const invite = await prisma.inviteToken.findUnique({ where: { tokenHash: hash } });
    if (!invite || invite.usedAt || invite.expiresAt <= new Date() ||
        invite.email !== email || invite.role === "OWNER") return invalid();

    let secret: string | undefined;
    let step: number | null = null;
    if (invite.role === "ADMIN") {
      // Require proof of enrollment before creating a privileged user. The
      // returned envelope is usable only with this still-valid invitation.
      if (!enrollment) {
        secret = newSecret();
        return res.status(202).json({ secret, enrollment: sealSecret(secret, "invite:" + hash) });
      }
      try { secret = openSecret(enrollment, "invite:" + hash); }
      catch { return invalid(); }
      step = verifyStep(secret, otp);
      if (step === null) return res.status(400).json({ error: "Check your authenticator code" });
    }

    const passwordHash = await hashPassword(password);
    const result = await prisma.$transaction(async tx => {
      const now = new Date();
      const claimed = await tx.inviteToken.updateMany({
        where: {
          tokenHash: hash, email, role: invite.role, householdId: invite.householdId,
          usedAt: null, expiresAt: { gt: now },
          createdBy: { status: "ACTIVE", role: invite.role === "ADMIN" ? "OWNER" : { in: ["OWNER", "ADMIN"] } },
        },
        data: { usedAt: now },
      });
      if (!claimed.count) return null;
      const user = await tx.user.create({
        data: { email, passwordHash, householdId: invite.householdId, role: invite.role },
        select: { id: true, email: true, role: true, householdId: true },
      });
      if (secret) await tx.user.update({
        where: { id: user.id },
        data: { mfaSecret: sealSecret(secret, user.id), mfaLastStep: step },
      });
      req.session = { sub: user.id, householdId: user.householdId, role: user.role };
      await audit(req, "auth.register", { type: "InviteToken", id: invite.id }, undefined, tx);
      return { user, session: await issueSession(tx, req.session) };
    });
    if (!result) return invalid();
    res.cookie(config.cookie.name, result.session.token, { ...cookieOptions, expires: result.session.expires });
    res.status(201).json(result.user);
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return invalid();
    next(err);
  }
});
