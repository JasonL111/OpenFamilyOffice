import { Prisma } from "@prisma/client";
import { readFileSync } from "node:fs";
import { prisma } from "../db.js";
import { emailAddress, hashPassword, newPassword } from "./password.js";
import { newSecret, sealSecret } from "./mfa.js";
import { privileged } from "./session.js";

// Offline administration only. Keep the password out of process arguments and shell history.
async function main() {
  const args = process.argv.slice(2);
  const resetMfa = args[0] === "--reset-mfa";
  const resetPassword = args[0] === "--reset-password";
  const reset = resetMfa || resetPassword;
  if (args.length !== (reset ? 2 : 1)) {
    throw Error("Usage: bootstrap.js [--reset-mfa | --reset-password] <email>");
  }
  const email = emailAddress.parse(args.at(-1));
  if (!resetMfa && process.stdin.isTTY) throw Error("Pipe a new password on stdin using a secure prompt.");
  const passwordHash = resetMfa ? undefined :
    await hashPassword(newPassword.parse(readFileSync(0, "utf8").replace(/\r?\n$/, "")));

  const secret = resetPassword ? null : newSecret();
  await prisma.$transaction(async (tx) => {
    if (!reset && await tx.user.count() !== 0) {
      throw Error("Bootstrap is only available on empty installations.");
    }
    const user = reset
      ? await tx.user.findUniqueOrThrow({ where: { email } })
      : await tx.user.create({
          data: {
            email, role: "OWNER", passwordHash,
            household: { create: { name: "My Family Office" } },
          },
        });
    if (secret === null) {
      if (!user.passwordHash) throw Error("Account does not use a local password.");
      await tx.user.update({ where: { id: user.id }, data: { passwordHash } });
      const now = new Date();
      await tx.inviteToken.updateMany({
        where: { createdById: user.id, usedAt: null, expiresAt: { gt: now } },
        data: { expiresAt: now },
      });
    } else {
      if (!privileged(user.role)) throw Error("Only OWNER or ADMIN accounts use MFA.");
      await tx.user.update({
        where: { id: user.id },
        data: { mfaSecret: sealSecret(secret, user.id), mfaLastStep: null },
      });
    }
    await tx.session.deleteMany({ where: { userId: user.id } });
    await tx.auditLog.create({
      data: {
        householdId: user.householdId,
        action: resetPassword ? "auth.password.reset" : resetMfa ? "auth.mfa.reset" : "auth.bootstrap",
        targetType: "User", targetId: user.id,
      },
    });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

  if (secret !== null) {
    console.log("Enter this key once in your authenticator app (TOTP, 6 digits, 30 seconds).");
    console.log(secret);
  } else {
    console.log("Password reset. Sessions and pending invitations issued by this account have been revoked.");
  }
}

main().catch((err: unknown) => {
  // Avoid printing query arguments and secrets from Prisma errors.
  if (err instanceof Error && err.name === "Error") console.error(err.message);
  else console.error("Setup failed. Check the email, password (12+ characters, max 72 bytes), account and database.");
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());
