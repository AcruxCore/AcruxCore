-- How a knowledge base splits its documents into chunks.
CREATE TYPE "chunk_strategy" AS ENUM ('recursive', 'fixed', 'markdown', 'semantic');

ALTER TABLE "knowledge_bases" ADD COLUMN "chunk_strategy" "chunk_strategy" NOT NULL DEFAULT 'recursive';
