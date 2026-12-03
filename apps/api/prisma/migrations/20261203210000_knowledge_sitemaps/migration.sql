-- CreateEnum
CREATE TYPE "knowledge_document_source" AS ENUM ('upload', 'sitemap', 'push');

-- CreateEnum
CREATE TYPE "knowledge_crawl_status" AS ENUM ('idle', 'queued', 'running');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AuditEvent" ADD VALUE 'knowledge_sitemap_saved';
ALTER TYPE "AuditEvent" ADD VALUE 'knowledge_sitemap_deleted';

-- AlterEnum
ALTER TYPE "knowledge_document_status" ADD VALUE 'needs_content';

-- AlterTable
ALTER TABLE "knowledge_documents" ADD COLUMN     "fetched_at" TIMESTAMPTZ(6),
ADD COLUMN     "sitemap_lastmod" TIMESTAMPTZ(6),
ADD COLUMN     "source" "knowledge_document_source" NOT NULL DEFAULT 'upload',
ADD COLUMN     "source_url" TEXT;

-- CreateTable
CREATE TABLE "knowledge_sitemaps" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "team_id" UUID NOT NULL,
    "knowledge_base_id" UUID NOT NULL,
    "url" TEXT NOT NULL,
    "max_pages" INTEGER NOT NULL DEFAULT 200,
    "refresh_hours" INTEGER,
    "status" "knowledge_crawl_status" NOT NULL DEFAULT 'idle',
    "requested_at" TIMESTAMPTZ(6),
    "full_requested" BOOLEAN NOT NULL DEFAULT false,
    "started_at" TIMESTAMPTZ(6),
    "finished_at" TIMESTAMPTZ(6),
    "last_error" TEXT,
    "last_summary" JSONB,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "knowledge_sitemaps_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "knowledge_sitemaps_knowledge_base_id_key" ON "knowledge_sitemaps"("knowledge_base_id");

-- CreateIndex
CREATE INDEX "idx_knowledge_sitemaps_due" ON "knowledge_sitemaps"("refresh_hours", "finished_at");

-- CreateIndex
CREATE UNIQUE INDEX "uq_knowledge_documents_source_url" ON "knowledge_documents"("knowledge_base_id", "source_url");

-- AddForeignKey
ALTER TABLE "knowledge_sitemaps" ADD CONSTRAINT "knowledge_sitemaps_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "teams"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knowledge_sitemaps" ADD CONSTRAINT "knowledge_sitemaps_knowledge_base_id_fkey" FOREIGN KEY ("knowledge_base_id") REFERENCES "knowledge_bases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

