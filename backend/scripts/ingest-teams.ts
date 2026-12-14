#!/usr/bin/env tsx
/**
 * Ingest Microsoft Teams messages into the VA knowledge base.
 *
 * Usage (from backend/ directory):
 *   node --env-file=../.env --import tsx scripts/ingest-teams.ts [options]
 *
 * Options:
 *   --since <date>          ISO date, default: 90 days ago
 *   --dry-run               Print without writing to DB
 *   --skip-dms              Skip 1:1 direct messages
 *   --skip-channels         Skip all Teams channel messages
 *   --only-channel <name>   Allowlist: only ingest this channel (repeatable)
 *   --skip-channel <name>   Blocklist: skip this channel by name (repeatable)
 *   --min-length <n>        Minimum combined thread length in chars (default: 80)
 *   --delay <ms>            ms between Graph API calls (default: 400)
 *   --ai-filter             Enable Claude Haiku classification for borderline threads (opt-in)
 *
 * Required env:
 *   DATABASE_URL, MCP_USER_EMAIL
 *   MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET, MS_REFRESH_TOKEN
 *
 * Optional env:
 *   AZURE_KEYVAULT_URL      If set, detected credentials are pushed here instead of just redacted
 */

import { PrismaClient } from "@prisma/client";
import { captureEntry } from "../src/modules/entries/entries.service";
import { scanCredentials, pushCredentialsToKeyVault } from "./lib/credential-scanner";
import { classify } from "./lib/ai-classifier";

const prisma = new PrismaClient({ log: ["error"] });

// ── CLI args ─────────────────────────────────────────────────────────────────

const argv = process.argv.slice(2);

function flagValues(flag: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === flag && argv[i + 1]) out.push(argv[++i]);
  }
  return out;
}

function flagValue(flag: string, def?: string): string | undefined {
  const idx = argv.indexOf(flag);
  return idx !== -1 && argv[idx + 1] ? argv[idx + 1] : def;
}

const dryRun = argv.includes("--dry-run");
const skipDms = argv.includes("--skip-dms");
const skipChannels = argv.includes("--skip-channels");
const onlyChannels = new Set(flagValues("--only-channel").map((s) => s.toLowerCase()));
const skipChannelNames = new Set(flagValues("--skip-channel").map((s) => s.toLowerCase()));
const minLength = Number(flagValue("--min-length", "80"));
const delayMs = Number(flagValue("--delay", "400"));
const aiFilter = argv.includes("--ai-filter");
const sinceDate = new Date(flagValue("--since") ?? Date.now() - 90 * 24 * 60 * 60 * 1000);

// ── Env ───────────────────────────────────────────────────────────────────────

const TENANT_ID = process.env["MS_TENANT_ID"]!;
const CLIENT_ID = process.env["MS_CLIENT_ID"]!;
const CLIENT_SECRET = process.env["MS_CLIENT_SECRET"]!;
const REFRESH_TOKEN_INIT = process.env["MS_REFRESH_TOKEN"]!;
const KV_URL = process.env["AZURE_KEYVAULT_URL"];
const MCP_EMAIL = process.env["MCP_USER_EMAIL"]!;

for (const [k, v] of [["MS_TENANT_ID", TENANT_ID], ["MS_CLIENT_ID", CLIENT_ID], ["MS_CLIENT_SECRET", CLIENT_SECRET], ["MS_REFRESH_TOKEN", REFRESH_TOKEN_INIT], ["MCP_USER_EMAIL", MCP_EMAIL]]) {
  if (!v) { console.error(`Missing required env var: ${k}`); process.exit(1); }
}

// ── Token management ─────────────────────────────────────────────────────────

let currentRefreshToken = REFRESH_TOKEN_INIT;
let cachedAccessToken = "";
let tokenExpiry = 0;

