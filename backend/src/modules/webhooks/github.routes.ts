import crypto from "crypto";
import express, { Router, type Request, type Response } from "express";
import Anthropic from "@anthropic-ai/sdk";
import { prisma } from "../../config/prisma";
import { env } from "../../config/env";
import { logger } from "../../config/logger";
import { captureEntry } from "../entries/entries.service";
import { getAnthropicToken } from "../../lib/anthropic-token";
import { queueAgentTaskForGithubIssue, approveAgentTask, postGitHubComment } from "../agent/agent.service";

async function extractAndSaveSignals(entryId: string, userId: string, text: string, source: string) {
  const apiKey = await getAnthropicToken();
  if (!apiKey) {
    logger.warn("webhook: ANTHROPIC_API_KEY not configured — skipping signal extraction");
    return;
  }
  const anthropic = new Anthropic({ apiKey });
  const truncated = text.length > 4000 ? text.slice(0, 4000) + "\n[truncated]" : text;
  let raw: string;
  try {
    const response = await anthropic.messages.create({
      model: "claude-haiku-4-5-20251001",
      max_tokens: 512,
      system: `Extract work signals from GitHub activity at a fintech company. Return a JSON array (may be empty). Each item: {"topic":"string <=60 chars","confidence":0.0-1.0,"urgency":0.0-1.0,"summary":"2-3 sentences"}. confidence: 0.85=merged PR, 0.7=opened PR, 0.6=push. urgency: 0.5=active dev, 0.3=routine. Return raw JSON array only.`,
      messages: [{ role: "user", content: truncated }],
    });
    raw = (response.content[0]?.type === "text" ? response.content[0].text : "[]").trim()
      .replace(/^```(?:json)?\n?/, "").replace(/\n?```$/, "");
  } catch (err) {
    logger.warn({ err }, "webhook: signal extraction failed");
    return;
  }
  let signals: Array<{ topic: string; confidence: number; urgency: number; summary: string }>;
  try { signals = JSON.parse(raw); if (!Array.isArray(signals)) return; } catch { return; }

  const entry = await prisma.entry.findUnique({ where: { id: entryId }, select: { createdAt: true, metadata: true } });
  const entryMeta = (entry?.metadata ?? {}) as Record<string, unknown>;
  for (const sig of signals) {
    const richMeta: Record<string, unknown> = { summary: sig.summary, source };
    if (entryMeta["repo"])      richMeta["repo"]      = entryMeta["repo"];
    if (entryMeta["prNumber"])  richMeta["prNumber"]  = entryMeta["prNumber"];
    if (entryMeta["prUrl"])     richMeta["prUrl"]      = entryMeta["prUrl"];
    if (entryMeta["author"])    richMeta["author"]    = entryMeta["author"];
    if (entryMeta["mergedAt"])  richMeta["mergedAt"]  = entryMeta["mergedAt"];
    await prisma.signal.create({
      data: {
        userId,
        entryId,
        topic: sig.topic,
        confidence: sig.confidence,
        urgency: sig.urgency,
        metadata: richMeta as never,
        createdAt: entry?.createdAt ?? new Date(),
      },
    });
  }
  await prisma.entry.update({ where: { id: entryId }, data: { tags: { push: "signal-processed" } } });
  logger.info({ entryId, count: signals.length }, "webhook: signals extracted");
}

export const githubWebhookRouter = Router();

// Raw body is required to verify HMAC-SHA256 — mount before the app-level express.json().
githubWebhookRouter.use("/webhooks/github", express.raw({ type: "application/json", limit: "1mb" }));

function verifySignature(secret: string, body: Buffer, header: string): boolean {
  const expected = "sha256=" + crypto.createHmac("sha256", secret).update(body).digest("hex");
  if (expected.length !== header.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(header), Buffer.from(expected));
  } catch {
    return false;
  }
}

type Payload = Record<string, unknown>;

