import { randomUUID } from "node:crypto";
import { Router, type Request, type RequestHandler, type Response } from "express";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import multer from "multer";
import type { SessionIdentity } from "../../auth/session.js";
import { prisma } from "../../db.js";
import { authenticate } from "../../middleware/authenticate.js";
import { authorize } from "../../middleware/authorize.js";
import { audit } from "../../middleware/audit.js";
import { clean, detectType, uploadLimit } from "./inspection.js";
import { readDocument, remove, store } from "./storage.js";

export const documentsRouter = Router();
const vaultRoles = ["OWNER", "ADMIN", "ADVISOR", "MEMBER"];
documentsRouter.use(authenticate, authorize(...vaultRoles));

// Multipart counts UTF-8 bytes. A UTF-16 code unit in a valid title needs at most three.
const titleLimit = 180;

// Bound per-process memory used for scanning and authenticated decryption.
// Keep plaintext out of temporary files and never stream unverified bytes.
let active = 0;
const parse = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: uploadLimit, files: 1, fields: 5, parts: 7, fieldSize: titleLimit * 3, fieldNameSize: 64 },
}).single("file");
function transfer(kind: "upload" | "download", handler: (req: Request, res: Response) => Promise<unknown>): RequestHandler {
  return async (req, res, next) => {
    if (active >= 4) return res.status(503).json({ error: "Vault busy, retry later" });
    active++;
    const closed = new Promise<void>(resolve => res.once("close", resolve));
    try {
      if (kind === "upload") {
        const parsed = new Promise<unknown>(resolve => parse(req, res, resolve));
        const err = await Promise.race([parsed, closed]);
        if (res.destroyed) return;
        if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
          return res.status(413).json({ error: "Maximum file size is 20 MiB" });
        }
        if (err) return res.status(400).json({ error: "Invalid document upload" });
      }
      await handler(req, res);
    } catch (err) {
      next(err);
    } finally {
      // Wait for both processing and response completion. A disconnected
      // client must not free a slot while clamd is still scanning its file.
      await closed;
      active--;
    }
  };
}

const id = z.string().trim().min(1).max(100);
const docMeta = z.object({
  title: z.string().trim().min(1).max(titleLimit).regex(/^[^\x00-\x1f\x7f]+$/),
  category: z.enum([
    "LEGAL", "TAX", "INSURANCE", "ESTATE",
    "STATEMENT", "CONTRACT", "IDENTITY", "OTHER",
  ]).default("OTHER"),
  relatedMemberId: id.optional(),
  relatedEntityId: id.optional(),
  relatedAccountId: id.optional(),
}).strict();
const grants = z.object({
  readerIds: z.array(id).max(200),
  updatedAt: z.string().datetime(),
}).strict();
const summary = { id: true, title: true, category: true, createdAt: true, updatedAt: true };

// Authentication and the vault role gate apply separately. A stored grant
// can still be relevant to a review when its holder cannot enter the vault.
function relatedDocuments({ householdId, role, sub }: SessionIdentity): Prisma.DocumentWhereInput {
  const scope = { householdId, encryptionVersion: 1 };
  if (role === "OWNER" || role === "ADMIN") return scope;
  const granted = { readerIds: { has: sub } };
  if (role === "ADVISOR") return { ...scope, OR: [granted, { uploadedById: sub }] };
  return { ...scope, ...granted };
}

documentsRouter.get("/", async (req, res, next) => {
  try {
    const manager = ["OWNER", "ADMIN"].includes(req.session!.role);
    const docs = await prisma.document.findMany({
      where: relatedDocuments(req.session!),
      select: { ...summary, readerIds: manager, uploadedById: manager },
      orderBy: { createdAt: "desc" },
    });
    res.json(docs);
  } catch (e) {
    next(e);
  }
});

documentsRouter.get("/access-review/:userId", authorize("OWNER", "ADMIN"), async (req, res, next) => {
  try {
    const { householdId } = req.session!;
    const review = await prisma.$transaction(async tx => {
      const reader = await tx.user.findFirst({
        where: { householdId, id: req.params.userId },
        select: { id: true, email: true, role: true, status: true },
      });
      if (!reader) return null;
      const { role, id: sub } = reader;
      const rows = await tx.document.findMany({
        where: relatedDocuments({ householdId, role, sub }),
        select: { id: true, title: true, category: true, createdAt: true, uploadedById: true, readerIds: true },
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      });
      return { reader, rows };
    }, { isolationLevel: "RepeatableRead" });
    if (!review) return res.status(404).json({ error: "Account not found" });
    const { reader, rows } = review;
    const allowed = reader.status === "ACTIVE" && vaultRoles.includes(reader.role);
    res.json({
      reader,
      documents: rows.map(({ uploadedById, readerIds, ...doc }) => ({
        ...doc, allowed,
        viaRole: reader.role === "OWNER" || reader.role === "ADMIN",
        viaUpload: reader.role === "ADVISOR" && reader.id === uploadedById,
        granted: readerIds.includes(reader.id),
      })),
    });
  } catch (e) {
    next(e);
  }
});