async function getAccessToken(): Promise<string> {
  if (cachedAccessToken && Date.now() < tokenExpiry - 60_000) return cachedAccessToken;

  const res = await fetch(`https://login.microsoftonline.com/${TENANT_ID}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      client_id: CLIENT_ID,
      refresh_token: currentRefreshToken,
      scope: "https://graph.microsoft.com/.default offline_access",
    }).toString(),
  });

  const data = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number; error_description?: string };
  if (!data.access_token) throw new Error(`Token refresh failed: ${data.error_description}`);

  cachedAccessToken = data.access_token;
  tokenExpiry = Date.now() + (data.expires_in ?? 3600) * 1000;
  if (data.refresh_token) currentRefreshToken = data.refresh_token;

  return cachedAccessToken;
}

// ── Graph API helpers ─────────────────────────────────────────────────────────

const GRAPH = "https://graph.microsoft.com/v1.0";

async function graphGet<T>(path: string): Promise<T> {
  const token = await getAccessToken();
  const res = await fetch(`${GRAPH}${path}`, {
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
  });
  if (res.status === 429) {
    const retry = Number(res.headers.get("Retry-After") ?? "10");
    console.warn(`  Rate limited — waiting ${retry}s`);
    await sleep(retry * 1000);
    return graphGet<T>(path);
  }
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Graph ${res.status} for ${path}: ${body.slice(0, 200)}`);
  }
  return res.json() as Promise<T>;
}

async function graphPageAll<T>(path: string): Promise<T[]> {
  const items: T[] = [];
  let url: string | null = `${GRAPH}${path}`;
  while (url) {
    const token = await getAccessToken();
    let attempts = 0;
    let res: Response | null = null;
    while (attempts < 4) {
      res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
      if (res.status === 429) {
        const retry = Number(res.headers.get("Retry-After") ?? "10");
        await sleep(retry * 1000);
        attempts = 0;
        continue;
      }
      if (res.status === 504 || res.status === 503 || res.status === 500) {
        attempts++;
        await sleep(attempts * 5000);
        continue;
      }
      break;
    }
    if (!res || !res.ok) break;
    const data = (await res.json()) as { value: T[]; "@odata.nextLink"?: string };
    items.push(...(data.value ?? []));
    url = data["@odata.nextLink"] ?? null;
    if (url) await sleep(delayMs);
  }
  return items;
}

function sleep(ms: number) { return new Promise((r) => setTimeout(r, ms)); }

// ── Types ────────────────────────────────────────────────────────────────────

interface GhMessage {
  id: string;
  replyToId?: string;
  createdDateTime: string;
  lastModifiedDateTime?: string;
  deletedDateTime?: string | null;
  messageType: string; // "message" | "systemEventMessage" | "unknownFutureValue"
  from?: { user?: { displayName?: string; id?: string }; application?: { displayName?: string } };
  body: { contentType: "text" | "html"; content: string };
  attachments?: Array<{ contentType?: string; name?: string }>;
}

interface GhChat {
  id: string;
  chatType: "oneOnOne" | "group" | "meeting";
  topic?: string;
  members?: Array<{ displayName?: string }>;
}

interface GhTeam {
  id: string;
  displayName: string;
}

interface GhChannel {
  id: string;
  displayName: string;
}

// ── Content processing ───────────────────────────────────────────────────────

function stripHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<\/div>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function extractText(msg: GhMessage): string {
  if (!msg.body?.content) return "";
  return msg.body.contentType === "html" ? stripHtml(msg.body.content) : msg.body.content.trim();
}

const NOISE_EXACT = new Set([
  // English
  "call", "ready", "waiting", "done", "hi", "hey", "hello", "morning", "gm",
  "ok", "okay", "sure", "noted", "ack", "yep", "yup", "nope", "yeah", "nah",
  "yes", "no", "brb", "afk", "back", "omw", "otw", "lgtm", "approved",
  "thanks", "thank you", "np", "no problem", "got it", "understood",
  "on call", "in a call", "on a call", "on leave", "wfh", "ooo",
  // Hindi / Hinglish common noise
  "hai", "hain", "nahin", "nahi", "kya", "haan", "ha", "ho gaya",
  "thik hai", "theek hai", "chalao", "chala", "dekho", "bhai", "yaar",
]);

