-- A team's active knowledge bases have unique names: an agent exposes each attached base as a
-- search_<name> / query_<name> tool. The service checked the name before inserting, so two
-- concurrent creates or renames to one name both succeeded. Soft-deleted bases keep their
-- name and do not count, so the index is partial. Raw SQL because Prisma's schema cannot
-- express a partial unique index.

-- Any active duplicates such a race left behind keep the oldest base's name; each later one
-- gets the start of its id appended (" (1a2b3c4d)"), so the new name cannot clash with another
-- in practice.
WITH ranked AS (
  SELECT "id", "name",
         row_number() OVER (PARTITION BY "team_id", "name" ORDER BY "created_at", "id") AS n
  FROM "knowledge_bases"
  WHERE "deleted_at" IS NULL
)
UPDATE "knowledge_bases" AS kb
SET "name" = ranked."name" || ' (' || left(kb."id"::text, 8) || ')'
FROM ranked
WHERE kb."id" = ranked."id" AND ranked.n > 1;

CREATE UNIQUE INDEX "uq_knowledge_bases_team_name_active" ON "knowledge_bases"("team_id", "name") WHERE "deleted_at" IS NULL;
