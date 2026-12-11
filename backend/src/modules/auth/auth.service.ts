import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import type { User } from "@prisma/client";
import { prisma } from "../../config/prisma";
import { env } from "../../config/env";

const BCRYPT_ROUNDS = 12;
const TOKEN_TTL = "8h";

export interface TokenPayload {
  sub: string;
  email: string;
  role: "ADMIN" | "MEMBER";
}

export async function createUser(params: {
  email: string;
  password: string;
  name?: string;
  role?: "ADMIN" | "MEMBER";
}): Promise<Omit<User, "passwordHash">> {
  const existing = await prisma.user.findUnique({ where: { email: params.email } });
  if (existing) throw Object.assign(new Error("Email already registered."), { statusCode: 409 });

  const passwordHash = await bcrypt.hash(params.password, BCRYPT_ROUNDS);
  const user = await prisma.user.create({
    data: {
      email: params.email,
      passwordHash,
      name: params.name ?? null,
      role: params.role ?? "MEMBER",
    },
  });
  const { passwordHash: _, ...safe } = user;
  return safe;
}

export async function verifyCredentials(email: string, password: string): Promise<Omit<User, "passwordHash"> | null> {
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user) return null;
  const ok = await bcrypt.compare(password, user.passwordHash);
  if (!ok) return null;
  const { passwordHash: _, ...safe } = user;
  return safe;
}

export function signToken(user: { id: string; email: string; role: "ADMIN" | "MEMBER" }): string {
  return jwt.sign({ sub: user.id, email: user.email, role: user.role }, env.JWT_SECRET, { expiresIn: TOKEN_TTL });
}

export function verifyToken(token: string): TokenPayload {
  return jwt.verify(token, env.JWT_SECRET) as TokenPayload;
}

export async function getUserByEmail(email: string): Promise<Omit<User, "passwordHash"> | null> {
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user) return null;
  const { passwordHash: _, ...safe } = user;
  return safe;
}
