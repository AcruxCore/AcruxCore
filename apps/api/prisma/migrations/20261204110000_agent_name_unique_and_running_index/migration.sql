-- Agent names are unique per team among active agents. The service checked before
-- inserting, but two concurrent creates (or a create and a rename) both passed the
-- check, and POST /agents/:name/runs then picked either agent.
--
-- Any active duplicates left by that race are renamed first, keeping the oldest agent's
-- name: "Support" becomes "Support (1a2b3c4d)", the first 8 characters of its id.
UPDATE "agents" AS a
SET "name" = a."name" || ' (' || left(a."id"::text, 8) || ')'
WHERE a."deleted_at" IS NULL
  AND EXISTS (
    SELECT 1 FROM "agents" AS b
    WHERE b."team_id" = a."team_id"
      AND b."name" = a."name"
      AND b."deleted_at" IS NULL
      AND (b."created_at", b."id") < (a."created_at", a."id")
  );

CREATE UNIQUE INDEX "uq_agents_team_name" ON "agents"("team_id", "name") WHERE "deleted_at" IS NULL;

-- The abandoned-run sweep (failStaleRuns) looks for status = 'running' AND started_at <
-- cutoff across all teams every few minutes. Only a handful of rows are ever running, so a
-- partial index keeps that a lookup instead of a scan of every run ever made.
CREATE INDEX "idx_agent_runs_running" ON "agent_runs"("started_at") WHERE "status" = 'running';
