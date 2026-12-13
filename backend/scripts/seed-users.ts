#!/usr/bin/env tsx
/**
 * Creates team member and agent user accounts.
 * Run from backend/ directory:
 *   node --env-file=../.env --import tsx scripts/seed-users.ts
 *
 * Skips users that already exist.
 */
import bcrypt from "bcryptjs";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient({ log: ["error"] });

const ROUNDS = 12;
const DEFAULT_PASSWORD = "Tradesocio@2024";

const HUMANS: Array<{ email: string; name: string }> = [
  { email: "bhupendra.keshari@tradesocio.com", name: "Bhupendra Keshari" },
  { email: "krishankumar@tradesocio.com",      name: "Krishan Kumar Jha" },
  { email: "nikhil.bhalla@tradesocio.com",     name: "Nikhil Bhalla" },
  { email: "harshit.garg@tradesocio.com",      name: "Harshit Garg" },
  { email: "namo@tradesocio.com",              name: "Namo" },
  { email: "weinam@tradesocio.com",            name: "Wei Nam" },
  { email: "vankatesh@tradesocio.com",         name: "Venkatesh" },
  { email: "krishna@tradesocio.com",           name: "Krishna Rai" },
];

const AGENTS: Array<{ email: string; name: string; agentType: string }> = [
  { email: "agent-claude@tradesocio.com", name: "Claude Agent",  agentType: "claude-code" },
  { email: "agent-codex@tradesocio.com",  name: "Codex Agent",   agentType: "codex" },
];

async function main() {
  const defaultHash = await bcrypt.hash(DEFAULT_PASSWORD, ROUNDS);

  for (const u of HUMANS) {
    const existing = await prisma.user.findUnique({ where: { email: u.email } });
    if (existing) {
      console.log(`  skip (exists): ${u.email}`);
      continue;
    }
    await prisma.user.create({
      data: { email: u.email, name: u.name, passwordHash: defaultHash, role: "MEMBER" },
    });
    console.log(`  created: ${u.email}  (password: ${DEFAULT_PASSWORD})`);
  }

  for (const a of AGENTS) {
    const existing = await prisma.user.findUnique({ where: { email: a.email } });
    if (existing) {
      console.log(`  skip (exists): ${a.email}`);
      continue;
    }
    // Agents cannot login: hash a random string so no password will ever match.
    const agentHash = await bcrypt.hash(`no-login-${a.agentType}-${Date.now()}`, ROUNDS);
    await prisma.user.create({
      data: {
        email: a.email,
        name: a.name,
        passwordHash: agentHash,
        role: "MEMBER",
        isAgent: true,
        agentType: a.agentType,
      },
    });
    console.log(`  created agent: ${a.email}`);
  }

  await prisma.$disconnect();
  console.log("\nDone.");
}

main().catch((err) => {
  console.error(err);
  prisma.$disconnect().finally(() => process.exit(1));
});
