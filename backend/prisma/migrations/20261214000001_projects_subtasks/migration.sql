-- CreateTable Project
CREATE TABLE "Project" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "userId" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL DEFAULT '',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Project_pkey" PRIMARY KEY ("id")
);

-- CreateTable ProjectRepo
CREATE TABLE "ProjectRepo" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "projectId" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "path" TEXT NOT NULL,
  "remoteUrl" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ProjectRepo_pkey" PRIMARY KEY ("id")
);

-- Add columns to AgentTask
ALTER TABLE "AgentTask" ADD COLUMN "number" INTEGER;
ALTER TABLE "AgentTask" ADD COLUMN "parentTaskId" UUID;
ALTER TABLE "AgentTask" ADD COLUMN "projectId" UUID;

-- Backfill number for existing tasks (assign sequential per user)
WITH numbered AS (
  SELECT id, ROW_NUMBER() OVER (PARTITION BY "userId" ORDER BY "createdAt") AS rn
  FROM "AgentTask"
)
UPDATE "AgentTask" SET "number" = numbered.rn
FROM numbered WHERE "AgentTask".id = numbered.id;

-- Make number NOT NULL after backfill
ALTER TABLE "AgentTask" ALTER COLUMN "number" SET NOT NULL;

-- Add projectId to Ticket
ALTER TABLE "Ticket" ADD COLUMN "projectId" UUID;

-- Indexes and FKs
CREATE INDEX "Project_userId_idx" ON "Project"("userId");
CREATE INDEX "ProjectRepo_projectId_idx" ON "ProjectRepo"("projectId");
CREATE INDEX "AgentTask_parentTaskId_idx" ON "AgentTask"("parentTaskId");
CREATE UNIQUE INDEX "AgentTask_userId_number_key" ON "AgentTask"("userId", "number");

ALTER TABLE "Project" ADD CONSTRAINT "Project_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProjectRepo" ADD CONSTRAINT "ProjectRepo_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentTask" ADD CONSTRAINT "AgentTask_parentTaskId_fkey" FOREIGN KEY ("parentTaskId") REFERENCES "AgentTask"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "AgentTask" ADD CONSTRAINT "AgentTask_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Ticket" ADD CONSTRAINT "Ticket_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;
