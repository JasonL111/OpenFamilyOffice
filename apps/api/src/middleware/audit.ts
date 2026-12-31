import type { Prisma } from "@prisma/client";
import type { Request } from "express";
import { prisma } from "../db.js";

// Mutations pass their own transaction. Never acknowledge a change if its
// audit row could not be committed. Never put credentials in metadata.
export async function audit(
  req: Request,
  action: string,
  target?: { type?: string; id?: string },
  metadata?: Prisma.InputJsonObject,
  tx: Prisma.TransactionClient = prisma,
) {
  const s = req.session;
  if (!s) throw Error("Missing audit identity");
  await tx.auditLog.create({
    data: {
      householdId: s.householdId,
      userId: s.sub,
      action,
      targetType: target?.type,
      targetId: target?.id,
      ip: req.ip,
      metadata,
    },
  });
}

export async function auditFailure(
  req: Request, action: string, user?: { id: string; householdId: string },
) {
  // Unknown accounts have no tenant. Record only the source for monitoring.
  console.warn(JSON.stringify({ event: action, ip: req.ip }));
  if (user) {
    await prisma.auditLog.create({
      data: { householdId: user.householdId, action, targetType: "User", targetId: user.id, ip: req.ip },
    });
  }
}