const NOISE_PATTERNS_EXTENDED = [
  /^(good\s+)?(morning|evening|night)[.!]?$/i,
  /^(call|calls?)[.!?]+$/i,
  /^(ready|waiting|done|finished|complete)[.!?]?$/i,
  /^(\d+\s*(min(utes?)?|mts?|hr(s|ours?)?|sec(onds?)?|pm|am))[.!?]?$/i,
  /^(ok|okay|sure|noted|got it|understood|ack)[.!]?$/i,
  /^(yes|no|yeah|nope|yep|nah|yup|haan|nahi)[.!?]?$/i,
  /^(hi|hey|hello|howdy)[.!?]?(\s+\w+)?[.!?]?$/i,
  /^(brb|afk|back|omw|otw)[.!]?$/i,
  /^add\s+(me|me to (the\s+)?call)[.!?]?$/i,
  /^(i.?m|i am|will be)\s+(on\s+)?(leave|wfh|working from home|out of office|ooo|a call)[.!?]?$/i,
  /^(leaving|leaving early|heading out|heading home|signing off|logging off)[.!?]?$/i,
  /^(on leave|taking leave|i have leave|half day)[.!?]?$/i,
  /^(so gaya|so raha|nikal|nikal raha|aata hun|aata hoon)[.!?]?$/i,
  /^[\p{Emoji}\s]+$/u,
  /^(👍|✅|🙏|❌|⚠️|🔥|💯|👌|🤝)+$/,
  /^[?!.]+$/,
];

function isNoise(msg: GhMessage): boolean {
  if (msg.deletedDateTime) return true;
  if (msg.messageType !== "message") return true;
  if (msg.from?.application) return true;
  const text = extractText(msg).trim();
  if (!text) return true;
  if (text.length < 3) return true;
  if (NOISE_EXACT.has(text.toLowerCase())) return true;
  if (NOISE_PATTERNS_EXTENDED.some((p) => p.test(text))) return true;
  return false;
}

// Time-window grouping for chats (DMs have no thread structure)
function groupByTimeWindow(messages: GhMessage[], windowHours = 3): Thread[] {
  const substantive = messages.filter((m) => !isNoise(m));
  if (substantive.length === 0) return [];

  const sorted = [...substantive].sort(
    (a, b) => new Date(a.createdDateTime).getTime() - new Date(b.createdDateTime).getTime()
  );

  const conversations: GhMessage[][] = [];
  let current: GhMessage[] = [sorted[0]];

  for (let i = 1; i < sorted.length; i++) {
    const gap = new Date(sorted[i].createdDateTime).getTime() - new Date(sorted[i - 1].createdDateTime).getTime();
    if (gap > windowHours * 60 * 60 * 1000) {
      conversations.push(current);
      current = [];
    }
    current.push(sorted[i]);
  }
  conversations.push(current);

  return conversations.map((msgs) => ({
    rootId: msgs[0].id,
    root: msgs[0],
    replies: msgs.slice(1),
  }));
}

// Personal content heuristics — only applied to 1:1 chats
const PERSONAL_PATTERNS = [
  /\b(salary|compensation|bonus|raise|payslip|paycheck|increment)\b/i,
  /\b(performance review|appraisal|PIP|termination|resignation|fired|quit)\b/i,
  /\b(doctor|hospital|surgery|diagnosis|prescription|sick leave|medical leave)\b/i,
  /\b(therapy|therapist|mental health|depression|anxiety disorder)\b/i,
  /\b(pregnant|pregnancy|maternity|paternity|baby shower)\b/i,
];

