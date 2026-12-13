#!/usr/bin/env tsx
/**
 * Ingest Microsoft Teams meeting transcripts into the VA knowledge base.
 * Only ingests meetings where you were the organizer AND a transcript was recorded.
 *
 * Usage (from backend/ directory):
 *   node --env-file=../.env --import tsx scripts/ingest-meeting-transcripts.ts [options]
 *
 * Options:
 *   --since <date>   ISO date, default: 90 days ago
 *   --dry-run        Print without writing to DB
 *   --delay <ms>     ms between Graph API calls (default: 500)
 *
 * Required env:
 *   DATABASE_URL, MCP_USER_EMAIL
 *   MS_TENANT_ID, MS_CLIENT_ID, MS_REFRESH_TOKEN
 *
 * Required OAuth scopes (re-auth via teams-auth.ts if missing):
 *   OnlineMeetings.Read, OnlineMeetingTranscript.Read.All
 */

import { PrismaClient } from "@prisma/client";
import { captureEntry } from "../src/modules/entries/entries.service";

const prisma = new PrismaClient({ log: ["error"] });

const argv = process.argv.slice(2);
function flagValue(flag: string, def?: string) {
  const idx = argv.indexOf(flag);
  return idx !== -1 && argv[idx + 1] ? argv[idx + 1] : def;
}

const dryRun = argv.includes("--dry-run");
const delayMs = Number(flagValue("--delay", "500"));
const sinceDate = new Date(flagValue("--since") ?? Date.now() - 90 * 24 * 60 * 60 * 1000);

const TENANT_ID = process.env["MS_TENANT_ID"]!;
const CLIENT_ID = process.env["MS_CLIENT_ID"]!;
const REFRESH_TOKEN_INIT = process.env["MS_REFRESH_TOKEN"]!;
const MCP_EMAIL = process.env["MCP_USER_EMAIL"]!;
const GRAPH = "https://graph.microsoft.com/v1.0";
const GRAPH_BETA = "https://graph.microsoft.com/beta";

for (const [k, v] of [["MS_TENANT_ID", TENANT_ID], ["MS_CLIENT_ID", CLIENT_ID], ["MS_REFRESH_TOKEN", REFRESH_TOKEN_INIT], ["MCP_USER_EMAIL", MCP_EMAIL]]) {
  if (!v) { console.error(`Missing env var: ${k}`); process.exit(1); }
}

// ── Token ─────────────────────────────────────────────────────────────────────

let currentRefreshToken = REFRESH_TOKEN_INIT;
let cachedToken = "";
let tokenExpiry = 0;

async function getToken(): Promise<string> {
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
  const d = await res.json() as { access_token?: string; refresh_token?: string; expires_in?: number; error_description?: string };
  if (!d.access_token) throw new Error(`Token refresh failed: ${d.error_description}`);
  cachedToken = d.access_token;
  tokenExpiry = Date.now() + (d.expires_in ?? 3600) * 1000;
  if (d.refresh_token) currentRefreshToken = d.refresh_token;
  return cachedToken;
}

function sleep(ms: number) { return new Promise((r) => setTimeout(r, ms)); }

async function graphGet<T>(path: string): Promise<T | null> {
  let attempts = 0;
  while (attempts < 4) {
    const token = await getToken();
    const res = await fetch(`${GRAPH}${path}`, { headers: { Authorization: `Bearer ${token}` } });
    if (res.status === 429) { await sleep(Number(res.headers.get("Retry-After") ?? "10") * 1000); continue; }
    if (res.status === 404) return null;
    if (res.status === 503 || res.status === 504) { attempts++; await sleep(attempts * 5000); continue; }
    if (!res.ok) {
      const body = await res.text();
      console.warn(`  Graph ${res.status}: ${body.slice(0, 150)}`);
      return null;
    }
    return res.json() as Promise<T>;
  }
  return null;
}

