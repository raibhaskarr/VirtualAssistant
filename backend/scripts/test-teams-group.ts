#!/usr/bin/env tsx
// Find Innovation Lab chat ID and members, then send a @mention message

async function main() {
  const TENANT_ID     = process.env["MS_TENANT_ID"]!;
  const CLIENT_ID     = process.env["MS_CLIENT_ID"]!;
  const REFRESH_TOKEN = process.env["MS_REFRESH_TOKEN"]!;
  const TARGET_EMAIL  = process.argv[2] ?? "namo@tradesocio.com";
  const CHAT_NAME     = process.argv[3] ?? "Innovation Lab";

  const tokenRes = await fetch(`https://login.microsoftonline.com/${TENANT_ID}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", client_id: CLIENT_ID, refresh_token: REFRESH_TOKEN, scope: "https://graph.microsoft.com/.default offline_access" }).toString(),
  });
  const tokenData = await tokenRes.json() as Record<string, unknown>;
  if (!tokenData["access_token"]) { console.error("Token failed:", JSON.stringify(tokenData)); process.exit(1); }
  const token = tokenData["access_token"] as string;
  console.log("✓ Token acquired");

  async function gget<T>(path: string): Promise<{ status: number; body: T }> {
    const r = await fetch(`https://graph.microsoft.com/v1.0${path}`, { headers: { Authorization: `Bearer ${token}` } });
    return { status: r.status, body: await r.json() as T };
  }
  async function gpost(path: string, body: unknown) {
    const r = await fetch(`https://graph.microsoft.com/v1.0${path}`, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: r.status, body: await r.json() as Record<string, unknown> };
  }
  async function pageAll<T>(path: string): Promise<T[]> {
    const items: T[] = [];
    let url: string | null = `https://graph.microsoft.com/v1.0${path}`;
    while (url) {
      const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
      const d = await r.json() as { value: T[]; "@odata.nextLink"?: string };
      items.push(...(d.value ?? []));
      url = d["@odata.nextLink"] ?? null;
    }
    return items;
  }

  // Find the Innovation Lab chat
  interface Chat { id: string; chatType: string; topic?: string }
  const chats = await pageAll<Chat>("/me/chats?$filter=chatType eq 'group'&$top=50");
  const chat = chats.find((c) => c.topic?.toLowerCase() === CHAT_NAME.toLowerCase());
  if (!chat) { console.error(`Chat "${CHAT_NAME}" not found among ${chats.length} group chats`); process.exit(1); }
  console.log(`✓ Found chat: "${chat.topic}" (${chat.id})`);

  // Get members to find the target user's AAD ID
  interface Member { id: string; displayName?: string; email?: string; userId?: string }
  const members = await pageAll<Member>(`/chats/${chat.id}/members`);
  console.log(`✓ Members (${members.length}):`, members.map((m) => `${m.displayName} <${m.email}>`).join(", "));

  const target = members.find((m) => m.email?.toLowerCase() === TARGET_EMAIL.toLowerCase());
  if (!target) { console.error(`"${TARGET_EMAIL}" not found in chat members`); process.exit(1); }
  console.log(`✓ Target: ${target.displayName} (userId: ${target.userId ?? target.id})`);

  // Send @mention message
  const aadUserId = target.userId ?? target.id;
  const displayName = target.displayName ?? TARGET_EMAIL;

  const msg = await gpost(`/chats/${chat.id}/messages`, {
    body: {
      contentType: "html",
      content: `<at id="0">${displayName}</at> — VA test: ticket assignment notification from virtualAssistant`,
    },
    mentions: [{
      id: 0,
      mentionText: displayName,
      mentioned: {
        user: { displayName, id: aadUserId, userIdentityType: "aadUser" },
      },
    }],
  });
  console.log(`✓ Message sent: ${msg.status} — ${JSON.stringify(msg.body).slice(0, 200)}`);

  // Print the chat ID to store in env
  console.log(`\nAdd to .env: MS_INNOVATION_LAB_CHAT_ID=${chat.id}`);
}

main().catch((e) => { console.error(e.message); process.exit(1); });
