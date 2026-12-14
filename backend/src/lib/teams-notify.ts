/**
 * Teams notifications via Microsoft Graph.
 * Posts to the Innovation Lab group chat with @mention to the assignee.
 * Falls back to 1:1 DM if the user is not in the group chat.
 */

const TENANT_ID       = process.env["MS_TENANT_ID"];
const CLIENT_ID       = process.env["MS_CLIENT_ID"];
const REFRESH_TOKEN   = process.env["MS_REFRESH_TOKEN"];
const GROUP_CHAT_ID   = process.env["MS_INNOVATION_LAB_CHAT_ID"];

let cachedToken = "";
let tokenExpiry = 0;
let currentRefresh = REFRESH_TOKEN ?? "";

// Cache group chat members for the lifetime of the process
let cachedMembers: { id: string; userId: string; displayName: string; email: string }[] | null = null;

async function getToken(): Promise<string | null> {
  if (!TENANT_ID || !CLIENT_ID || !currentRefresh) return null;
  if (cachedToken && Date.now() < tokenExpiry - 60_000) return cachedToken;

  const res = await fetch(`https://login.microsoftonline.com/${TENANT_ID}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      client_id: CLIENT_ID,
      refresh_token: currentRefresh,
      scope: "https://graph.microsoft.com/.default offline_access",
    }).toString(),
  });
  const data = await res.json() as { access_token?: string; refresh_token?: string; expires_in?: number };
  if (!data.access_token) return null;
  cachedToken = data.access_token;
  tokenExpiry = Date.now() + (data.expires_in ?? 3600) * 1000;
  if (data.refresh_token) currentRefresh = data.refresh_token;
  return cachedToken;
}

async function graphGet<T>(path: string, token: string): Promise<T> {
  const res = await fetch(`https://graph.microsoft.com/v1.0${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`Graph GET ${path} failed ${res.status}`);
  return res.json() as Promise<T>;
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

async function getGroupChatMembers(token: string) {
  if (cachedMembers) return cachedMembers;
  if (!GROUP_CHAT_ID) return [];

  const data = await graphGet<{ value: { id: string; userId?: string; displayName?: string; email?: string }[] }>(
    `/chats/${GROUP_CHAT_ID}/members`, token
  );
  cachedMembers = (data.value ?? []).map((m) => ({
    id: m.id ?? "",
    userId: m.userId ?? m.id ?? "",
    displayName: m.displayName ?? "",
    email: (m.email ?? "").toLowerCase(),
  }));
  return cachedMembers;
}

/**
 * Send a ticket assignment notification.
 * Posts to Innovation Lab with @mention if the user is a member,
 * otherwise falls back to a 1:1 DM.
 */
export async function sendTeamsMessage(toEmail: string, text: string): Promise<void> {
  const token = await getToken();
  if (!token) {
    console.warn("[teams-notify] Teams credentials not configured — skipping notification");
    return;
  }

  // Try group chat @mention first
  if (GROUP_CHAT_ID) {
    try {
      const members = await getGroupChatMembers(token);
      const member = members.find((m) => m.email === toEmail.toLowerCase());

      if (member) {
        await graphPost(`/chats/${GROUP_CHAT_ID}/messages`, {
          body: {
            contentType: "html",
            content: `<at id="0">${member.displayName}</at> ${text}`,
          },
          mentions: [{
            id: 0,
            mentionText: member.displayName,
            mentioned: {
              user: { displayName: member.displayName, id: member.userId, userIdentityType: "aadUser" },
            },
          }],
        }, token);
        return;
      }
    } catch (err) {
      console.warn(`[teams-notify] Group chat post failed, falling back to DM: ${(err as Error).message}`);
    }
  }

  // Fallback: 1:1 DM
  const me = await graphGet<{ userPrincipalName: string }>("/me", token);
  const chat = await graphPost("/chats", {
    chatType: "oneOnOne",
    members: [
      { "@odata.type": "#microsoft.graph.aadUserConversationMember", roles: ["owner"], "user@odata.bind": `https://graph.microsoft.com/v1.0/users('${me.userPrincipalName}')` },
      { "@odata.type": "#microsoft.graph.aadUserConversationMember", roles: ["owner"], "user@odata.bind": `https://graph.microsoft.com/v1.0/users('${toEmail}')` },
    ],
  }, token) as { id: string };

  await graphPost(`/chats/${chat.id}/messages`, {
    body: { contentType: "text", content: text },
  }, token);
}
