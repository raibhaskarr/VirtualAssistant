import {
  createCharacterWindowChunker,
  createFakeEmbeddingProvider,
  createOpenAiEmbeddingProvider,
  createPgVectorStore,
  createVectorRagProvider,
  createVoyageEmbeddingProvider,
  allSchemaSql,
  type EmbeddingProvider,
  type RagProvider,
  type VectorStore,
} from "@pravnix/ai-node";
import { env } from "../../config/env";
import { logger } from "../../config/logger";
import { pgPool } from "../../config/pgPool";

/**
 * virtualAssistant's own facade over AIPlatformNode. Per ADR 0001 and
 * AIPlatformNode/docs/product-integration.md, products do NOT inject the orchestrator / rag /
 * embeddings objects directly into route handlers — they build their own facade that encodes:
 *   - which embedding provider is used (OpenAI, Voyage, or deterministic fake)
 *   - the chunker settings (character window + overlap this product has decided on)
 *   - per-feature failure policy (today: capture + search throw; richer policies land per feature)
 *
 * None of that lives in AIPlatformNode by design.
 *
 * Dimension strategy: the embedding provider's dimensions determine the vector-store dimensions.
 * A product running with different embedding providers across environments (OpenAI prod, Voyage
 * dev) would need a separate vector-store table per dimension; we don't bother — one provider
 * per deployment, selected at startup from env.
 */

function selectEmbeddings(): EmbeddingProvider {
  if (env.VOYAGE_API_KEY) {
    logger.info({ provider: "voyage" }, "AI facade: using Voyage embeddings");
    return createVoyageEmbeddingProvider({ apiKey: env.VOYAGE_API_KEY });
  }
  if (env.OPENAI_API_KEY) {
    logger.info({ provider: "openai" }, "AI facade: using OpenAI embeddings");
    return createOpenAiEmbeddingProvider({ apiKey: env.OPENAI_API_KEY });
  }
  logger.warn("AI facade: no embedding API key present — using FakeEmbeddingProvider; semantic search quality will be near-random.");
  return createFakeEmbeddingProvider({ dimensions: 1536 });
}

const chunker = createCharacterWindowChunker({ targetChars: 1600, overlapChars: 200 });
const embeddings = selectEmbeddings();

const store: VectorStore = createPgVectorStore({
  pool: pgPool,
  tableName: env.VA_VECTOR_TABLE,
  dimensions: embeddings.dimensions,
});

export const rag: RagProvider = createVectorRagProvider({
  name: "virtualassistant-rag",
  chunker,
  embeddings,
  store,
});

/**
 * Convenience: return the DDL a product can run once to provision the vector table + HNSW index +
 * JSONB GIN index. In dev this is called by `ensureVectorSchema()` below; in production use your
 * migration tool and run these statements explicitly so the DBA can review them.
 */
export function vectorSchemaSql(): string[] {
  return allSchemaSql({ tableName: env.VA_VECTOR_TABLE, dimensions: embeddings.dimensions });
}

/**
 * Create the vector-store table + indexes if they don't yet exist. Idempotent (every statement is
 * `IF NOT EXISTS`). Dev-convenience only; for production, run the same statements from your
 * migration tool.
 */
export async function ensureVectorSchema(): Promise<void> {
  for (const sql of vectorSchemaSql()) {
    await pgPool.query(sql);
  }
  logger.info({ table: env.VA_VECTOR_TABLE, dimensions: embeddings.dimensions }, "vector schema ensured");
}

export function dimensions(): number {
  return embeddings.dimensions;
}
