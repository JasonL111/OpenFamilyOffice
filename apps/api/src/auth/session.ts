import { createHash, randomBytes } from "node:crypto";
import type { Prisma, Role } from "@prisma/client";
import type { Request } from "express";
import { config } from "../config.js";

export interface SessionIdentity {
  sub: string;
  householdId: string;
  role: Role;
}

export const randomToken = () => randomBytes(32).toString("hex");
export const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");
export const privileged = (role: Role) => role === "OWNER" || role === "ADMIN";

export const cookieOptions = {
  path: "/",
  httpOnly: true,
  sameSite: "lax",
  secure: config.cookie.secure,
} as const;

export function readSessionHash(req: Request) {
  const token = req.cookies?.[config.cookie.name];
  return typeof token === "string" && /^[0-9a-f]{64}$/.test(token) ? tokenHash(token) : null;
}

export async function issueSession(tx: Prisma.TransactionClient, identity: SessionIdentity) {
  const token = randomToken();
  const expires = new Date(Date.now() + 8 * 60 * 60 * 1000);
  await tx.session.deleteMany({ where: { expiresAt: { lte: new Date() } } });
  await tx.session.create({
    data: {
      userId: identity.sub,
      role: identity.role,
      householdId: identity.householdId,
      tokenHash: tokenHash(token),
      expiresAt: expires,
    },
  });
  return { token, expires };
}
