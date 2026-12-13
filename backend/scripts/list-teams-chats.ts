#!/usr/bin/env tsx
/**
 * Lists all Teams chats grouped by type so you can decide which to ingest.
 * Run: node --env-file=../.env --import tsx scripts/list-teams-chats.ts
 */

const TENANT_ID = process.env["MS_TENANT_ID"]!;
const CLIENT_ID = process.env["MS_CLIENT_ID"]!;
const REFRESH_TOKEN = process.env["MS_REFRESH_TOKEN"]!;
const GRAPH = "https://graph.microsoft.com/v1.0";

async function getToken(): Promise<string> {
  const res = await fetch(`https://login.microsoftonline.com/${TENANT_ID}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      client_id: CLIENT_ID,
      refresh_token: REFRESH_TOKEN,
      scope: "https://graph.microsoft.com/.default offline_access",
    }).toString(),
  });
  const d = await res.json() as { access_token?: string; error_description?: string };
  if (!d.access_token) throw new Error(d.error_description);
  return d.access_token;
}

async function graphPageAll<T>(token: string, path: string): Promise<T[]> {
  const items: T[] = [];
  let url: string | null = `${GRAPH}${path}`;
  while (url) {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) { console.warn(`  ${res.status}: ${(await res.text()).slice(0, 100)}`); break; }
    const data = await res.json() as { value: T[]; "@odata.nextLink"?: string };
    items.push(...(data.value ?? []));
    url = data["@odata.nextLink"] ?? null;
  }
  return items;
}

interface Chat {
  id: string;
  chatType: "oneOnOne" | "group" | "meeting";
  topic?: string;
  lastMessagePreview?: { createdDateTime?: string };
  members?: Array<{ displayName?: string }>;
}

async function main() {
  const token = await getToken();

  const chats = await graphPageAll<Chat>(token,
    "/me/chats?$select=id,chatType,topic,lastMessagePreview&$expand=members&$top=50"
  );

  const byType = { meeting: [] as Chat[], group: [] as Chat[], oneOnOne: [] as Chat[] };
  for (const c of chats) byType[c.chatType]?.push(c);

  console.log(`\n══ MEETING CHATS (${byType.meeting.length}) ══`);
  for (const c of byType.meeting) {
    const date = c.lastMessagePreview?.createdDateTime?.slice(0, 10) ?? "?";
    const members = c.members?.map(m => m.displayName).filter(Boolean).join(", ") ?? "";
    console.log(`  [${date}] ${c.topic ?? "(no topic)"} — ${members.slice(0, 80)}`);
  }

  console.log(`\n══ GROUP CHATS (${byType.group.length}) ══`);
  for (const c of byType.group) {
    const date = c.lastMessagePreview?.createdDateTime?.slice(0, 10) ?? "?";
    const members = c.members?.map(m => m.displayName).filter(Boolean).join(", ") ?? "";
    console.log(`  [${date}] ${c.topic ?? "(no topic)"} — ${members.slice(0, 80)}`);
  }

  console.log(`\n══ 1:1 DMs (${byType.oneOnOne.length}) — skipping details ══`);
  console.log(`  (use --skip-dms to exclude all, or allowlist specific group chats)\n`);
}

main().catch(e => { console.error(e.message); process.exit(1); });
