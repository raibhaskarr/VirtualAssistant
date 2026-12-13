#!/usr/bin/env tsx
/**
 * Ingest Microsoft Outlook emails into the VA knowledge base.
 * Threads (conversations) are collapsed into single entries.
 *
 * Usage (from backend/ directory):
 *   node --env-file=../.env --import tsx scripts/ingest-email.ts [options]
 *
 * Options:
 *   --since <date>           ISO date, default: 90 days ago
 *   --folder <name>          Folder to ingest: inbox (default), sentitems, or a folder name
 *   --ai-filter              Enable Claude Haiku classification for borderline emails (opt-in)
 *   --dry-run                Print without writing to DB
 *   --delay <ms>             ms between Graph API calls (default: 400)
 *
 * Required env:
 *   DATABASE_URL, MCP_USER_EMAIL
 *   MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET, MS_REFRESH_TOKEN
 *
 * Optional env:
 *   INTERNAL_EMAIL_DOMAINS   Comma-separated domains always kept (default: tradesocio.com)
 */

import { PrismaClient } from "@prisma/client";
import { captureEntry } from "../src/modules/entries/entries.service";
import { scanCredentials, pushCredentialsToKeyVault } from "./lib/credential-scanner";
import { filterEmail, stripHtml, type EmailMessage } from "./lib/email-filter";

const prisma = new PrismaClient({ log: ["error"] });

// ── CLI args ──────────────────────────────────────────────────────────────────

const argv = process.argv.slice(2);
function flagValue(flag: string, def?: string) {
  const idx = argv.indexOf(flag);
  return idx !== -1 && argv[idx + 1] ? argv[idx + 1] : def;
}
function flagValues(flag: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) if (argv[i] === flag && argv[i + 1]) out.push(argv[++i]);
  return out;
}

const dryRun = argv.includes("--dry-run");
const aiFilter = argv.includes("--ai-filter");
const delayMs = Number(flagValue("--delay", "400"));
const sinceDate = new Date(flagValue("--since") ?? Date.now() - 90 * 24 * 60 * 60 * 1000);
const folders = flagValues("--folder").length ? flagValues("--folder") : ["inbox", "sentitems"];

// ── Env ───────────────────────────────────────────────────────────────────────

const TENANT_ID = process.env["MS_TENANT_ID"]!;
const CLIENT_ID = process.env["MS_CLIENT_ID"]!;
const CLIENT_SECRET = process.env["MS_CLIENT_SECRET"]!;
const REFRESH_TOKEN_INIT = process.env["MS_REFRESH_TOKEN"]!;
const KV_URL = process.env["AZURE_KEYVAULT_URL"];
const MCP_EMAIL = process.env["MCP_USER_EMAIL"]!;

for (const [k, v] of [["MS_TENANT_ID", TENANT_ID], ["MS_CLIENT_ID", CLIENT_ID], ["MS_CLIENT_SECRET", CLIENT_SECRET], ["MS_REFRESH_TOKEN", REFRESH_TOKEN_INIT], ["MCP_USER_EMAIL", MCP_EMAIL]]) {
  if (!v) { console.error(`Missing env var: ${k}`); process.exit(1); }
}

// ── Token management ──────────────────────────────────────────────────────────

let currentRefreshToken = REFRESH_TOKEN_INIT;
let cachedToken = "";
let tokenExpiry = 0;

async function getAccessToken(): Promise<string> {
  if (cachedToken && Date.now() < tokenExpiry - 60_000) return cachedToken;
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
  cachedToken = data.access_token;
  tokenExpiry = Date.now() + (data.expires_in ?? 3600) * 1000;
  if (data.refresh_token) currentRefreshToken = data.refresh_token;
  return cachedToken;
}

// ── Graph helpers ─────────────────────────────────────────────────────────────

const GRAPH = "https://graph.microsoft.com/v1.0";
const EMAIL_SELECT = "id,conversationId,subject,from,toRecipients,ccRecipients,receivedDateTime,bodyPreview,body,internetMessageHeaders,hasAttachments";

