import { z } from 'zod';

/** Most traces one bulk-delete call may name; bounds the audit row and the delete's lock time. */
export const MAX_DELETE_IDS = 1000;

/**
 * Body of `POST /traces/delete`: exactly one of `ids` (trace ids or caller-chosen
 * trace ids, UUIDs as the columns are `uuid`) or `userId` (an end user's id).
 */
export const DeleteTracesSchema = z.union([
  z.object({ ids: z.array(z.string().uuid()).min(1).max(MAX_DELETE_IDS) }).strict(),
  z.object({ userId: z.string().min(1) }).strict(),
]);

export type DeleteTracesBody = z.infer<typeof DeleteTracesSchema>;
