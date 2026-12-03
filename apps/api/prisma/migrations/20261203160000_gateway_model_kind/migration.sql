-- CreateEnum
CREATE TYPE "gateway_model_kind" AS ENUM ('chat', 'embedding', 'decision');

-- AlterTable
ALTER TABLE "gateway_models" ADD COLUMN     "kind" "gateway_model_kind" NOT NULL DEFAULT 'chat';

-- Backfill: a model a knowledge base embeds with is an embedding model, and a model an
-- agent's knowledge-base attachment uses as its decider is a decision model (phase-6-faq Q14).
UPDATE "gateway_models" SET "kind" = 'embedding'
WHERE "id" IN (SELECT "embedding_model_id" FROM "knowledge_bases" WHERE "embedding_model_id" IS NOT NULL);

UPDATE "gateway_models" SET "kind" = 'decision'
WHERE "id" IN (SELECT "decider_model_id" FROM "agent_knowledge_bases" WHERE "decider_model_id" IS NOT NULL);
