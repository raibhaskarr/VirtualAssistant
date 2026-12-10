import { Router, type Request, type Response } from "express";
import { pgPool } from "../../config/pgPool";
import { dimensions } from "../entries/ai.service";

export const healthRouter = Router();

healthRouter.get("/health", async (_req: Request, res: Response) => {
  let db: "ok" | "down" = "down";
  try {
    await pgPool.query("SELECT 1");
    db = "ok";
  } catch {
    // leave "down"
  }

  res.json({
    status: db === "ok" ? "ok" : "degraded",
    db,
    embeddingDimensions: dimensions(),
    uptimeSeconds: Math.round(process.uptime()),
  });
});
