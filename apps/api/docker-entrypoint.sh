#!/bin/sh
# Entrypoint for the API container.
#
# Applies any pending Prisma migrations against the configured database, then
# starts the Express server. `migrate deploy` is idempotent — it only runs
# migrations that have not been applied yet — so it is safe on every boot.
set -e

echo "[api] Applying database migrations (prisma migrate deploy)..."
if ! npx prisma migrate deploy --schema=apps/api/prisma/schema.prisma; then
  # The one migration failure a fresh self-host is likely to hit: knowledge bases
  # need the pgvector extension, and a stock postgres image does not ship it.
  # Prisma records the failed attempt, so later boots fail with P3009 until it is
  # marked rolled back; the hint covers both messages.
  echo "[api] Migrations failed. If the error above says extension \"vector\" is not available," >&2
  echo "[api] or that 20261124132614_agent_platform failed, this Postgres has no pgvector." >&2
  echo "[api] Install it (the pgvector/pgvector image has it; or see" >&2
  echo "[api] https://github.com/pgvector/pgvector#installation), then run once:" >&2
  echo "[api]   npx prisma migrate resolve --rolled-back 20261124132614_agent_platform --schema=apps/api/prisma/schema.prisma" >&2
  echo "[api] and restart." >&2
  exit 1
fi

echo "[api] Starting server..."
exec node apps/api/dist/server.js
