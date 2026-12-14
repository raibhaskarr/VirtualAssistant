#!/usr/bin/env tsx
// Quick diagnostic: test each Graph API step and print full responses

async function main() {
  const TENANT_ID     = process.env["MS_TENANT_ID"]!;
  const CLIENT_ID     = process.env["MS_CLIENT_ID"]!;
  const CLIENT_SECRET = process.env["MS_CLIENT_SECRET"]!;
  const REFRESH_TOKEN = process.env["MS_REFRESH_TOKEN"]!;
  const TARGET_EMAIL  = process.argv[2] ?? "bhaskar@tradesocio.com";

  const tokenRes = await fetch(`https://login.microsoftonline.com/${TENANT_ID}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", client_id: CLIENT_ID, refresh_token: REFRESH_TOKEN, scope: "https://graph.microsoft.com/.default offline_access" }).toString(),
  });
  const tokenData = await tokenRes.json() as Record<string, unknown>;
  if (!tokenData["access_token"]) { console.error("Token failed:", JSON.stringify(tokenData)); process.exit(1); }
  const token = tokenData["access_token"] as string;
  console.log("✓ Token acquired");

  async function gget(path: string) {
    const r = await fetch(`https://graph.microsoft.com/v1.0${path}`, { headers: { Authorization: `Bearer ${token}` } });
    const j = await r.json() as Record<string, unknown>;
    return { status: r.status, body: j };
  }
  async function gpost(path: string, body: unknown) {
    const r = await fetch(`https://graph.microsoft.com/v1.0${path}`, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const j = await r.json() as Record<string, unknown>;
    return { status: r.status, body: j };
  }

  const me = await gget("/me");
  const meUpn = (me.body["userPrincipalName"] as string) ?? (me.body["mail"] as string);
  console.log(`✓ /me: ${me.status} — ${me.body["displayName"]} (${meUpn})`);

  const chat = await gpost("/chats", {
    chatType: "oneOnOne",
    members: [
      { "@odata.type": "#microsoft.graph.aadUserConversationMember", roles: ["owner"], "user@odata.bind": `https://graph.microsoft.com/v1.0/users('${meUpn}')` },
      { "@odata.type": "#microsoft.graph.aadUserConversationMember", roles: ["owner"], "user@odata.bind": `https://graph.microsoft.com/v1.0/users('${TARGET_EMAIL}')` },
    ],
  });
  console.log(`✓ POST /chats: ${chat.status} — ${JSON.stringify(chat.body).slice(0, 300)}`);

  if (!chat.body["id"]) { console.error("No chat ID — stopping. Full response above."); process.exit(1); }

  const msg = await gpost(`/chats/${chat.body["id"]}/messages`, {
    body: { contentType: "text", content: "VA test: Teams notifications diagnostic" },
  });
  console.log(`✓ POST /chats/.../messages: ${msg.status} — ${JSON.stringify(msg.body).slice(0, 300)}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