// Work/technical keywords that override personal filter in 1:1 chats
const WORK_PATTERNS = [
  /\b(deploy|deployment|bug|issue|ticket|PR|pull request|merge|release|hotfix)\b/i,
  /\b(client|customer|account|payment|transaction|trade|position|margin)\b/i,
  /\b(incident|outage|downtime|alert|monitor|dashboard|metrics|logs)\b/i,
  /\b(API|server|database|service|pod|container|pipeline|CI|CD)\b/i,
  /\b(meeting|call|standup|sprint|milestone|deadline|delivery)\b/i,
];

function isPersonal(text: string): boolean {
  const hasPersonal = PERSONAL_PATTERNS.some((p) => p.test(text));
  if (!hasPersonal) return false;
  const hasWork = WORK_PATTERNS.some((p) => p.test(text));
  return !hasWork;
}

// ── Thread collapsing ────────────────────────────────────────────────────────

interface Thread {
  rootId: string;
  root: GhMessage;
  replies: GhMessage[];
}

function collapseThreads(messages: GhMessage[]): Thread[] {
  const byId = new Map(messages.map((m) => [m.id, m]));
  const threads = new Map<string, Thread>();

  for (const msg of messages) {
    const rootId = msg.replyToId ?? msg.id;
    if (!threads.has(rootId)) {
      const root = byId.get(rootId) ?? msg;
      threads.set(rootId, { rootId, root, replies: [] });
    }
    if (msg.id !== rootId) threads.get(rootId)!.replies.push(msg);
  }

  return [...threads.values()].sort(
    (a, b) => new Date(a.root.createdDateTime).getTime() - new Date(b.root.createdDateTime).getTime()
  );
}

function formatThread(thread: Thread, context: string): { text: string; date: string } {
  const allMsgs = [thread.root, ...thread.replies].sort(
    (a, b) => new Date(a.createdDateTime).getTime() - new Date(b.createdDateTime).getTime()
  );

  const lines = [`[${context}]`, `Thread on ${new Date(thread.root.createdDateTime).toISOString().slice(0, 16).replace("T", " ")} UTC`, ""];

  for (const msg of allMsgs) {
    const sender = msg.from?.user?.displayName ?? msg.from?.application?.displayName ?? "Unknown";
    const text = extractText(msg);
    if (text) lines.push(`${sender}: ${text}`);
  }

  return { text: lines.join("\n"), date: thread.root.createdDateTime };
}

// ── Dedup ────────────────────────────────────────────────────────────────────

async function fetchKnownMessageIds(userId: string): Promise<Set<string>> {
  const existing = await prisma.entry.findMany({
    where: { userId, tags: { has: "teams" } },
    select: { metadata: true },
  });
  const set = new Set<string>();
  for (const e of existing) {
    const m = e.metadata as Record<string, unknown> | null;
    if (!m) continue;
    // Legacy: single threadId
    if (typeof m["threadId"] === "string") set.add(m["threadId"]);
    // New: all message IDs in the window stored as array
    if (Array.isArray(m["messageIds"])) {
      for (const id of m["messageIds"]) if (typeof id === "string") set.add(id);
    }
  }
  return set;
}

// ── Credential handling ───────────────────────────────────────────────────────

async function sanitizeText(text: string, contextLabel: string): Promise<string> {
  const { redactedText, credentials } = scanCredentials(text);
  if (credentials.length === 0) return text;

  console.warn(`\n  ⚠ Found ${credentials.length} credential(s) in "${contextLabel}" — redacting`);

  if (KV_URL && TENANT_ID && CLIENT_ID && CLIENT_SECRET) {
    try {
      const kvRefs = await pushCredentialsToKeyVault(credentials, KV_URL, TENANT_ID, CLIENT_ID, CLIENT_SECRET, contextLabel);
      let result = redactedText;
      for (const [placeholder, ref] of kvRefs) result = result.replace(placeholder, ref);
      return result;
    } catch (err) {
      console.warn(`  KV push failed: ${(err as Error).message} — keeping redacted placeholders`);
    }
  }

  return redactedText;
}

// ── Ingest helpers ────────────────────────────────────────────────────────────

