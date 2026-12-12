/**
 * Email filtering — four layers from fastest to slowest.
 * Layer 4 (AI) is opt-in and only called when explicitly requested.
 */

import { classify } from "./ai-classifier";

export interface EmailHeaders {
  [name: string]: string;
}

export interface EmailMessage {
  id: string;
  conversationId: string;
  subject: string;
  from: { emailAddress: { name?: string; address: string } };
  receivedDateTime: string;
  bodyPreview: string;
  body: { contentType: string; content: string };
  internetMessageHeaders?: Array<{ name: string; value: string }>;
}

export interface FilterResult {
  action: "keep" | "skip";
  layer: "allowlist" | "headers" | "subject" | "body" | "ai";
  reason: string;
}

// ── Allowlist — always keep regardless of other rules ─────────────────────────

const INTERNAL_DOMAINS = (process.env["INTERNAL_EMAIL_DOMAINS"] ?? "tradesocio.com")
  .split(",")
  .map((d) => d.trim().toLowerCase());

// ── Layer 1: Header patterns ─────────────────────────────────────────────────

const SKIP_FROM_PATTERNS = [
  /^(noreply|no-reply|donotreply|do-not-reply|notifications?|mailer-daemon|postmaster|bounce|auto[-_]?reply)@/i,
  /notifications@github\.com/i,
  /noreply@github\.com/i,
  /support@(mailchimp|sendgrid|klaviyo|marketo|hubspot|constantcontact|campaignmonitor|brevo|sendinblue)\.com/i,
];

const SKIP_MAILER_PATTERNS = [
  /mailchimp|sendgrid|klaviyo|marketo|hubspot|constantcontact|campaignmonitor|brevo|sendinblue|salesforce|pardot/i,
];

// ── Layer 2: Subject patterns ────────────────────────────────────────────────

const SKIP_SUBJECT_PATTERNS = [
  /\b(OTP|one[- ]time (password|code|pin))\b/i,
  /\bverif(y|ication)\b.{0,30}\b(email|account|phone|identity)\b/i,
  /\b(confirm|activate).{0,20}\b(account|email|subscription)\b/i,
  /\b(reset|forgot).{0,10}password\b/i,
  /\b(invoice|receipt|payment confirmation|your order|order confirmation)\b/i,
  /\b(shipment|tracking|delivered|out for delivery|your package)\b/i,
  /\b(unsubscribe|newsletter|digest|weekly update|monthly update)\b/i,
  /\[bulk\]|\[marketing\]|\[promo\]|\[newsletter\]/i,
  /\b(webinar|free trial|limited time|exclusive offer|% off|discount code)\b/i,
  /\b(github|gitlab|bitbucket).{0,30}(notification|alert|digest)\b/i,
];

// ── Layer 3: Body signals ────────────────────────────────────────────────────

const SKIP_BODY_PATTERNS = [
  /utm_source=|utm_campaign=|utm_medium=/i,
  /click here to unsubscribe|manage your (email )?preferences|opt.?out/i,
  /this email was sent to .{5,60} because you (signed up|subscribed|requested)/i,
  /you('re| are) receiving this (email|message) because/i,
];

// ── Main filter ──────────────────────────────────────────────────────────────

export async function filterEmail(
  msg: EmailMessage,
  opts: { aiFilter: boolean },
): Promise<FilterResult> {
  const fromAddress = msg.from?.emailAddress?.address?.toLowerCase() ?? "";
  const fromDomain = fromAddress.split("@")[1] ?? "";
  const headers = headersToMap(msg.internetMessageHeaders ?? []);
  const subjectLower = (msg.subject ?? "").toLowerCase();
  const bodyText = stripHtml(msg.body?.content ?? msg.bodyPreview ?? "");

  // Always keep internal email
  if (INTERNAL_DOMAINS.some((d) => fromDomain === d)) {
    return { action: "keep", layer: "allowlist", reason: "internal domain" };
  }

  // Layer 1 — headers
  if (headers["list-unsubscribe"]) {
    return { action: "skip", layer: "headers", reason: "List-Unsubscribe header (newsletter/marketing)" };
  }
  const precedence = (headers["precedence"] ?? "").toLowerCase();
  if (precedence === "bulk" || precedence === "list" || precedence === "junk") {
    return { action: "skip", layer: "headers", reason: `Precedence: ${precedence}` };
  }
  if (SKIP_FROM_PATTERNS.some((p) => p.test(fromAddress))) {
    return { action: "skip", layer: "headers", reason: "automated sender address" };
  }
  const xMailer = headers["x-mailer"] ?? headers["x-mailer-id"] ?? "";
  if (SKIP_MAILER_PATTERNS.some((p) => p.test(xMailer))) {
    return { action: "skip", layer: "headers", reason: `ESP mailer: ${xMailer.slice(0, 40)}` };
  }

  // Layer 2 — subject
  for (const pattern of SKIP_SUBJECT_PATTERNS) {
    if (pattern.test(msg.subject ?? "")) {
      return { action: "skip", layer: "subject", reason: `subject matches: ${pattern.source.slice(0, 60)}` };
    }
  }

  // Layer 3 — body
  if (bodyText.length < 80 && !msg.bodyPreview?.includes("@")) {
    return { action: "skip", layer: "body", reason: "body too short — likely OTP or automated" };
  }
  for (const pattern of SKIP_BODY_PATTERNS) {
    if (pattern.test(bodyText)) {
      return { action: "skip", layer: "body", reason: `body matches: ${pattern.source.slice(0, 60)}` };
    }
  }

  // Layer 4 — AI (opt-in)
  if (opts.aiFilter) {
    const summary = `Subject: ${msg.subject}\nFrom: ${fromAddress}\n\n${bodyText.slice(0, 1500)}`;
    try {
      const { decision, reason } = await classify(summary, "email");
      if (decision === "SKIP") return { action: "skip", layer: "ai", reason };
    } catch (err) {
      console.warn(`  AI classify failed: ${(err as Error).message} — keeping email`);
    }
  }

  return { action: "keep", layer: "body", reason: "passed all filters" };
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function headersToMap(headers: Array<{ name: string; value: string }>): Record<string, string> {
  const map: Record<string, string> = {};
  for (const h of headers) map[h.name.toLowerCase()] = h.value;
  return map;
}

export function stripHtml(html: string): string {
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