function repo(payload: Payload): string {
  return String((payload.repository as Payload | undefined)?.full_name ?? "unknown/repo");
}

function userLogin(payload: Payload): string {
  return String((payload.sender as Payload | undefined)?.login ?? "unknown");
}

function buildEntry(
  event: string,
  payload: Payload,
): { text: string; title: string; tags: string[]; extraMeta?: Record<string, unknown> } | null {
  switch (event) {
    case "push": {
      const branch = String(payload.ref ?? "").replace(/^refs\/heads\//, "");
      const commits = (payload.commits as Payload[] | undefined) ?? [];
      if (commits.length === 0) return null; // branch delete push — ignore
      const lines = commits
        .slice(0, 10)
        .map((c) => `- ${String(c.id ?? "").slice(0, 7)} ${String(c.message ?? "").split("\n")[0]}`);
      if (commits.length > 10) lines.push(`  … and ${commits.length - 10} more`);
      const text = [
        `${userLogin(payload)} pushed ${commits.length} commit(s) to ${branch} in ${repo(payload)}`,
        ...lines,
      ].join("\n");
      return { text, title: `Push to ${branch} — ${repo(payload)}`, tags: ["github", "push"] };
    }

    case "pull_request": {
      const pr = payload.pull_request as Payload;
      const action = String(payload.action ?? "");
      const merged = action === "closed" && Boolean(pr.merged);
      const verb = merged ? "merged" : action;
      const prAuthor = String((pr.user as Payload | undefined)?.login ?? userLogin(payload));
      const text = [
        `PR #${pr.number} ${verb} in ${repo(payload)} by ${prAuthor}`,
        `Title: ${pr.title}`,
        `Branch: ${(pr.head as Payload | undefined)?.ref} → ${(pr.base as Payload | undefined)?.ref}`,
        pr.body ? `\n${String(pr.body).slice(0, 1000)}` : "",
      ]
        .filter(Boolean)
        .join("\n");
      const tags = ["github", "pr", verb === "merged" ? "merged" : action].filter(
        (t) => ["github", "pr", "opened", "closed", "merged", "edited"].includes(t),
      );
      return {
        text,
        title: `PR #${pr.number}: ${pr.title}`,
        tags,
        extraMeta: {
          prNumber: pr.number,
          prUrl: pr.html_url,
          author: prAuthor,
          mergedAt: pr.merged_at ?? null,
        },
      };
    }

    case "issues": {
      const issue = payload.issue as Payload;
      const action = String(payload.action ?? "");
      const labelNames = (issue.labels as Payload[] | undefined)?.map((l) => String(l.name)).join(", ");
      const text = [
        `Issue #${issue.number} ${action} in ${repo(payload)} by ${userLogin(payload)}`,
        `Title: ${issue.title}`,
        labelNames ? `Labels: ${labelNames}` : "",
        issue.body ? `\n${String(issue.body).slice(0, 1000)}` : "",
      ]
        .filter(Boolean)
        .join("\n");
      return {
        text,
        title: `Issue #${issue.number}: ${issue.title}`,
        tags: ["github", "issue", action].filter((t) =>
          ["github", "issue", "opened", "closed", "labeled", "edited"].includes(t),
        ),
      };
    }

    case "issue_comment": {
      const issue = payload.issue as Payload;
      const comment = payload.comment as Payload;
      const text = [
        `${userLogin(payload)} commented on #${issue.number} in ${repo(payload)}`,
        `Issue: ${issue.title}`,
        `\n${String(comment.body ?? "").slice(0, 1000)}`,
      ].join("\n");
      return {
        text,
        title: `Comment on #${issue.number}: ${issue.title}`,
        tags: ["github", "comment"],
      };
    }

    case "pull_request_review": {
      const pr = payload.pull_request as Payload;
      const review = payload.review as Payload;
      const state = String(review.state ?? "").toLowerCase();
      const text = [
        `${userLogin(payload)} submitted a ${state} review on PR #${pr.number} in ${repo(payload)}`,
        `PR: ${pr.title}`,
        review.body ? `\n${String(review.body).slice(0, 1000)}` : "",
      ]
        .filter(Boolean)
        .join("\n");
      return {
        text,
        title: `Review on PR #${pr.number}: ${pr.title}`,
        tags: ["github", "review", state].filter((t) =>
          ["github", "review", "approved", "changes_requested", "commented"].includes(t),
        ),
      };
    }

    case "create":
    case "delete": {
      const refType = String(payload.ref_type ?? "");
      const ref = String(payload.ref ?? "");
      const text = `${userLogin(payload)} ${event}d ${refType} "${ref}" in ${repo(payload)}`;
      return { text, title: `${event} ${refType} ${ref}`, tags: ["github", refType] };
    }

    default:
      return null;
  }
}

githubWebhookRouter.post("/webhooks/github", async (req: Request, res: Response) => {
  const secret = env.WEBHOOK_SECRET;
  if (!secret) {
    return res.status(503).json({ error: "GitHub webhook not configured — set WEBHOOK_SECRET." });
  }

  const sig = req.headers["x-hub-signature-256"];
  if (typeof sig !== "string" || !verifySignature(secret, req.body as Buffer, sig)) {
    logger.warn({ sig }, "GitHub webhook: invalid signature");
    return res.status(401).json({ error: "Invalid signature." });
  }

  const event = req.headers["x-github-event"] as string | undefined;
  if (!event) return res.status(400).json({ error: "Missing X-GitHub-Event header." });

  // Ping is sent when you first register a webhook — ack it.
  if (event === "ping") {
    logger.info("GitHub webhook ping received");
    return res.status(200).json({ received: true, captured: false, reason: "ping" });
  }

  let payload: Payload;
  try {
    payload = JSON.parse((req.body as Buffer).toString("utf8")) as Payload;
  } catch {
    return res.status(400).json({ error: "Invalid JSON payload." });
  }

  if (!env.MCP_USER_EMAIL) {
    logger.warn("GitHub webhook received but MCP_USER_EMAIL not set — dropping event");
    return res.status(200).json({ received: true, captured: false, reason: "no bot user configured" });
  }

  const user = await prisma.user.findUnique({ where: { email: env.MCP_USER_EMAIL } });
  if (!user) {
    logger.warn({ email: env.MCP_USER_EMAIL }, "GitHub webhook: bot user not found in DB");
    return res.status(200).json({ received: true, captured: false, reason: "bot user not found" });
  }

  const built = buildEntry(event, payload);
  if (!built) {
    return res.status(200).json({ received: true, captured: false, reason: "unhandled event type" });
  }

  try {
    const entry = await captureEntry({
      text: built.text,
      title: built.title,
      source: "API",
      tags: built.tags,
      metadata: {
        githubEvent: event,
        repo: repo(payload),
        deliveryId: req.headers["x-github-delivery"],
        ...(built.extraMeta ?? {}),
      },
      userId: user.id,
    });
    logger.info({ entryId: entry.id, event, repo: repo(payload) }, "GitHub event captured");
    res.status(200).json({ received: true, captured: true, entryId: entry.id });
    // Fire-and-forget: extract signals immediately so they appear without waiting for cron
    extractAndSaveSignals(entry.id, user.id, built.text, "github").catch((e) =>
      logger.warn({ err: e }, "webhook: background signal extraction error")
    );
    // Fire-and-forget: agent auto-trigger for issue assignment and /approve comments
    handleAgentTrigger(event, payload, user.id).catch((e) =>
      logger.warn({ err: e }, "webhook: agent trigger error")
    );
  } catch (err) {
    logger.error({ err, event }, "GitHub webhook: captureEntry failed");
    res.status(500).json({ error: "internal error" });
  }
});

async function handleAgentTrigger(event: string, payload: Payload, userId: string): Promise<void> {
  const assigneeLogin = env.GITHUB_ASSIGNEE_LOGIN;

  if (event === "issues") {
    const action = String(payload.action ?? "");
    const issue = payload.issue as Payload;
    const repoFullName = repo(payload);
    const issueNumber = issue.number as number;
    const issueUrl = String(issue.html_url ?? "");
    const issueTitle = String(issue.title ?? "");
    const issueBody = String(issue.body ?? "").slice(0, 4000);

    // Trigger on:
    //   1. opened with a body (always — enough context to plan)
    //   2. opened and already assigned to the bot login (GitHub doesn't fire a separate
    //      "assigned" event when you assign at creation time, only "opened")
    //   3. assigned to the bot login after the issue already existed
    const issueAssignees = ((issue.assignees as Payload[] | undefined) ?? []).map((a) => String(a.login));
    const isOpenedWithBody = action === "opened" && issueBody.trim().length > 0;
    const isOpenedAssignedToBot =
      action === "opened" &&
      !!assigneeLogin &&
      issueAssignees.includes(assigneeLogin);
    const isAssignedToBot =
      action === "assigned" &&
      !!assigneeLogin &&
      String((payload.assignee as Payload | undefined)?.login) === assigneeLogin;

    if (!isOpenedWithBody && !isOpenedAssignedToBot && !isAssignedToBot) return;

    logger.info({ repoFullName, issueNumber, action }, "webhook: issue trigger — queueing agent task");

    await postGitHubComment(repoFullName, issueNumber,
      `🤖 **VA Agent**: Picked up issue #${issueNumber} — analysing. I'll post a plan or start implementing shortly.`
    );

    await queueAgentTaskForGithubIssue({ userId, repoFullName, issueNumber, issueTitle, issueBody, issueUrl });
    return;
  }

  if (event === "issue_comment" && String(payload.action) === "created") {
    const comment = payload.comment as Payload;
    const commentBody = String(comment.body ?? "").trim();
    const senderLogin = String((payload.sender as Payload)?.login ?? "");

    if (!commentBody.startsWith("/approve")) return;
    // If GITHUB_ASSIGNEE_LOGIN is configured, only accept /approve from that login
    if (assigneeLogin && senderLogin !== assigneeLogin) return;

    const issue = payload.issue as Payload;
    const repoFullName = repo(payload);
    const issueNumber = issue.number as number;
    const userFeedback = commentBody.slice("/approve".length).trim() || undefined;

    // Find the most recent task awaiting approval or with a succeeded plan run
    const planTask = await prisma.agentTask.findFirst({
      where: {
        userId,
        githubIssueNumber: issueNumber,
        githubRepo: repoFullName,
        status: { in: ["PENDING_APPROVAL", "FAILED"] },
      } as never,
      orderBy: { createdAt: "desc" },
    }) ?? await prisma.agentTask.findFirst({
      where: {
        userId,
        githubIssueNumber: issueNumber,
        githubRepo: repoFullName,
        runs: { some: { phase: "plan", status: "SUCCEEDED" } },
      } as never,
      orderBy: { createdAt: "desc" },
    });

    if (!planTask) {
      logger.warn({ repoFullName, issueNumber }, "webhook: /approve comment but no succeeded plan task found");
      await postGitHubComment(repoFullName, issueNumber,
        `🤖 **VA Agent**: No completed plan found for this issue. Please wait for the planning phase to finish before approving.`
      );
      return;
    }

    logger.info({ taskId: planTask.id, repoFullName, issueNumber, userFeedback }, "webhook: /approve — dispatching implement task");

    await postGitHubComment(repoFullName, issueNumber,
      `🤖 **VA Agent**: Implementation approved!${userFeedback ? ` Feedback noted: "${userFeedback}".` : ""} Starting implementation — I'll create a PR when done.`
    );

    await approveAgentTask(planTask.id, userId, userFeedback);
  }
}