async function ingestThread(
  thread: Thread,
  context: string,
  tags: string[],
  metadata: Record<string, unknown>,
  userId: string,
  knownIds: Set<string>,
): Promise<boolean> {
  const allMsgs = [thread.root, ...thread.replies];
  const allIds = allMsgs.map((m) => m.id);
  // Skip if any message in this window was already ingested (handles regrouping across runs)
  if (allIds.some((id) => knownIds.has(id))) return false;

  const nonNoise = allMsgs.filter((m) => !isNoise(m));
  if (nonNoise.length === 0) return false;

  const { text, date } = formatThread(thread, context);
  if (text.length < minLength) return false;

  // Layer 4 — AI filter (opt-in)
  if (aiFilter) {
    try {
      const { decision, reason } = await classify(text, "teams");
      if (decision === "SKIP") {
        if (dryRun) console.log(`  [skip:ai] ${reason}`);
        return false;
      }
    } catch (err) {
      console.warn(`  AI classify failed: ${(err as Error).message} — keeping thread`);
    }
  }

  const sanitized = await sanitizeText(text, context);

  const title = (() => {
    const firstLine = extractText(thread.root).split("\n")[0]?.slice(0, 100) ?? "";
    return firstLine || context;
  })();

  if (dryRun) {
    console.log(`  [dry] ${title.slice(0, 80)}`);
    for (const id of allIds) knownIds.add(id);
    return true;
  }

  await captureEntry({
    text: sanitized,
    title,
    source: "API",
    tags,
    metadata: { ...metadata, threadId: thread.rootId, messageIds: allIds, messageDate: date },
    userId,
    createdAt: new Date(date),
  });

  for (const id of allIds) knownIds.add(id);
  process.stdout.write(".");
  return true;
}

// ── Channel ingestion ─────────────────────────────────────────────────────────

async function ingestTeamChannels(userId: string, knownIds: Set<string>): Promise<number> {
  let total = 0;

  const teams = await graphPageAll<GhTeam>("/me/joinedTeams");
  console.log(`\nTeams: found ${teams.length} teams`);

  for (const team of teams) {
    const channels = await graphPageAll<GhChannel>(`/teams/${team.id}/channels`);
    await sleep(delayMs);

    for (const channel of channels) {
      const channelLower = channel.displayName.toLowerCase();

      if (onlyChannels.size > 0 && !onlyChannels.has(channelLower)) continue;
      if (skipChannelNames.has(channelLower)) continue;

      console.log(`\n  ${team.displayName} > ${channel.displayName}`);

      let messages: GhMessage[] = [];
      try {
        messages = await graphPageAll<GhMessage>(
          `/teams/${team.id}/channels/${channel.id}/messages?$filter=lastModifiedDateTime gt ${sinceDate.toISOString()}&$top=50`
        );

        // Fetch replies for each root message
        const roots = messages.filter((m) => !m.replyToId);
        for (const root of roots) {
          try {
            const replies = await graphPageAll<GhMessage>(
              `/teams/${team.id}/channels/${channel.id}/messages/${root.id}/replies`
            );
            messages.push(...replies);
            await sleep(delayMs);
          } catch { /* some messages have no replies endpoint */ }
        }
      } catch (err) {
        console.warn(`    [skip] ${(err as Error).message.slice(0, 100)}`);
        continue;
      }

      const threads = collapseThreads(messages);
      let ingested = 0;

      for (const thread of threads) {
        const ok = await ingestThread(
          thread,
          `${team.displayName} > ${channel.displayName}`,
          ["teams", "channel", team.displayName.toLowerCase(), channel.displayName.toLowerCase()],
          { teamId: team.id, teamName: team.displayName, channelId: channel.id, channelName: channel.displayName },
          userId,
          knownIds,
        );
        if (ok) ingested++;
        await sleep(delayMs);
      }

      console.log(`\n    ${ingested} threads ingested`);
      total += ingested;
      await sleep(delayMs);
    }
  }

  return total;
}

