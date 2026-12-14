/**
 * Lightweight Teams notification via Microsoft Graph.
 * Sends a 1:1 chat message from the bot/service account to a given user.
 * Uses the same OAuth refresh-token flow as ingest-teams.
 */

const TENANT_ID     = process.env["MS_TENANT_ID"];
const CLIENT_ID     = process.env["MS_CLIENT_ID"];
const CLIENT_SECRET = process.env["MS_CLIENT_SECRET"];
const REFRESH_TOKEN = process.env["MS_REFRESH_TOKEN"];

let cachedToken = "";
let tokenExpiry = 0;
let currentRefresh = REFRESH_TOKEN ?? "";

async function getToken(): Promise<string | null> {
  if (!TENANT_ID || !CLIENT_ID || !currentRefresh) return null;
  if (cachedToken && Date.now() < tokenExpiry - 60_000) return cachedToken;

  // Public client app — do NOT send client_secret (causes AADSTS700025)
  const params: Record<string, string> = {
    grant_type: "refresh_token",
    client_id: CLIENT_ID,
    refresh_token: currentRefresh,
    scope: "https://graph.microsoft.com/.default offline_access",
  };

  const res = await fetch(`https://login.microsoftonline.com/${TENANT_ID}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
  });
  const data = await res.json() as { access_token?: string; refresh_token?: string; expires_in?: number };
  if (!data.access_token) return null;
  cachedToken = data.access_token;
  tokenExpiry = Date.now() + (data.expires_in ?? 3600) * 1000;
  if (data.refresh_token) currentRefresh = data.refresh_token;
  return cachedToken;
}

async function graphPost(path: string, body: unknown, token: string) {
  const res = await fetch(`https://graph.microsoft.com/v1.0${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Graph POST ${path} failed ${res.status}: ${err}`);
  }
  return res.json();
}

async function graphGet<T>(path: string, token: string): Promise<T> {
  const res = await fetch(`https://graph.microsoft.com/v1.0${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`Graph GET ${path} failed ${res.status}`);
  return res.json() as Promise<T>;
}

/** Send a plain-text Teams message to a user by their email address. */
export async function sendTeamsMessage(toEmail: string, text: string): Promise<void> {
  const token = await getToken();
  if (!token) {
    console.warn("[teams-notify] Teams credentials not configured — skipping notification");
    return;
  }

  // Find or create a 1:1 chat with the target user
  const me = await graphGet<{ id: string }>("/me", token);
  const target = await graphGet<{ id: string }>(`/users/${encodeURIComponent(toEmail)}`, token);

  const chat = await graphPost("/chats", {
    chatType: "oneOnOne",
    members: [
      { "@odata.type": "#microsoft.graph.aadUserConversationMember", roles: ["owner"], "user@odata.bind": `https://graph.microsoft.com/v1.0/users('${me.id}')` },
      { "@odata.type": "#microsoft.graph.aadUserConversationMember", roles: ["owner"], "user@odata.bind": `https://graph.microsoft.com/v1.0/users('${target.id}')` },
    ],
  }, token) as { id: string };

  await graphPost(`/chats/${chat.id}/messages`, {
    body: { contentType: "text", content: text },
  }, token);
}
