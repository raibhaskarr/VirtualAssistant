import path from "path";
import cors from "cors";
import express, { type ErrorRequestHandler } from "express";
import helmet from "helmet";
import pinoHttp from "pino-http";
import { ZodError } from "zod";
import { env } from "./config/env";
import { logger } from "./config/logger";
import { agentRouter } from "./modules/agent/agent.routes";
import { authRouter } from "./modules/auth/auth.routes";
import { entriesRouter } from "./modules/entries/entries.routes";
import { healthRouter } from "./modules/health/health.routes";
import { ticketsRouter } from "./modules/tickets/tickets.routes";
import { githubWebhookRouter } from "./modules/webhooks/github.routes";
import { deploymentsRouter } from "./modules/deployments/deployments.routes";
import { testRouter } from "./modules/test/test.routes";
import { projectRouter } from "./modules/project/project.routes";
import { mcpHttpRouter } from "./modules/mcp/mcp.http";
import { openapiRouter } from "./modules/mcp/openapi";
import { oauthRouter } from "./modules/mcp/oauth";

export function createApp(): express.Express {
  const app = express();

  app.use(helmet({ contentSecurityPolicy: false }));
  app.use(cors());
  app.use(pinoHttp({ logger }));

  // Webhook router uses express.raw() internally — must mount before express.json().
  app.use("/api", githubWebhookRouter);

  app.use(express.json({ limit: "200kb" }));

  // MCP HTTP transport (remote Claude / ChatGPT). No /api prefix — MCP clients connect directly.
  app.use(mcpHttpRouter);
  // OpenAPI spec for ChatGPT plugin
  app.use(openapiRouter);
  // OAuth 2.1 Authorization Code + PKCE server for ChatGPT MCP plugin
  app.use(oauthRouter);

  app.use("/api", healthRouter);
  app.use("/api", authRouter);
  app.use("/api", entriesRouter);
  app.use("/api", agentRouter);
  app.use("/api", ticketsRouter);
  app.use("/api", deploymentsRouter);
  app.use("/api", testRouter);
  app.use("/api", projectRouter);

  // Serve uploaded images statically
  app.use("/api/uploads", express.static(path.join(__dirname, "../../uploads")));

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

  // Serve built frontend in production. Must come after API routes + error handler.
  if (env.NODE_ENV === "production") {
    const frontendDist = path.join(__dirname, "../../frontend/dist");
    app.use(express.static(frontendDist));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(frontendDist, "index.html"));
    });
  }

  return app;
}
