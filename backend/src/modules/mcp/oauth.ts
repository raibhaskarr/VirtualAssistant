/**
 * Minimal OAuth 2.1 Authorization Code + PKCE server for ChatGPT MCP plugin integration.
 *
 * Single-user internal tool — the authorize endpoint auto-approves without a consent screen.
 * Issued access tokens are short-lived JWTs (1 h) validated by the MCP auth middleware.
 * Bearer API key auth (MCP_API_KEY) continues to work in parallel for other clients.
 *
 * Required env vars:
 *   PUBLIC_URL          — public base URL e.g. https://va.tradesocio.com
 *   JWT_SECRET          — already required by the app; tokens are signed with this
 *   OAUTH_CLIENT_ID     — client_id ChatGPT will send (set when configuring the plugin)
 *   OAUTH_CLIENT_SECRET — client_secret ChatGPT will send (set when configuring the plugin)
 */
import crypto from "crypto";
import { Router, type Request, type Response } from "express";
import jwt from "jsonwebtoken";
import { env } from "../../config/env";

export const oauthRouter = Router();

// ── In-memory auth-code store ─────────────────────────────────────────────────
// Codes are single-use and expire after 10 minutes. No persistence needed —
// losing them on restart just means the user re-authorises, which is fine.

type PendingCode = {
  codeChallenge: string;
  codeChallengeMethod: "S256" | "plain";
  redirectUri: string;
  expiresAt: number;
};

const pendingCodes = new Map<string, PendingCode>();

// Sweep expired codes every 5 minutes so the Map doesn't grow forever.
setInterval(() => {
  const now = Date.now();
  for (const [code, entry] of pendingCodes) {
    if (now > entry.expiresAt) pendingCodes.delete(code);
  }
}, 5 * 60 * 1000).unref();

// ── Helper ────────────────────────────────────────────────────────────────────

function base(req: Request): string {
  return env.PUBLIC_URL ?? `${req.protocol}://${req.get("host")}`;
}

function validateClient(clientId: string | undefined, clientSecret?: string): boolean {
  if (env.OAUTH_CLIENT_ID && clientId !== env.OAUTH_CLIENT_ID) return false;
  if (env.OAUTH_CLIENT_SECRET && clientSecret !== undefined && clientSecret !== env.OAUTH_CLIENT_SECRET) return false;
  return true;
}

// ── OAuth 2.1 server metadata (RFC 8414) ─────────────────────────────────────

oauthRouter.get("/.well-known/oauth-authorization-server", (req: Request, res: Response) => {
  const b = base(req);
  res.json({
    issuer: b,
    authorization_endpoint: `${b}/oauth/authorize`,
    token_endpoint: `${b}/oauth/token`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["client_secret_post", "none"],
    scopes_supported: ["mcp"],
  });
});

// ── Authorization endpoint ────────────────────────────────────────────────────
// Auto-approves — no consent screen for a single-user internal tool.

oauthRouter.get("/oauth/authorize", (req: Request, res: Response) => {
  const q = req.query as Record<string, string>;

  if (q.response_type !== "code") {
    res.status(400).json({ error: "unsupported_response_type" });
    return;
  }
  if (!validateClient(q.client_id)) {
    res.status(400).json({ error: "unauthorized_client" });
    return;
  }
  if (!q.redirect_uri) {
    res.status(400).json({ error: "invalid_request", error_description: "redirect_uri is required" });
    return;
  }
  if (!q.code_challenge) {
    res.status(400).json({ error: "invalid_request", error_description: "code_challenge is required (PKCE)" });
    return;
  }

  const code = crypto.randomBytes(32).toString("base64url");
  pendingCodes.set(code, {
    codeChallenge: q.code_challenge,
    codeChallengeMethod: q.code_challenge_method === "plain" ? "plain" : "S256",
    redirectUri: q.redirect_uri,
    expiresAt: Date.now() + 10 * 60 * 1000,
  });

  const redirect = new URL(q.redirect_uri);
  redirect.searchParams.set("code", code);
  if (q.state) redirect.searchParams.set("state", q.state);
  res.redirect(302, redirect.toString());
});

// ── Token endpoint ────────────────────────────────────────────────────────────
// Accepts application/x-www-form-urlencoded (OAuth standard) and application/json.

oauthRouter.post(
  "/oauth/token",
  // Parse form-encoded bodies in addition to the global express.json middleware
  (req: Request, _res: Response, next: () => void) => {
    if (req.is("application/x-www-form-urlencoded")) {
      let raw = "";
      req.on("data", (chunk: Buffer) => { raw += chunk.toString(); });
      req.on("end", () => {
        req.body = Object.fromEntries(new URLSearchParams(raw).entries());
        next();
      });
    } else {
      next();
    }
  },
  (req: Request, res: Response) => {
    const b = req.body as Record<string, string>;
    const { grant_type, code, redirect_uri, code_verifier, client_id, client_secret } = b;

    if (grant_type !== "authorization_code") {
      res.status(400).json({ error: "unsupported_grant_type" });
      return;
    }
    if (!validateClient(client_id, client_secret)) {
      res.status(401).json({ error: "invalid_client" });
      return;
    }

    const pending = pendingCodes.get(code);
    if (!pending || Date.now() > pending.expiresAt) {
      pendingCodes.delete(code);
      res.status(400).json({ error: "invalid_grant", error_description: "Code not found or expired" });
      return;
    }
    if (pending.redirectUri !== redirect_uri) {
      res.status(400).json({ error: "invalid_grant", error_description: "redirect_uri mismatch" });
      return;
    }
    if (!code_verifier) {
      res.status(400).json({ error: "invalid_request", error_description: "code_verifier required" });
      return;
    }

    // Verify PKCE challenge
    const computed =
      pending.codeChallengeMethod === "S256"
        ? crypto.createHash("sha256").update(code_verifier).digest("base64url")
        : code_verifier;
    if (computed !== pending.codeChallenge) {
      res.status(400).json({ error: "invalid_grant", error_description: "PKCE verification failed" });
      return;
    }

    // Single-use: consume the code
    pendingCodes.delete(code);

    // Issue a short-lived JWT signed with the app's JWT_SECRET
    const accessToken = jwt.sign({ sub: "mcp", iss: base(req) }, env.JWT_SECRET, { expiresIn: "1h" });

    res.json({
      access_token: accessToken,
      token_type: "bearer",
      expires_in: 3600,
    });
  },
);
