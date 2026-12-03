-- Rerank runs on the team's own provider connection and a gateway model of kind `rerank`,
-- not on a platform key (phase-6-faq Q8).

-- AlterEnum: a Jina connection holds the team's own Jina key.
ALTER TYPE "provider_kind" ADD VALUE 'jina';

-- AlterEnum: a rerank model is a gateway model of this kind.
ALTER TYPE "gateway_model_kind" ADD VALUE 'rerank';

-- AlterTable: an attachment names its rerank model by id, like its decider.
-- Data: an existing attachment's `rerank_model` held a Jina model name used with the platform
-- key. No team has a rerank model to point at yet, so it becomes null (rerank off); the owner
-- picks a rerank model again after adding a Jina connection.
ALTER TABLE "agent_knowledge_bases" DROP COLUMN "rerank_model",
ADD COLUMN     "rerank_model_id" UUID;

-- AddForeignKey: deleting the rerank model turns rerank off for the attachment.
ALTER TABLE "agent_knowledge_bases" ADD CONSTRAINT "agent_knowledge_bases_rerank_model_id_fkey" FOREIGN KEY ("rerank_model_id") REFERENCES "gateway_models"("id") ON DELETE SET NULL ON UPDATE CASCADE;
