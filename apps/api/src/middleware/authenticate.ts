import type { NextFunction, Request, Response } from "express";
import { privileged, readSessionHash, type SessionIdentity } from "../auth/session.js";
import { prisma } from "../db.js";

declare global {
  namespace Express {
    interface Request {
      session?: SessionIdentity;
    }
  }
}

export async function authenticate(req: Request, res: Response, next: NextFunction) {
  try {
    const tokenHash = readSessionHash(req);
    const session = tokenHash && await prisma.session.findUnique({
      where: { tokenHash },
      include: { user: { select: { id: true, status: true, role: true, householdId: true, mfaSecret: true } } },
    });
    if (!session || session.expiresAt <= new Date() || session.user.status !== "ACTIVE" ||
        session.user.householdId !== session.householdId || session.user.role !== session.role ||
        (privileged(session.role) && !session.user.mfaSecret)) {
      return res.status(401).json({ error: "Sign in required" });
    }
    const { id, role, householdId } = session.user;
    req.session = { sub: id, role, householdId };
    next();
  } catch (err) {
    next(err);
  }
}
