-- Signal: remove dropped status, add notes field
ALTER TABLE "Signal" DROP COLUMN IF EXISTS "dropped";
ALTER TABLE "Signal" ADD COLUMN "notes" TEXT;

-- Replace dropped index with a simple createdAt index
DROP INDEX IF EXISTS "Signal_dropped_createdAt_idx";
CREATE INDEX IF NOT EXISTS "Signal_userId_createdAt_idx" ON "Signal"("userId", "createdAt");
