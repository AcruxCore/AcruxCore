-- At most one handover per conversation is active (open or taken). Prisma cannot express a
-- partial unique index, so it lives here.
CREATE UNIQUE INDEX "uniq_agent_handovers_active" ON "agent_handovers"("conversation_id") WHERE "status" IN ('open', 'taken');
