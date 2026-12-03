-- Query-time search settings move from the base to each agent's attachment of it.
ALTER TABLE "knowledge_bases" DROP CONSTRAINT "knowledge_bases_decider_model_id_fkey";

ALTER TABLE "knowledge_bases" DROP COLUMN "decider_model_id",
DROP COLUMN "decider_threshold",
DROP COLUMN "rerank";

ALTER TABLE "agent_knowledge_bases" ADD COLUMN     "decider_model_id" UUID,
ADD COLUMN     "decider_threshold" DOUBLE PRECISION NOT NULL DEFAULT 0.5,
ADD COLUMN     "rerank_model" TEXT;

ALTER TABLE "agent_knowledge_bases" ADD CONSTRAINT "agent_knowledge_bases_decider_model_id_fkey" FOREIGN KEY ("decider_model_id") REFERENCES "gateway_models"("id") ON DELETE SET NULL ON UPDATE CASCADE;
