import { Pool } from "pg";
import { env } from "./env";

/**
 * Standalone pg.Pool for AIPlatformNode's pgvector VectorStore — it takes a pg.Pool as a
 * constructor dependency rather than a PrismaClient. Prisma has its own connection pool and
 * doesn't share connections with this one; connection count at steady state is the sum.
 */
export const pgPool = new Pool({ connectionString: env.DATABASE_URL });
