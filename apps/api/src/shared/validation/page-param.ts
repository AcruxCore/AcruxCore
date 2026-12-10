import { z } from 'zod';

/**
 * Highest `page` a paginated list accepts.
 *
 * Without a ceiling a caller could send `page=999999999999999999999999`, which
 * passed validation and failed in the database instead: Postgres refuses an
 * OFFSET past bigint and Prisma refuses a `skip` past 64 bits, and either one
 * surfaced as a 500. At the largest page size any list allows (100) this still
 * reaches row ten million, far past any list a person pages through.
 */
export const MAX_PAGE = 100_000;

/**
 * The `page` query parameter every paginated list shares: a whole number from 1
 * to {@link MAX_PAGE}, default 1. A factory rather than one shared schema so each
 * caller gets its own instance to chain on.
 *
 * @returns A Zod schema that coerces the query string to a number.
 */
export function pageParam() {
  return z.coerce.number().int().min(1).max(MAX_PAGE).default(1);
}
