import "dotenv/config";
import { z } from "zod";

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3030),
  LOG_LEVEL: z.enum(["trace", "debug", "info", "warn", "error", "fatal"]).default("info"),
  DATABASE_URL: z.string().url(),
  VA_VECTOR_TABLE: z
    .string()
    .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "VA_VECTOR_TABLE must be a plain SQL identifier (letters, digits, underscores).")
    .default("va_chunks"),
  JWT_SECRET: z.string().min(32, "JWT_SECRET must be at least 32 characters"),
  ADMIN_TOKEN: z.string().min(16, "ADMIN_TOKEN must be at least 16 characters"),
  MCP_USER_EMAIL: z.string().email().optional(),
  WEBHOOK_SECRET: z.string().min(16).optional(),
  ANTHROPIC_API_KEY: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  VOYAGE_API_KEY: z.string().optional(),
  GITHUB_ASSIGNEE_LOGIN: z.string().optional(),
  MCP_API_KEY: z.string().min(32).optional(),
  PUBLIC_URL: z.string().url().optional(),
  OAUTH_CLIENT_ID: z.string().optional(),
  OAUTH_CLIENT_SECRET: z.string().optional(),
});

export type Env = z.infer<typeof EnvSchema>;

const parsed = EnvSchema.safeParse(process.env);
if (!parsed.success) {
  // Fail loudly at startup if config is wrong — never lazy-fail inside a request handler.
  const details = parsed.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`).join("\n");
  throw new Error(`virtualAssistant: invalid environment configuration:\n${details}`);
}

export const env: Env = parsed.data;
