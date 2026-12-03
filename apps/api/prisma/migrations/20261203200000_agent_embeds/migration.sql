-- AlterEnum
ALTER TYPE "agent_run_source" ADD VALUE 'widget';

-- AlterTable
ALTER TABLE "agent_conversations" ADD COLUMN "visitor_hash" TEXT;

-- CreateTable
CREATE TABLE "agent_embeds" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "team_id" UUID NOT NULL,
    "agent_id" UUID NOT NULL,
    "public_id" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "allowed_domains" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "title" TEXT NOT NULL DEFAULT '',
    "greeting" TEXT NOT NULL DEFAULT '',
    "color" TEXT NOT NULL DEFAULT '#4f46e5',
    "messages_per_hour" INTEGER NOT NULL DEFAULT 20,
    "virtual_key_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_embeds_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "idx_agent_conversations_visitor" ON "agent_conversations"("agent_id", "visitor_hash");
CREATE UNIQUE INDEX "agent_embeds_agent_id_key" ON "agent_embeds"("agent_id");
CREATE UNIQUE INDEX "agent_embeds_public_id_key" ON "agent_embeds"("public_id");
CREATE INDEX "idx_agent_embeds_team" ON "agent_embeds"("team_id");

-- AddForeignKey
ALTER TABLE "agent_embeds" ADD CONSTRAINT "agent_embeds_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "teams"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "agent_embeds" ADD CONSTRAINT "agent_embeds_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "agent_embeds" ADD CONSTRAINT "agent_embeds_virtual_key_id_fkey" FOREIGN KEY ("virtual_key_id") REFERENCES "virtual_keys"("id") ON DELETE SET NULL ON UPDATE CASCADE;
