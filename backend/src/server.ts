import { createApp } from "./app";
import { env } from "./config/env";
import { logger } from "./config/logger";
import { ensureVectorSchema } from "./modules/entries/ai.service";
import { prisma } from "./config/prisma";
import { startQueueRunner } from "./modules/agent/agent.service";

async function main() {
  // On startup, any tasks/runs left in RUNNING or PENDING state are orphaned —
  // the subprocess was killed when the server last stopped. Mark them FAILED so
  // the UI doesn't show them as forever-running. QUEUED tasks are preserved.
  try {
    const { count: runsFixed } = await prisma.agentRun.updateMany({
      where: { status: { in: ["RUNNING", "PENDING"] } },
      data: { status: "FAILED", error: "Server restarted while run was in progress." },
    });
    const { count: tasksFixed } = await prisma.agentTask.updateMany({
      where: { status: { in: ["RUNNING", "PENDING"] } },
      data: { status: "FAILED" },
    });
    if (runsFixed + tasksFixed > 0) {
      logger.info({ runsFixed, tasksFixed }, "startup: marked orphaned tasks/runs as FAILED");
    }
  } catch (err) {
    logger.warn({ err }, "startup: could not clean up orphaned tasks");
  }

  // Start the per-user queue runner for auto-ticket tasks
  startQueueRunner();

  // Dev-convenience: create the vector table + indexes if missing. Idempotent. In production,
  // run the same statements from a migration tool and skip this call.
  if (env.NODE_ENV !== "production") {
    try {
      await ensureVectorSchema();
    } catch (err) {
      logger.error({ err }, "failed to ensure vector schema; endpoints that touch the vector store will fail");
    }
  }

  const app = createApp();
  app.listen(env.PORT, () => {
    logger.info({ port: env.PORT, env: env.NODE_ENV }, "virtualAssistant backend listening");
  });
}

main().catch((err) => {
  logger.fatal({ err }, "server failed to start");
  process.exit(1);
});
