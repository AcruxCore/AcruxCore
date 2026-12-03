-- A table name is unique inside its tables base, so two concurrent uploads cannot both claim it.
CREATE UNIQUE INDEX "uq_knowledge_documents_table_name" ON "knowledge_documents"("knowledge_base_id", "table_name") WHERE "table_name" IS NOT NULL;

-- The first three rows of a table, as JSON arrays, kept for the query tool's description.
ALTER TABLE "knowledge_documents" ADD COLUMN "sample_rows" JSONB;