async function graphPageAll<T>(path: string, base = GRAPH): Promise<T[]> {
  const items: T[] = [];
  let url: string | null = `${base}${path}`;
  while (url) {
    let attempts = 0;
    let res: Response | null = null;
    while (attempts < 4) {
      const token = await getToken();
      res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
      if (res.status === 429) { await sleep(Number(res.headers.get("Retry-After") ?? "10") * 1000); attempts = 0; continue; }
      if (res.status === 503 || res.status === 504) { attempts++; await sleep(attempts * 5000); continue; }
      break;
    }
    if (!res || !res.ok) { console.warn(`  Graph ${res?.status}: ${(await res?.text() ?? "").slice(0, 150)}`); break; }
    const data = await res.json() as { value: T[]; "@odata.nextLink"?: string };
    items.push(...(data.value ?? []));
    url = data["@odata.nextLink"] ?? null;
    if (url) await sleep(delayMs);
  }
  return items;
}

// ── VTT parser ────────────────────────────────────────────────────────────────

function parseVtt(vtt: string): string {
  const lines = vtt.split("\n");
  const speakerLines: string[] = [];
  let currentSpeaker = "";
  let currentWords: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed === "WEBVTT" || /^\d+$/.test(trimmed) || /-->/.test(trimmed)) continue;

    // VTT speaker tag: <v Speaker Name>words</v>
    const speakerMatch = trimmed.match(/^<v\s+([^>]+)>(.*?)<\/v>$/);
    if (speakerMatch) {
      const speaker = speakerMatch[1].trim();
      const words = speakerMatch[2].trim();
      if (speaker !== currentSpeaker) {
        if (currentSpeaker && currentWords.length) {
          speakerLines.push(`${currentSpeaker}: ${currentWords.join(" ")}`);
        }
        currentSpeaker = speaker;
        currentWords = words ? [words] : [];
      } else if (words) {
        currentWords.push(words);
      }
    } else if (trimmed && currentSpeaker) {
      // Plain continuation line
      currentWords.push(trimmed);
    }
  }

  if (currentSpeaker && currentWords.length) {
    speakerLines.push(`${currentSpeaker}: ${currentWords.join(" ")}`);
  }

  return speakerLines.join("\n");
}

// ── Types ─────────────────────────────────────────────────────────────────────

interface CalendarEvent {
  id: string;
  subject?: string;
  start?: { dateTime: string };
  end?: { dateTime: string };
  isOnlineMeeting?: boolean;
  onlineMeeting?: { joinUrl?: string };
}

interface OnlineMeeting {
  id: string;
  subject?: string;
  startDateTime?: string;
  endDateTime?: string;
  joinWebUrl?: string;
}

interface Transcript {
  id: string;
  createdDateTime?: string;
}

// ── Dedup ─────────────────────────────────────────────────────────────────────

