-- Add QUEUED and PENDING_APPROVAL to AgentTaskStatus enum
ALTER TYPE "AgentTaskStatus" ADD VALUE IF NOT EXISTS 'QUEUED';
ALTER TYPE "AgentTaskStatus" ADD VALUE IF NOT EXISTS 'PENDING_APPROVAL';

-- Add repoPath to Ticket
ALTER TABLE "Ticket" ADD COLUMN IF NOT EXISTS "repoPath" TEXT;

-- Add autoDispatch to AgentTask
ALTER TABLE "AgentTask" ADD COLUMN IF NOT EXISTS "autoDispatch" BOOLEAN NOT NULL DEFAULT false;
