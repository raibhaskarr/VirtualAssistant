/**
 * Shared AI classifier — uses Claude Haiku to decide KEEP vs SKIP for borderline content.
 * Only called when --ai-filter flag is passed. Requires ANTHROPIC_API_KEY in env.
 */

export type ClassifyDecision = "KEEP" | "SKIP";

export interface ClassifyResult {
  decision: ClassifyDecision;
  reason: string;
  fromCache: boolean;
}

const cache = new Map<string, ClassifyResult>();

const SYSTEM_PROMPT = `You are a classifier for a work knowledge base. Decide whether content should be KEEP or SKIP.

KEEP if it relates to: clients, projects, incidents, bugs, decisions, technical discussions, support issues,
business operations, partnerships, deployments, status updates, meeting outcomes, action items.

SKIP if it is: marketing, newsletter, OTP/verification code, shipping/delivery notification,
automated system alert with no business context, campaign email, spam, social chit-chat with no work relevance,
emoji reactions, acknowledgements, vendor promotional content.

Reply with EXACTLY one of:
KEEP <one short reason>
SKIP <one short reason>`;

export async function classify(
  text: string,
  context: "email" | "teams",
): Promise<ClassifyResult> {
  const apiKey = process.env["ANTHROPIC_API_KEY"];
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY not set — cannot use --ai-filter");

  const cacheKey = `${context}:${text.slice(0, 500)}`;
  if (cache.has(cacheKey)) return { ...cache.get(cacheKey)!, fromCache: true };

  const userContent = `Context: ${context === "email" ? "email message/thread" : "Teams chat thread"}\n\n${text.slice(0, 2000)}`;

  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: "claude-haiku-4-5-20251001",
      max_tokens: 60,
      system: SYSTEM_PROMPT,
      messages: [{ role: "user", content: userContent }],
    }),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Anthropic API error ${res.status}: ${err.slice(0, 200)}`);
  }

  const data = (await res.json()) as { content: Array<{ text: string }> };
  const reply = data.content[0]?.text?.trim() ?? "";
  const decision: ClassifyDecision = reply.startsWith("KEEP") ? "KEEP" : "SKIP";
  const reason = reply.slice(5).trim() || "no reason";

  const result: ClassifyResult = { decision, reason, fromCache: false };
  cache.set(cacheKey, result);
  return result;
}