function sleep(ms: number) { return new Promise((r) => setTimeout(r, ms)); }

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
        const wait = Number(res.headers.get("Retry-After") ?? "10");
        console.warn(`  Rate limited — waiting ${wait}s`);
        await sleep(wait * 1000);
        attempts = 0; // reset for 429
        continue;
      }
      if (res.status === 504 || res.status === 503 || res.status === 500) {
        attempts++;
        const wait = attempts * 5;
        console.warn(`  Graph ${res.status} (attempt ${attempts}/4) — retrying in ${wait}s`);
        await sleep(wait * 1000);
        continue;
      }
      break;
    }
    if (!res || !res.ok) { console.warn(`  Graph ${res?.status}: ${(await res?.text() ?? "")?.slice(0, 150)}`); break; }
    const data = (await res.json()) as { value: T[]; "@odata.nextLink"?: string };
    items.push(...(data.value ?? []));
    url = data["@odata.nextLink"] ?? null;
    if (url) await sleep(delayMs);
  }
  return items;
}

// ── Thread collapsing ─────────────────────────────────────────────────────────

function groupByConversation(messages: EmailMessage[]): Map<string, EmailMessage[]> {
  const map = new Map<string, EmailMessage[]>();
  for (const msg of messages) {
    const key = msg.conversationId ?? msg.id;
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(msg);
  }
  // Sort each thread chronologically
  for (const [, msgs] of map) {
    msgs.sort((a, b) => new Date(a.receivedDateTime).getTime() - new Date(b.receivedDateTime).getTime());
  }
  return map;
}

function formatThread(msgs: EmailMessage[], folderLabel: string): string {
  const first = msgs[0];
  const lines = [
    `[Email / ${folderLabel}]`,
    `Subject: ${first.subject ?? "(no subject)"}`,
    `From: ${first.from?.emailAddress?.address ?? "unknown"}`,
    `Date: ${new Date(first.receivedDateTime).toISOString().slice(0, 16).replace("T", " ")} UTC`,
    "",
  ];

  for (const msg of msgs) {
    const sender = msg.from?.emailAddress?.name ?? msg.from?.emailAddress?.address ?? "Unknown";
    const date = new Date(msg.receivedDateTime).toISOString().slice(0, 16).replace("T", " ");
    const body = stripHtml(msg.body?.content ?? msg.bodyPreview ?? "").slice(0, 2000);
    lines.push(`--- ${sender} (${date}) ---`);
    lines.push(body);
    lines.push("");
  }

  return lines.join("\n").trim();
}

// ── Credential handling ───────────────────────────────────────────────────────

async function sanitize(text: string, label: string): Promise<string> {
  const { redactedText, credentials } = scanCredentials(text);
  if (credentials.length === 0) return text;
  console.warn(`\n  ⚠ ${credentials.length} credential(s) found in "${label}" — redacting`);
  if (KV_URL && TENANT_ID && CLIENT_ID && CLIENT_SECRET) {
    try {
      const refs = await pushCredentialsToKeyVault(credentials, KV_URL, TENANT_ID, CLIENT_ID, CLIENT_SECRET, label);
      let out = redactedText;
      for (const [ph, ref] of refs) out = out.replace(ph, ref);
      return out;
    } catch { /* fall through to redacted */ }
  }
  return redactedText;
}

// ── Dedup ─────────────────────────────────────────────────────────────────────

async function fetchKnownConversationIds(userId: string): Promise<Set<string>> {
  const existing = await prisma.entry.findMany({
    where: { userId, tags: { has: "email" } },
    select: { metadata: true },
  });
  const set = new Set<string>();
  for (const e of existing) {
    const m = e.metadata as Record<string, unknown> | null;
    if (m && typeof m["conversationId"] === "string") set.add(m["conversationId"]);
  }
  return set;
}

// ── Stats ─────────────────────────────────────────────────────────────────────

const stats = { kept: 0, skipped: { headers: 0, subject: 0, body: 0, ai: 0, dedup: 0 } };