documentsRouter.post("/", authorize("OWNER", "ADMIN", "ADVISOR"), transfer("upload", async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "No file uploaded" });
  const meta = docMeta.parse(req.body);
  const { householdId, sub, role } = req.session!;
  const { relatedMemberId, relatedEntityId, relatedAccountId } = meta;
  if (role === "ADVISOR" && (relatedMemberId || relatedEntityId || relatedAccountId)) {
    return res.status(403).json({ error: "Only managers may link records" });
  }
  const mimeType = detectType(req.file);
  if (!mimeType) return res.status(415).json({ error: "Expected PDF, PNG or JPEG" });
  const safe = await clean(req.file.buffer).catch(() => null);
  if (safe === null) return res.status(503).json({ error: "File scanner unavailable" });
  if (!safe) {
    await audit(req, "document.rejected");
    return res.status(422).json({ error: "File rejected by scanner" });
  }
  const item = {
    ...meta, id: randomUUID(), householdId, uploadedById: sub,
    storageKey: randomUUID(), mimeType, sizeBytes: req.file.size, encryptionVersion: 1,
  };
  await store(item, req.file.buffer);
  let result;
  try {
    result = await prisma.$transaction(async (tx) => {
      // Serialize quota checks across API replicas for this household.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${householdId}))`;
      if ((relatedMemberId && !await tx.member.count({ where: { householdId, id: relatedMemberId } })) ||
          (relatedEntityId && !await tx.entity.count({ where: { householdId, id: relatedEntityId } })) ||
          (relatedAccountId && !await tx.account.count({ where: { householdId, id: relatedAccountId } }))) {
        return "invalid";
      }
      const usage = await tx.document.aggregate({
        where: { householdId }, _sum: { sizeBytes: true }, _count: true,
      });
      if (usage._count >= 10_000 || (usage._sum.sizeBytes ?? 0) + item.sizeBytes > 5 * 1024 ** 3) {
        return "quota";
      }
      const doc = await tx.document.create({ data: item, select: summary });
      await audit(req, "document.upload", { type: "Document", id: item.id }, undefined, tx);
      return doc;
    });
  } catch (err) {
    // Check uncertain commit outcomes before deleting a referenced file.
    if (!await prisma.document.count({ where: { id: item.id } })) await remove(item);
    throw err;
  }
  if (typeof result === "string") {
    await remove(item);
    if (result === "quota") return res.status(413).json({ error: "Vault quota exceeded" });
    return res.status(400).json({ error: "Invalid related record" });
  }
  res.status(201).json(result);
}));

documentsRouter.post("/:id/readers", authorize("OWNER", "ADMIN"), async (req, res, next) => {
  try {
    const { householdId } = req.session!;
    const { updatedAt, readerIds } = grants.parse(req.body);
    const userIds = [...new Set(readerIds)];
    const status = await prisma.$transaction(async (tx) => {
      const revision = { id: req.params.id, householdId, encryptionVersion: 1, updatedAt: new Date(updatedAt) };
      const current = await tx.document.findFirst({ where: revision, select: { readerIds: true } });
      if (!current) return 409;
      // Suspension blocks access without erasing grants. Allow retaining a
      // suspended reader only when already present on this exact revision.
      const count = await tx.user.count({
        where: {
          householdId, id: { in: userIds }, role: { in: ["MEMBER", "ADVISOR"] },
          OR: [{ status: "ACTIVE" }, { status: "SUSPENDED", id: { in: current.readerIds } }],
        },
      });
      if (count !== userIds.length) return 400;
      const update = await tx.document.updateMany({
        where: revision,
        // Always advance even when two saves share a millisecond.
        data: { readerIds: userIds, updatedAt: new Date(Math.max(Date.now(), revision.updatedAt.getTime() + 1)) },
      });
      if (!update.count) return 409;
      await audit(req, "document.readers", { type: "Document", id: req.params.id }, { readerIds: userIds }, tx);
      return 204;
    });
    if (status === 400) return res.status(status).json({ error: "Invalid reader" });
    if (status === 409) return res.status(status).json({ error: "Document changed or unavailable. Refresh the list." });
    res.status(204).end();
  } catch (e) {
    next(e);
  }
});

documentsRouter.head("/:id/download", (_req, res) => res.sendStatus(405));
documentsRouter.get("/:id/download", transfer("download", async (req, res) => {
  const doc = await prisma.document.findFirst({ where: { ...relatedDocuments(req.session!), id: req.params.id } });
  if (!doc) return res.status(404).json({ error: "Document not found" });
  const target = { type: "Document", id: doc.id };
  await audit(req, "document.download.requested", target);
  let bytes;
  try {
    bytes = await readDocument(doc);
  } catch (e) {
    await audit(req, "document.download.failed", target);
    throw e;
  }
  const record = () => {
    const outcome = res.writableFinished ? "sent" : "failed";
    audit(req, "document.download." + outcome, target)
      .catch(() => console.error("[audit] document transfer outcome unavailable", doc.id));
  };
  if (res.destroyed) return record();
  res.once("close", record);
  const ext = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png" }[doc.mimeType] ?? "bin";
  res.set("Cache-Control", "private, no-store")
    .attachment("document." + ext).type("application/octet-stream").send(bytes);
}));
