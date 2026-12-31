import { Prisma } from "@prisma/client";
import { readFileSync } from "node:fs";
import { prisma } from "../db.js";
import { emailAddress, hashPassword, newPassword } from "./password.js";
import { newSecret, sealSecret } from "./mfa.js";
import { privileged } from "./session.js";

// Offline administration only. Keep the password out of process arguments and shell history.
async function main() {
  const args = process.argv.slice(2);
  const reset = args[0] === "--reset-mfa";
  if (args.length !== (reset ? 2 : 1)) throw Error("Usage: bootstrap.js [--reset-mfa] <email>");
  const email = emailAddress.parse(args.at(-1));
  if (!reset && process.stdin.isTTY) throw Error("Pipe a new password on stdin using a secure prompt.");
  const passwordHash = reset ? undefined :
    await hashPassword(newPassword.parse(readFileSync(0, "utf8").replace(/\r?\n$/, "")));

  const secret = newSecret();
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
    if (!privileged(user.role)) throw Error("Only OWNER or ADMIN accounts use MFA.");
    await tx.user.update({
      where: { id: user.id },
      data: { mfaSecret: sealSecret(secret, user.id), mfaLastStep: null },
    });
    await tx.session.deleteMany({ where: { userId: user.id } });
    await tx.auditLog.create({
      data: {
        householdId: user.householdId,
        action: reset ? "auth.mfa.reset" : "auth.bootstrap",
        targetType: "User", targetId: user.id,
      },
    });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

  console.log("Enter this key once in your authenticator app (TOTP, 6 digits, 30 seconds).");
  console.log(secret);
}

main().catch((err: unknown) => {
  // Avoid printing query arguments and secrets from Prisma errors.
  if (err instanceof Error && err.name === "Error") console.error(err.message);
  else console.error("Setup failed. Check the email, password (12+ characters, max 72 bytes), account and database.");
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());
