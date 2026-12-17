import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import { env } from "../../config/env";
import { createUser, signToken, verifyCredentials } from "./auth.service";
import { requireAuth } from "../../middleware/requireAuth";
import { prisma } from "../../config/prisma";

export const authRouter = Router();

const CreateUserSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8, "Password must be at least 8 characters"),
  name: z.string().max(100).optional(),
  role: z.enum(["ADMIN", "MEMBER"]).optional(),
});

const LoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

authRouter.post("/admin/users", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const adminToken = req.headers["x-admin-token"];
    if (adminToken !== env.ADMIN_TOKEN) {
      return res.status(401).json({ error: "Invalid admin token." });
    }
    const body = CreateUserSchema.parse(req.body);
    const user = await createUser(body);
    res.status(201).json({ user });
  } catch (err) {
    next(err);
  }
});

// List human team members (for assignee dropdowns)
authRouter.get("/users", requireAuth, async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const users = await prisma.user.findMany({
      where: { isAgent: false },
      select: { id: true, email: true, name: true, role: true },
      orderBy: { name: "asc" },
    });
    res.json({ users });
  } catch (err) { next(err); }
});

authRouter.post("/auth/login", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { email, password } = LoginSchema.parse(req.body);
    const user = await verifyCredentials(email, password);
    if (!user) return res.status(401).json({ error: "Invalid email or password." });
    const token = signToken({ id: user.id, email: user.email, role: user.role });
    res.json({ token, user: { id: user.id, email: user.email, name: user.name, role: user.role } });
  } catch (err) {
    next(err);
  }
});

// ── GitHub OAuth ──────────────────────────────────────────────────────────────
// Requires GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET env vars.
// Register a GitHub OAuth App with callback: <host>/api/auth/github/callback

authRouter.get("/auth/github", (req: Request, res: Response) => {
  const clientId = process.env["GITHUB_CLIENT_ID"];
  if (!clientId) return res.status(503).json({ error: "GitHub OAuth not configured on this server." });
  const params = new URLSearchParams({ client_id: clientId, scope: "user:email", allow_signup: "true" });
  res.redirect(`https://github.com/login/oauth/authorize?${params.toString()}`);
});

authRouter.get("/auth/github/callback", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const clientId = process.env["GITHUB_CLIENT_ID"];
    const clientSecret = process.env["GITHUB_CLIENT_SECRET"];
    if (!clientId || !clientSecret) {
      return res.redirect("/login?error=github_not_configured");
    }

    const code = typeof req.query["code"] === "string" ? req.query["code"] : "";
    if (!code) return res.redirect("/login?error=github_no_code");

    // Exchange authorization code for GitHub access token
    const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code }),
    });
    const tokenData = await tokenRes.json() as { access_token?: string; error?: string };
    if (!tokenData.access_token) {
      return res.redirect("/login?error=github_token_failed");
    }

    const ghHeaders = { Authorization: `Bearer ${tokenData.access_token}`, Accept: "application/vnd.github+json" };

    const [ghUserRes, ghEmailsRes] = await Promise.all([
      fetch("https://api.github.com/user", { headers: ghHeaders }),
      fetch("https://api.github.com/user/emails", { headers: ghHeaders }),
    ]);

    const ghUser = await ghUserRes.json() as Record<string, unknown>;
    const ghEmails = await ghEmailsRes.json() as Array<{ email: string; primary: boolean; verified: boolean }>;

    const primaryEmail = Array.isArray(ghEmails)
      ? (ghEmails.find((e) => e.primary && e.verified)?.email ?? ghEmails[0]?.email)
      : null;
    const email = primaryEmail ?? `${String(ghUser["login"])}@users.noreply.github.com`;

    // Upsert user — existing email/password accounts are linked by email
    let user = await prisma.user.findUnique({ where: { email } });
    if (!user) {
      user = await prisma.user.create({
        data: {
          email,
          name: (ghUser["name"] as string | null) ?? (ghUser["login"] as string),
          passwordHash: "",
          role: "MEMBER",
        },
      });
    }

    const jwtToken = signToken({ id: user.id, email: user.email, role: user.role as "ADMIN" | "MEMBER" });
    const userJson = encodeURIComponent(JSON.stringify({ id: user.id, email: user.email, name: user.name, role: user.role }));
    // Redirect to frontend callback handler
    res.redirect(`/auth/callback?token=${jwtToken}&user=${userJson}`);
  } catch (err) {
    next(err);
  }
});

// Check whether GitHub OAuth is available (for frontend to decide whether to show button)
authRouter.get("/auth/github/status", (_req: Request, res: Response) => {
  res.json({ available: !!(process.env["GITHUB_CLIENT_ID"] && process.env["GITHUB_CLIENT_SECRET"]) });
});
