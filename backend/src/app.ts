import cors from "cors";
import express, { type ErrorRequestHandler } from "express";
import helmet from "helmet";
import pinoHttp from "pino-http";
import { ZodError } from "zod";
import { logger } from "./config/logger";
import { entriesRouter } from "./modules/entries/entries.routes";
import { healthRouter } from "./modules/health/health.routes";

export function createApp(): express.Express {
  const app = express();

  app.use(helmet());
  app.use(cors());
  app.use(express.json({ limit: "200kb" }));
  app.use(pinoHttp({ logger }));

  app.use("/api", healthRouter);
  app.use("/api", entriesRouter);

  // Central error normalization. Zod errors → 400 with a structured issues list; HTTP-coded
  // service errors (statusCode attached) → that code; anything else → 500 with an opaque message.
  const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
    if (err instanceof ZodError) {
      return res.status(400).json({
        error: "invalid request",
        issues: err.issues.map((i) => ({ path: i.path, message: i.message })),
      });
    }
    const status = typeof (err as { statusCode?: unknown }).statusCode === "number"
      ? (err as { statusCode: number }).statusCode
      : 500;
    if (status >= 500) req.log.error({ err }, "unhandled request error");
    res.status(status).json({ error: status < 500 ? (err as Error).message : "internal server error" });
  };
  app.use(errorHandler);

  return app;
}
