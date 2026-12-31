import { Router } from "express";
import { z } from "zod";
import { prisma } from "../../db.js";
import { authenticate } from "../../middleware/authenticate.js";
import { authorize } from "../../middleware/authorize.js";
import { audit } from "../../middleware/audit.js";

export const membersRouter = Router();
membersRouter.use(authenticate, authorize("OWNER", "ADMIN"));

const memberInput = z.object({
  fullName: z.string().trim().min(1).max(200),
  relation: z.string().max(100).optional(),
  email: z.string().email().optional(),
  dateOfBirth: z.coerce.date().optional(),
  notes: z.string().max(4000).optional(),
});

membersRouter.get("/", async (req, res, next) => {
  try {
    const members = await prisma.member.findMany({
      where: { householdId: req.session!.householdId },
      orderBy: { fullName: "asc" },
    });
    res.json(members);
  } catch (e) {
    next(e);
  }
});

membersRouter.post("/", async (req, res, next) => {
  try {
    const data = memberInput.parse(req.body);
    const member = await prisma.$transaction(async tx => {
      const created = await tx.member.create({
        data: { ...data, householdId: req.session!.householdId },
      });
      await audit(req, "member.create", { type: "Member", id: created.id }, undefined, tx);
      return created;
    });
    res.status(201).json(member);
  } catch (e) {
    next(e);
  }
});

// TODO: PATCH /:id, DELETE /:id, and invite-to-user flow
//       (create a User with role + INVITED status linked to this member).
