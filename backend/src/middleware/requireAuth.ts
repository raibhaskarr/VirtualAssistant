import type { Request, Response, NextFunction } from "express";
import { verifyToken, getUserByEmail } from "../modules/auth/auth.service";
import { env } from "../config/env";

export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  // API key auth — used by MCP HTTP server and ChatGPT Actions.
  // Send X-Api-Key: <key> and the request runs as MCP_USER_EMAIL.
  const apiKey = req.headers["x-api-key"] as string | undefined;
  if (apiKey) {
    if (!env.MCP_API_KEY || apiKey !== env.MCP_API_KEY) {
      res.status(401).json({ error: "Invalid API key." });
      return;
    }
    if (!env.MCP_USER_EMAIL) {
      res.status(503).json({ error: "MCP_USER_EMAIL not configured on server." });
      return;
    }
    const user = await getUserByEmail(env.MCP_USER_EMAIL);
    if (!user) {
      res.status(503).json({ error: "MCP user not found — check MCP_USER_EMAIL." });
      return;
    }
    req.user = { id: user.id, email: user.email, role: (user as { role?: "ADMIN" | "MEMBER" }).role ?? "MEMBER" };
    next();
    return;
  }

  // JWT auth — browser users.
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) {
    res.status(401).json({ error: "Authentication required." });
    return;
  }
  try {
    const payload = verifyToken(header.slice(7));
    req.user = { id: payload.sub, email: payload.email, role: payload.role };
    next();
  } catch {
    res.status(401).json({ error: "Invalid or expired token." });
  }
}