// ── Chat allowlist ────────────────────────────────────────────────────────────
// Only these named group chats are ingested. 1:1 DMs and meeting chats are
// skipped entirely (meeting transcripts are handled by ingest-meeting-transcripts.ts).

const CHAT_ALLOWLIST = [
  "GOM/Investec Web/API dev",
  "Investec / Tradesocio Support Chat",
  "Investec - Bongani",
  "Innovation Lab",
  "INV / TS Production FIX",
  "Fynxt X Tradesocio - Integration",
  "MT5 Feeder Dev Grp",
  "GO / Tradesocio",
  "8540605 Eric koh service group",
];

function chatAllowed(topic: string | undefined): boolean {
  if (!topic) return false;
  const t = topic.trim().toLowerCase();
  return CHAT_ALLOWLIST.some((name) => t === name.toLowerCase());
}

// ── Chat ingestion (group only, allowlisted) ──────────────────────────────────

async function ingestChats(userId: string, knownIds: Set<string>): Promise<number> {
  let total = 0;

  const chats = await graphPageAll<GhChat>(
    `/me/chats?$expand=members&$filter=lastMessageDateTime gt ${sinceDate.toISOString()}&$orderby=lastMessageDateTime desc`
  );
  const groupChats = chats.filter((c) => c.chatType === "group");
  const allowed = groupChats.filter((c) => chatAllowed(c.topic));
  console.log(`\nChats: ${chats.length} recently active → ${groupChats.length} group → ${allowed.length} allowlisted`);

  for (const chat of allowed) {
    const chatLabel = chat.topic!;

    let messages: GhMessage[] = [];
    try {
      messages = await graphPageAll<GhMessage>(
        `/me/chats/${chat.id}/messages?$filter=lastModifiedDateTime gt ${sinceDate.toISOString()}&$top=50`
      );
    } catch (err) {
      console.warn(`  [skip] ${chatLabel}: ${(err as Error).message.slice(0, 100)}`);
      await sleep(delayMs);
      continue;
    }

    const threads = groupByTimeWindow(messages);
    let ingested = 0;

    for (const thread of threads) {
      const ok = await ingestThread(
        thread,
        `Group chat: ${chatLabel}`,
        ["teams", "group-chat"],
        { chatId: chat.id, chatType: chat.chatType, chatLabel },
        userId,
        knownIds,
      );
      if (ok) ingested++;
      await sleep(delayMs);
    }

    if (ingested > 0) console.log(`  ${chatLabel}: ${ingested} threads`);
    total += ingested;
    await sleep(delayMs);
  }

  return total;
}

// ── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const user = await prisma.user.findUnique({ where: { email: MCP_EMAIL } });
  if (!user) { console.error(`No user found with email ${MCP_EMAIL}`); process.exit(1); }

  console.log(`Bot user: ${user.email}`);
  console.log(`Since: ${sinceDate.toISOString().slice(0, 10)}`);
  console.log(`Dry run: ${dryRun}`);
  console.log(`Skip DMs: ${skipDms} | Skip channels: ${skipChannels}`);
  console.log(`AI filter: ${aiFilter}`);
  if (KV_URL) console.log(`Key Vault: ${KV_URL}`);

  // Verify token works
  const me = await graphGet<{ displayName?: string; mail?: string }>("/me");
  console.log(`\nAuthenticated as: ${me.displayName} (${me.mail})`);

  const knownIds = await fetchKnownMessageIds(user.id);
  console.log(`Already ingested: ${knownIds.size} threads`);

  let total = 0;

  if (!skipChannels) total += await ingestTeamChannels(user.id, knownIds);
  if (!skipDms) total += await ingestChats(user.id, knownIds);

  console.log(`\n${"═".repeat(50)}`);
  console.log(`Done. ${total} threads ingested.`);

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error(err);
  prisma.$disconnect().finally(() => process.exit(1));
});
