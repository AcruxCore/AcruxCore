import { z } from 'zod';

/** Most files a tables base holds. */
export const MAX_TABLE_FILES = 20;
/** Most bytes all of a tables base's files may total (50 MB). */
export const MAX_TABLES_TOTAL_BYTES = 50 * 1024 * 1024;
/** Longest description `describeForTool` returns, in characters. */
export const MAX_TABLES_DESCRIPTION_CHARS = 8000;
export { SAMPLE_ROWS } from './sample-rows';

/** Query string of `GET …/documents/:docId/rows`. */
export const RowsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1, 'limit must be 1 to 200').max(200, 'limit must be 1 to 200').default(50),
  offset: z.coerce.number().int().min(0, 'offset must be 0 or more').default(0),
});

/** Body of `POST /knowledge-bases/:id/query`. */
export const QueryTablesSchema = z.object({
  sql: z.string().min(1, 'sql is required').max(20000, 'sql is longer than 20000 characters'),
});

/**
 * Body of `POST …/rows` and `PATCH …/rows/:rowNumber`. `values` maps column name to value
 * (text, number, boolean or null); the service checks the names and types. `expectedHash` is
 * the `contentHash` the client last saw.
 */
export const RowEditSchema = z.object({
  values: z.record(z.string(), z.unknown()),
  expectedHash: z.string().min(1, 'expectedHash is required').max(128),
});

/** Query string of `DELETE …/rows/:rowNumber`. */
export const DeleteRowQuerySchema = z.object({
  expectedHash: z.string().min(1, 'expectedHash is required').max(128),
});

/** The `:rowNumber` path parameter: a 0-based row position. */
export const RowNumberSchema = z
  .string()
  .regex(/^\d{1,15}$/, 'rowNumber must be a whole number, 0 or more')
  .transform(Number);
