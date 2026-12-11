import crypto from "crypto";
import express, { Router, type Request, type Response } from "express";
import { prisma } from "../../config/prisma";
import { env } from "../../config/env";
import { logger } from "../../config/logger";
import { captureEntry } from "../entries/entries.service";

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
): { text: string; title: string; tags: string[] } | null {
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
      const text = [
        `PR #${pr.number} ${verb} in ${repo(payload)} by ${userLogin(payload)}`,
        `Title: ${pr.title}`,
        `Branch: ${(pr.head as Payload | undefined)?.ref} → ${(pr.base as Payload | undefined)?.ref}`,
        pr.body ? `\n${String(pr.body).slice(0, 1000)}` : "",
      ]
        .filter(Boolean)
        .join("\n");
      const tags = ["github", "pr", verb === "merged" ? "merged" : action].filter(
        (t) => ["github", "pr", "opened", "closed", "merged", "edited"].includes(t),
      );
      return { text, title: `PR #${pr.number}: ${pr.title}`, tags };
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
  const secret = env.GITHUB_WEBHOOK_SECRET;
  if (!secret) {
    return res.status(503).json({ error: "GitHub webhook not configured — set GITHUB_WEBHOOK_SECRET." });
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
      },
      userId: user.id,
    });
    logger.info({ entryId: entry.id, event, repo: repo(payload) }, "GitHub event captured");
    res.status(200).json({ received: true, captured: true, entryId: entry.id });
  } catch (err) {
    logger.error({ err, event }, "GitHub webhook: captureEntry failed");
    res.status(500).json({ error: "internal error" });
  }
});
