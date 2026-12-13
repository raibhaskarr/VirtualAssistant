-- User: agent support
ALTER TABLE "User" ADD COLUMN "isAgent" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "User" ADD COLUMN "agentType" TEXT;

-- Ticket: parent-child tree + agent tracking
ALTER TABLE "Ticket" ADD COLUMN "parentTicketId" UUID;
ALTER TABLE "Ticket" ADD CONSTRAINT "Ticket_parentTicketId_fkey"
  FOREIGN KEY ("parentTicketId") REFERENCES "Ticket"(id)
  ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE "Ticket" ADD COLUMN "agentIteration" INTEGER NOT NULL DEFAULT 0;
CREATE INDEX "Ticket_parentTicketId_idx" ON "Ticket"("parentTicketId");

-- Signal: replace processed+TicketSignal with direct ticketId + dropped
ALTER TABLE "Signal" ADD COLUMN "ticketId" UUID;
ALTER TABLE "Signal" ADD CONSTRAINT "Signal_ticketId_fkey"
  FOREIGN KEY ("ticketId") REFERENCES "Ticket"(id) ON DELETE SET NULL;
ALTER TABLE "Signal" ADD COLUMN "dropped" BOOLEAN NOT NULL DEFAULT false;
-- Migrate: signals that were processed=true and have no ticket link → mark dropped=false (they are history, not dropped)
-- Keep processed column temporarily for safe rollout, we stop writing it
CREATE INDEX "Signal_dropped_createdAt_idx" ON "Signal"("dropped", "createdAt");
CREATE INDEX "Signal_ticketId_idx" ON "Signal"("ticketId");

-- Drop TicketSignal join table
DROP TABLE IF EXISTS "TicketSignal";

-- AgentTask: link to ticket + store agent name + worktree path
ALTER TABLE "AgentTask" ADD COLUMN "ticketId" UUID;
ALTER TABLE "AgentTask" ADD CONSTRAINT "AgentTask_ticketId_fkey"
  FOREIGN KEY ("ticketId") REFERENCES "Ticket"(id) ON DELETE SET NULL;
ALTER TABLE "AgentTask" ADD COLUMN "agentName" TEXT NOT NULL DEFAULT 'claude-code';
ALTER TABLE "AgentTask" ADD COLUMN "worktreePath" TEXT;