async function fetchKnownTranscriptIds(userId: string): Promise<Set<string>> {
  const existing = await prisma.entry.findMany({
    where: { userId, tags: { has: "transcript" } },
    select: { metadata: true },
  });
  const set = new Set<string>();
  for (const e of existing) {
    const m = e.metadata as Record<string, unknown> | null;
    if (m && typeof m["transcriptId"] === "string") set.add(m["transcriptId"]);
  }
  return set;
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  const user = await prisma.user.findUnique({ where: { email: MCP_EMAIL } });
  if (!user) { console.error(`No user found: ${MCP_EMAIL}`); process.exit(1); }

  console.log(`Bot user: ${user.email}`);
  console.log(`Since: ${sinceDate.toISOString().slice(0, 10)}`);
  console.log(`Dry run: ${dryRun}\n`);

  const knownIds = await fetchKnownTranscriptIds(user.id);
  console.log(`Already ingested: ${knownIds.size} transcripts`);

  // calendarView gives all events (organizer + attendee) in a date range.
  // For each online meeting event, we look up the meeting by joinWebUrl to get
  // the meeting ID needed for the transcripts API.
  const sinceIso = sinceDate.toISOString().slice(0, 10) + "T00:00:00Z";
  const nowIso = new Date().toISOString();

  const allEvents = await graphPageAll<CalendarEvent>(
    `/me/calendarView?startDateTime=${sinceIso}&endDateTime=${nowIso}&$select=id,subject,start,end,isOnlineMeeting,onlineMeeting&$top=50`
  );
  const events = allEvents.filter((e) => e.isOnlineMeeting && e.onlineMeeting?.joinUrl);

  console.log(`Found ${allEvents.length} calendar events, ${events.length} are online meetings since ${sinceDate.toISOString().slice(0, 10)}\n`);

  let ingested = 0, noTranscript = 0, skipped = 0, noMeeting = 0;

  for (const event of events) {
    const subject = event.subject ?? "(no subject)";
    const dateStr = event.start?.dateTime?.slice(0, 10) ?? "?";
    const joinUrl = event.onlineMeeting?.joinUrl;
    if (!joinUrl) { noMeeting++; continue; }

    // Look up online meeting by joinWebUrl to get the meeting ID for the transcripts API
    const meetingData = await graphGet<{ value: OnlineMeeting[] }>(
      `/me/onlineMeetings?$filter=joinWebUrl eq '${joinUrl.replace(/'/g, "''")}'`
    );
    await sleep(delayMs);

    const meeting = meetingData?.value?.[0];
    if (!meeting) { noMeeting++; continue; }

    // List transcripts for this meeting
    const token = await getToken();
    const tRes = await fetch(`${GRAPH}/me/onlineMeetings/${meeting.id}/transcripts`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    await sleep(delayMs);

    if (tRes.status === 403) {
      const body = await tRes.json() as { error?: { code?: string; message?: string; innerError?: { code?: string } } };
      const tenantDisabled =
        body.error?.innerError?.code === "GraphAccessToTranscriptsDisabled" ||
        body.error?.code === "GraphAccessToTranscriptsDisabled" ||
        (body.error?.message ?? "").toLowerCase().includes("transcripts is disabled");
      if (tenantDisabled) {
        console.error("\n❌ Transcript API is disabled for this tenant. Enable via Teams Admin Center.");
        console.error("   Set-CsTeamsMeetingConfiguration -AllowTranscriptionDownload $true");
        break;
      }
      noTranscript++; continue;
    }
    if (!tRes.ok) { noTranscript++; continue; }

    const transcripts = ((await tRes.json()) as { value: Transcript[] }).value ?? [];

    if (transcripts.length === 0) {
      noTranscript++;
      continue;
    }

    for (const transcript of transcripts) {
      if (knownIds.has(transcript.id)) { skipped++; continue; }

      // Fetch VTT content
      const token = await getToken();
      const contentRes = await fetch(
        `${GRAPH}/me/onlineMeetings/${meeting.id}/transcripts/${transcript.id}/content?$format=text/vtt`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      await sleep(delayMs);

      if (!contentRes.ok) {
        console.warn(`  [skip] ${subject} (${dateStr}): content ${contentRes.status}`);
        continue;
      }

      const vttText = await contentRes.text();
      const parsed = parseVtt(vttText);

      if (parsed.trim().length < 100) {
        console.log(`  [skip:short] ${subject} (${dateStr})`);
        continue;
      }

      const durationMin = event.start?.dateTime && event.end?.dateTime
        ? Math.round((new Date(event.end.dateTime).getTime() - new Date(event.start.dateTime).getTime()) / 60000)
        : null;

      const entryText = [
        `[Meeting Transcript]`,
        `Subject: ${subject}`,
        `Date: ${dateStr}`,
        durationMin ? `Duration: ${durationMin} min` : "",
        "",
        parsed,
      ].filter(Boolean).join("\n");

      if (dryRun) {
        console.log(`  [keep] ${subject} (${dateStr}) — ${parsed.split("\n").length} speaker lines`);
        knownIds.add(transcript.id);
        ingested++;
        continue;
      }

      try {
        await captureEntry({
          text: entryText,
          title: subject,
          source: "API",
          tags: ["teams", "transcript"],
          metadata: {
            transcriptId: transcript.id,
            meetingId: meeting.id,
            subject,
            startDateTime: event.start?.dateTime,
            endDateTime: event.end?.dateTime,
          },
          userId: user.id,
        });
        knownIds.add(transcript.id);
        ingested++;
        process.stdout.write(".");
      } catch (err) {
        console.warn(`\n  [error] ${subject}: ${(err as Error).message}`);
      }
    }
  }

  console.log(`\nNo joinUrl/meeting: ${noMeeting}, No transcript recorded: ${noTranscript}`);

  console.log(`\n${"═".repeat(50)}`);
  console.log(`Done. ${ingested} transcripts ingested.`);
  console.log(`No transcript: ${noTranscript} meetings, Skipped (dedup): ${skipped}`);

  await prisma.$disconnect();
}

main().catch((err) => { console.error(err); prisma.$disconnect().finally(() => process.exit(1)); });
