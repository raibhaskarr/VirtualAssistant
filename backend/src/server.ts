import { createApp } from "./app";
import { env } from "./config/env";
import { logger } from "./config/logger";
import { ensureVectorSchema } from "./modules/entries/ai.service";

async function main() {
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
