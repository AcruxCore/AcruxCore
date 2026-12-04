-- CreateEnum
CREATE TYPE "agent_lead_status" AS ENUM ('new', 'contacted', 'closed');

-- AlterTable
ALTER TABLE "agents" ADD COLUMN     "lead_capture" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "lead_settings" JSONB NOT NULL DEFAULT '{"contact":"email","fields":[]}';

-- CreateTable
CREATE TABLE "agent_leads" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "team_id" UUID NOT NULL,
    "agent_id" UUID NOT NULL,
    "conversation_id" UUID,
    "run_id" UUID,
    "trace_id" UUID,
    "email" TEXT,
    "phone" TEXT,
    "name" TEXT,
    "topic" TEXT NOT NULL,
    "handoff" BOOLEAN NOT NULL DEFAULT false,
    "details" JSONB NOT NULL DEFAULT '{}',
    "status" "agent_lead_status" NOT NULL DEFAULT 'new',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_leads_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "idx_agent_leads_agent" ON "agent_leads"("agent_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "idx_agent_leads_conversation" ON "agent_leads"("conversation_id");

-- CreateIndex
CREATE INDEX "idx_agent_leads_run" ON "agent_leads"("run_id");

-- AddForeignKey
ALTER TABLE "agent_leads" ADD CONSTRAINT "agent_leads_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "teams"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_leads" ADD CONSTRAINT "agent_leads_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_leads" ADD CONSTRAINT "agent_leads_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "agent_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_leads" ADD CONSTRAINT "agent_leads_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "agent_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- A lead always has a way to reach the visitor (Prisma cannot express this).
ALTER TABLE "agent_leads" ADD CONSTRAINT "agent_leads_contact_present" CHECK ("email" IS NOT NULL OR "phone" IS NOT NULL);
