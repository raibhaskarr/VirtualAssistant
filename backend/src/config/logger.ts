import pino from "pino";
import { env } from "./env";

export const logger = pino({
  level: env.LOG_LEVEL,
  // Pretty output is enabled per-dev via `pino-pretty` if installed; production is JSON.
  base: { app: "virtualassistant" },
});
