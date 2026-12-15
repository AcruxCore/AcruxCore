-- Finds one end user's traces for the userId filter and delete. CONCURRENTLY so building
-- it on the largest table does not block trace writes; it must be the only statement in
-- its migration, because CONCURRENTLY cannot run inside a transaction block.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_traces_team_user" ON "traces" ("team_id", "user_id");
