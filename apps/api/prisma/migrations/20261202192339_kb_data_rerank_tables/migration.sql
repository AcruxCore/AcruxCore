-- CreateEnum
CREATE TYPE "knowledge_base_kind" AS ENUM ('documents', 'tables');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AuditEvent" ADD VALUE 'knowledge_document_updated';
ALTER TYPE "AuditEvent" ADD VALUE 'knowledge_chunk_updated';
ALTER TYPE "AuditEvent" ADD VALUE 'knowledge_chunk_deleted';

-- AlterTable
ALTER TABLE "knowledge_bases" ADD COLUMN     "decider_model_id" UUID,
ADD COLUMN     "decider_threshold" DOUBLE PRECISION NOT NULL DEFAULT 0.5,
ADD COLUMN     "kind" "knowledge_base_kind" NOT NULL DEFAULT 'documents',
ADD COLUMN     "rerank" BOOLEAN NOT NULL DEFAULT false,
ALTER COLUMN "dimensions" DROP NOT NULL;

-- AlterTable
ALTER TABLE "knowledge_chunks" ADD COLUMN     "edited" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "knowledge_documents" ADD COLUMN     "columns" JSONB,
ADD COLUMN     "indexed_hash" TEXT,
ADD COLUMN     "row_count" INTEGER,
ADD COLUMN     "table_name" TEXT;

-- AddForeignKey
ALTER TABLE "knowledge_bases" ADD CONSTRAINT "knowledge_bases_decider_model_id_fkey" FOREIGN KEY ("decider_model_id") REFERENCES "gateway_models"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Backfill: every document already indexed was indexed from its current content.
UPDATE "knowledge_documents" SET "indexed_hash" = "content_hash" WHERE "status" = 'ready';
