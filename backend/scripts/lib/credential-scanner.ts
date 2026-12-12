/**
 * Scans text for credential patterns, redacts them, and optionally pushes to Azure Key Vault.
 *
 * When AZURE_KEYVAULT_URL + MS_TENANT_ID + MS_CLIENT_ID + MS_CLIENT_SECRET are all set,
 * detected values are stored in KV and replaced with a [CREDENTIAL: kv://...] reference.
 * Otherwise they are simply redacted with [REDACTED:<type>].
 */

export interface CredentialMatch {
  type: string;
  value: string;
  placeholder: string;
}

export interface ScanResult {
  redactedText: string;
  credentials: CredentialMatch[];
}

const PATTERNS: Array<{ name: string; regex: RegExp; valueGroup?: number }> = [
  { name: "password",          regex: /\b(?:password|passwd|pwd)\s*[:=]\s*["']?(\S{6,})["']?/gi,            valueGroup: 1 },
  { name: "api_key",           regex: /\b(?:api[_-]?key|apikey)\s*[:=]\s*["']?([A-Za-z0-9\-_]{16,})["']?/gi, valueGroup: 1 },
  { name: "secret",            regex: /\b(?:client_secret|app_secret|secret)\s*[:=]\s*["']?([A-Za-z0-9\-_+/]{16,})["']?/gi, valueGroup: 1 },
  { name: "token",             regex: /\b(?:access_token|auth_token|bearer_token|token)\s*[:=]\s*["']?([A-Za-z0-9\-_.+/]{20,})["']?/gi, valueGroup: 1 },
  { name: "aws_access_key",    regex: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: "private_key",       regex: /-----BEGIN [A-Z ]+PRIVATE KEY-----[\s\S]+?-----END [A-Z ]+PRIVATE KEY-----/g },
  { name: "connection_string", regex: /(?:Server|Data Source)=[^;]+;[^;]*(?:Password|Pwd)=([^;]+)/gi,       valueGroup: 1 },
  { name: "mongodb_uri",       regex: /mongodb(?:\+srv)?:\/\/[^:]+:[^@\s]+@[^\s]+/gi },
  { name: "bearer",            regex: /Bearer\s+([A-Za-z0-9\-_+/]{20,}\.[A-Za-z0-9\-_+/]{20,})/g,          valueGroup: 1 },
  { name: "jwt",               regex: /eyJ[A-Za-z0-9\-_]+\.eyJ[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_.+/]*/g },
];

export function scanCredentials(text: string): ScanResult {
  let redactedText = text;
  const credentials: CredentialMatch[] = [];

  for (const { name, regex } of PATTERNS) {
    regex.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(text)) !== null) {
      const value = match[0];
      const placeholder = `[REDACTED:${name}]`;
      credentials.push({ type: name, value, placeholder });
      redactedText = redactedText.replace(value, placeholder);
    }
    regex.lastIndex = 0;
  }

  return { redactedText, credentials };
}

// ── Azure Key Vault push (optional) ─────────────────────────────────────────

async function getKvToken(tenantId: string, clientId: string, clientSecret: string): Promise<string> {
  const res = await fetch(`https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: clientId,
      client_secret: clientSecret,
      scope: "https://vault.azure.net/.default",
    }).toString(),
  });
  const data = (await res.json()) as { access_token?: string; error_description?: string };
  if (!res.ok || !data.access_token) throw new Error(`KV token error: ${data.error_description}`);
  return data.access_token;
}

export async function pushCredentialsToKeyVault(
  credentials: CredentialMatch[],
  vaultUrl: string,
  tenantId: string,
  clientId: string,
  clientSecret: string,
  contextLabel: string,
): Promise<Map<string, string>> {
  const kvToken = await getKvToken(tenantId, clientId, clientSecret);
  const kvRefs = new Map<string, string>();

  for (let i = 0; i < credentials.length; i++) {
    const cred = credentials[i];
    const secretName = `teams-${slugify(contextLabel)}-${cred.type}-${i}`;
    const url = `${vaultUrl}/secrets/${secretName}?api-version=7.4`;
    const res = await fetch(url, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${kvToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ value: cred.value, attributes: { enabled: true } }),
    });
    if (res.ok) {
      const ref = `kv://${secretName}`;
      kvRefs.set(cred.placeholder, `[CREDENTIAL stored in Key Vault: ${ref}]`);
    } else {
      console.warn(`  KV push failed for ${secretName}: ${res.status}`);
    }
  }

  return kvRefs;
}

function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40);
}
