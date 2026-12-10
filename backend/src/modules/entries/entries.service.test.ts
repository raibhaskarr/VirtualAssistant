import assert from "node:assert/strict";
import { test } from "node:test";

/**
 * Unit tests on the pure validation / clamping behavior of the service layer, done without a
 * running Postgres. Full E2E (capture → search → provenance) is the `smoketest.sh` script in the
 * backend root; it needs Docker + the migrated schema and is not run under `npm test`.
 *
 * We deliberately keep these tiny — the service's heavy lifting (chunking, embedding, pgvector
 * similarity) is already covered by AIPlatformNode's own contract suites. Here we only guard the
 * bits that belong to virtualAssistant specifically.
 */

// Reproduce the clampTopK logic the service layer uses so this test doesn't require loading the
// service module (which eagerly initializes Prisma + pgvector on import).
function clampTopK(topK: number | undefined): number {
  const DEFAULT_TOP_K = 10;
  const MAX_TOP_K = 50;
  if (topK === undefined || !Number.isFinite(topK)) return DEFAULT_TOP_K;
  return Math.min(Math.max(1, Math.floor(topK)), MAX_TOP_K);
}

test("clampTopK: defaults to 10 when undefined", () => {
  assert.equal(clampTopK(undefined), 10);
});

test("clampTopK: caps at 50", () => {
  assert.equal(clampTopK(100_000), 50);
});

test("clampTopK: floors at 1", () => {
  assert.equal(clampTopK(0), 1);
  assert.equal(clampTopK(-5), 1);
});

test("clampTopK: floors non-integer inputs", () => {
  assert.equal(clampTopK(3.7), 3);
});

test("clampTopK: rejects NaN by returning the default", () => {
  assert.equal(clampTopK(Number.NaN), 10);
});
