import { prisma } from "../config/prisma";

interface TokenCache {
  token: string;
  expiresAt: Date;
}

let _cache: TokenCache | null = null;

// Re-read from DB when less than 10 min remain on the cached token.
const REFRESH_THRESHOLD_MS = 10 * 60 * 1000;

/**
 * Returns the current Anthropic Bearer token, refreshing the in-memory cache
 * from DB when the token is within 10 min of expiry.  Falls back to
 * process.env.ANTHROPIC_API_KEY (set at startup from .env) when the DB row
 * doesn't exist yet (e.g. very first deploy before the timer has fired).
 */
export async function getAnthropicToken(): Promise<string | null> {
  const now = Date.now();

  if (_cache && _cache.expiresAt.getTime() - now > REFRESH_THRESHOLD_MS) {
    return _cache.token;
  }

  const row = await prisma.systemSetting
    .findUnique({ where: { key: "anthropic_credentials" } })
    .catch(() => null);

  if (row) {
    try {
      const parsed = JSON.parse(row.value) as { token: string; expiresAt: string };
      const expiresAt = new Date(parsed.expiresAt);
      if (expiresAt.getTime() > now) {
        _cache = { token: parsed.token, expiresAt };
        return _cache.token;
      }
      // DB token already expired — fall through to env fallback
    } catch {
      // malformed JSON in DB — fall through
    }
  }

  return process.env["ANTHROPIC_API_KEY"] ?? null;
}
