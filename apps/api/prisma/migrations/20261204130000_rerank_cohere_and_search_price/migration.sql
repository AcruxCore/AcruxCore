-- Rerank on Cohere's own API, and a per-search price for rerank models billed per search
-- (phase-6-faq Q8).

-- AlterEnum: a Cohere connection holds the team's own Cohere key and serves rerank models only.
ALTER TYPE "provider_kind" ADD VALUE 'cohere';

-- AlterTable: USD per 1,000 searches. Null for every existing model, which keeps its cost as before.
ALTER TABLE "gateway_models" ADD COLUMN "search_price_per_k" DECIMAL(12,4);
