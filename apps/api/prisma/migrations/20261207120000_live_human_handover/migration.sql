-- CreateEnum
CREATE TYPE "agent_conversation_mode" AS ENUM ('agent', 'waiting', 'human');

-- CreateEnum
CREATE TYPE "agent_handover_status" AS ENUM ('open', 'taken', 'ended');

-- CreateEnum
CREATE TYPE "agent_handover_outcome" AS ENUM ('no_one_available', 'timed_out', 'visitor_left', 'closed_by_member', 'idle_closed');

-- CreateEnum
CREATE TYPE "agent_conversation_message_kind" AS ENUM ('visitor', 'member', 'event');

-- AlterTable
ALTER TABLE "agent_conversations" ADD COLUMN     "assigned_user_id" UUID,
ADD COLUMN     "last_live_message_at" TIMESTAMPTZ(6),
ADD COLUMN     "mode" "agent_conversation_mode" NOT NULL DEFAULT 'agent';

-- AlterTable
ALTER TABLE "agents" ADD COLUMN     "live_chat" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "live_chat_wait_seconds" INTEGER NOT NULL DEFAULT 120;

-- CreateTable
CREATE TABLE "team_member_presence" (
    "team_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "available" BOOLEAN NOT NULL DEFAULT false,
    "last_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_input_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "team_member_presence_pkey" PRIMARY KEY ("team_id","user_id")
);

-- CreateTable
CREATE TABLE "agent_handovers" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "team_id" UUID NOT NULL,
    "agent_id" UUID NOT NULL,
    "conversation_id" UUID NOT NULL,
    "run_id" UUID,
    "reason" TEXT NOT NULL DEFAULT '',
    "status" "agent_handover_status" NOT NULL DEFAULT 'open',
    "outcome" "agent_handover_outcome",
    "taken_by" UUID,
    "requested_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "taken_at" TIMESTAMPTZ(6),
    "ended_at" TIMESTAMPTZ(6),

    CONSTRAINT "agent_handovers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_conversation_messages" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "team_id" UUID NOT NULL,
    "conversation_id" UUID NOT NULL,
    "handover_id" UUID,
    "kind" "agent_conversation_message_kind" NOT NULL,
    "user_id" UUID,
    "content" TEXT NOT NULL DEFAULT '',
    "event" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_conversation_messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "idx_agent_handovers_inbox" ON "agent_handovers"("team_id", "status", "requested_at");

-- CreateIndex
CREATE INDEX "idx_agent_handovers_conversation" ON "agent_handovers"("conversation_id");

-- CreateIndex
CREATE INDEX "idx_agent_conversation_messages_conversation" ON "agent_conversation_messages"("conversation_id", "created_at");

-- AddForeignKey
ALTER TABLE "agent_conversations" ADD CONSTRAINT "agent_conversations_assigned_user_id_fkey" FOREIGN KEY ("assigned_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "team_member_presence" ADD CONSTRAINT "team_member_presence_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "teams"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "team_member_presence" ADD CONSTRAINT "team_member_presence_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_handovers" ADD CONSTRAINT "agent_handovers_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "teams"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_handovers" ADD CONSTRAINT "agent_handovers_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_handovers" ADD CONSTRAINT "agent_handovers_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "agent_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_handovers" ADD CONSTRAINT "agent_handovers_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "agent_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_handovers" ADD CONSTRAINT "agent_handovers_taken_by_fkey" FOREIGN KEY ("taken_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_conversation_messages" ADD CONSTRAINT "agent_conversation_messages_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "teams"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_conversation_messages" ADD CONSTRAINT "agent_conversation_messages_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "agent_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_conversation_messages" ADD CONSTRAINT "agent_conversation_messages_handover_id_fkey" FOREIGN KEY ("handover_id") REFERENCES "agent_handovers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_conversation_messages" ADD CONSTRAINT "agent_conversation_messages_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

