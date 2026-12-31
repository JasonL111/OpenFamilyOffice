import { prisma } from "./db.js";

// Check the actual runtime connection and essential login permissions without
// reading user data or creating a test session. Missing relations must fail.
export async function databaseReady(db: Pick<typeof prisma, "$queryRaw"> = prisma): Promise<boolean> {
  const [row] = await db.$queryRaw<{ ready: boolean }[]>`
    SELECT current_setting('transaction_read_only') = 'off'
       AND bool_and(has_table_privilege(to_regclass(relation), operation) IS TRUE) AS ready
    FROM (VALUES
      ('"User"', 'SELECT'), ('"User"', 'UPDATE'),
      ('"Session"', 'SELECT'), ('"Session"', 'INSERT'), ('"Session"', 'DELETE'),
      ('"AuditLog"', 'SELECT'), ('"AuditLog"', 'INSERT')
    ) AS required(relation, operation)
  `;
  return row?.ready === true;
}

export function createReadinessProbe(check: () => Promise<boolean>, timeoutMs: number) {
  let pending: Promise<boolean> | undefined;
  return () => {
    // A deadline ends the wait, not the underlying database operation. Share
    // its negative result until the query settles instead of queuing more.
    pending ??= new Promise<boolean>(resolve => {
      const timer = setTimeout(() => resolve(false), timeoutMs);
      Promise.resolve().then(check).catch(() => false).then(ok => {
        clearTimeout(timer);
        pending = undefined;
        resolve(ok);
      });
    });
    return pending;
  };
}

export const ready = createReadinessProbe(databaseReady, 2000);
