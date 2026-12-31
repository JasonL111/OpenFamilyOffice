import { z } from "zod";
import bcrypt from "bcryptjs";

export const hashPassword = (plain: string) => bcrypt.hash(plain, 12);
export const verifyPassword = (plain: string, hash: string) =>
  bcrypt.compare(plain, hash);


export const emailAddress = z.string().trim().toLowerCase().max(254).email();
export const newPassword = z.string().min(12).refine(password => Buffer.byteLength(password) <= 72, {
  message: "Password cannot exceed 72 UTF-8 bytes",
});
