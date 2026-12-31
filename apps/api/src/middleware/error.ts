import type { NextFunction, Request, Response } from "express";
import { ZodError } from "zod";

export function notFound(_req: Request, res: Response) {
  res.status(404).json({ error: "Not found" });
}

export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
) {
  if (res.headersSent) return _next(err);
  if (err instanceof ZodError) {
    return res.status(400).json({ error: "Validation failed", issues: err.issues.map(({ path, code }) => ({ path, code })) });
  }
  if (err instanceof Error && "status" in err && (err.status === 400 || err.status === 413)) {
    return res.status(err.status).json({ error: "Invalid request body" });
  }
  // Prisma and body parser errors can include sensitive request data.
  console.error("[error]", err instanceof Error ? err.name : "unknown");
  res.status(500).json({ error: "Internal server error" });
}