function logSkip(layer: string) {
  if (layer in stats.skipped) (stats.skipped as Record<string, number>)[layer]++;
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  const user = await prisma.user.findUnique({ where: { email: MCP_EMAIL } });
  if (!user) { console.error(`No user found: ${MCP_EMAIL}`); process.exit(1); }

  console.log(`Bot user: ${user.email}`);
  console.log(`Since: ${sinceDate.toISOString().slice(0, 10)}`);
  console.log(`Folders: ${folders.join(", ")}`);
  console.log(`AI filter: ${aiFilter}`);
  console.log(`Dry run: ${dryRun}`);

  const knownIds = await fetchKnownConversationIds(user.id);
  console.log(`Already ingested: ${knownIds.size} conversations\n`);

  const sinceIso = sinceDate.toISOString();

  for (const folderName of folders) {
    console.log(`\n── Folder: ${folderName} ──`);

    // Resolve folder ID (inbox/sentitems are well-known, others need lookup)
    let folderPath: string;
    const wellKnown = ["inbox", "sentitems", "drafts", "deleteditems", "junkemail"];
    if (wellKnown.includes(folderName.toLowerCase())) {
      folderPath = `/me/mailFolders/${folderName}/messages`;
    } else {
      const allFolders = await graphPageAll<{ id: string; displayName: string }>("/me/mailFolders");
      const found = allFolders.find((f) => f.displayName.toLowerCase() === folderName.toLowerCase());
      if (!found) { console.warn(`  Folder "${folderName}" not found — skipping`); continue; }
      folderPath = `/me/mailFolders/${found.id}/messages`;
    }

    // Fetch and process in 1-month windows to bound peak memory usage.
    // Each window's messages are processed and discarded before the next is fetched.
    // $orderby is intentionally omitted — it causes server-side sort timeouts on large folders.
    const windowEnd = new Date();
    let windowStart = new Date(sinceDate);
    let ingested = 0;
    let skipped = 0;

    while (windowStart < windowEnd) {
      const nextStart = new Date(windowStart);
      nextStart.setMonth(nextStart.getMonth() + 1);
      const rangeEnd = nextStart < windowEnd ? nextStart : windowEnd;
      const rangeFilter = `receivedDateTime ge ${windowStart.toISOString()} and receivedDateTime lt ${rangeEnd.toISOString()}`;
      const batch = await graphPageAll<EmailMessage>(
        `${folderPath}?$filter=${encodeURIComponent(rangeFilter)}&$select=${EMAIL_SELECT}&$top=50`
      );
      const windowLabel = `${windowStart.toISOString().slice(0,7)}→${rangeEnd.toISOString().slice(0,7)}`;
      const conversations = groupByConversation(batch);
      console.log(`  [${windowLabel}] ${batch.length} messages → ${conversations.size} conversations`);

      for (const [convId, msgs] of conversations) {
        // Dedup — skips threads already ingested or seen in a prior window this run
        if (knownIds.has(convId)) { stats.skipped.dedup++; skipped++; continue; }

        // Filter — use first (or most representative) message for header/subject checks
        const first = msgs[0];
        const filterResult = await filterEmail(first, { aiFilter });

        if (filterResult.action === "skip") {
          logSkip(filterResult.layer);
          skipped++;
          if (dryRun) console.log(`  [skip:${filterResult.layer}] ${first.subject?.slice(0, 70)}`);
          continue;
        }

        const folderLabel = folderName.charAt(0).toUpperCase() + folderName.slice(1);
        const text = formatThread(msgs, folderLabel);
        const sanitized = await sanitize(text, first.subject ?? convId);

        const subject = first.subject ?? "(no subject)";
        const fromAddr = first.from?.emailAddress?.address ?? "unknown";
        const tags = ["email", folderName.toLowerCase()];

        if (dryRun) {
          console.log(`  [keep] ${subject.slice(0, 70)} — ${fromAddr}`);
          knownIds.add(convId);
          ingested++;
          continue;
        }

        try {
          await captureEntry({
            text: sanitized,
            title: subject,
            source: "API",
            tags,
            metadata: {
              conversationId: convId,
              subject,
              from: fromAddr,
              folder: folderName,
              messageDate: first.receivedDateTime,
              messageCount: msgs.length,
            },
            userId: user.id,
            createdAt: new Date(first.receivedDateTime),
          });
          knownIds.add(convId);
          ingested++;
          process.stdout.write(".");
        } catch (err) {
          console.warn(`\n  [error] ${subject.slice(0, 50)}: ${(err as Error).message}`);
        }

        await sleep(delayMs);
      }

      windowStart = nextStart;
      if (windowStart < windowEnd) await sleep(delayMs);
    }

    console.log(`\n  ${ingested} ingested, ${skipped} skipped`);
    stats.kept += ingested;
  }

  console.log(`\n${"═".repeat(50)}`);
  console.log(`Done. ${stats.kept} conversations ingested.`);
  console.log(`Skipped: ${JSON.stringify(stats.skipped)}`);

  await prisma.$disconnect();
}

main().catch((err) => { console.error(err); prisma.$disconnect().finally(() => process.exit(1)); });
