-- AlterTable
ALTER TABLE "agent_runs" ADD COLUMN     "free_model" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "gateway_models" ADD COLUMN     "managed" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "provider_connections" ADD COLUMN     "managed" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "verified_at" TIMESTAMPTZ(6),
ALTER COLUMN "secret_ciphertext" DROP NOT NULL;

-- CreateIndex
CREATE INDEX "idx_agent_runs_team_free_model" ON "agent_runs"("team_id", "free_model", "started_at");

