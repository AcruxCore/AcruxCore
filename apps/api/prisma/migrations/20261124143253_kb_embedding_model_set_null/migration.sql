-- DropForeignKey
ALTER TABLE "knowledge_bases" DROP CONSTRAINT "knowledge_bases_embedding_model_id_fkey";

-- AlterTable
ALTER TABLE "knowledge_bases" ALTER COLUMN "embedding_model_id" DROP NOT NULL;

-- AddForeignKey
ALTER TABLE "knowledge_bases" ADD CONSTRAINT "knowledge_bases_embedding_model_id_fkey" FOREIGN KEY ("embedding_model_id") REFERENCES "gateway_models"("id") ON DELETE SET NULL ON UPDATE CASCADE;
