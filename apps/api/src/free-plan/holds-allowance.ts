/**
 * Whether a document holds free-plan content allowance. Everything stored counts except a
 * document that failed with no chunks: it was never read (a fetch error, a PDF over the page cap).
 * A page indexed earlier that fails a refresh keeps its chunks, so it keeps counting. Any path
 * that moves a document that holds none back to `pending` takes allowance first.
 *
 * @param doc - The document's status and chunk count.
 * @returns False only for a `failed` document with no chunks.
 */
export function holdsAllowance(doc: { status: string; chunkCount: number }): boolean {
  return !(doc.status === 'failed' && doc.chunkCount === 0);
}

/** The Prisma filter for documents that hold allowance (see {@link holdsAllowance}). */
export const HOLDS_ALLOWANCE = { NOT: { status: 'failed', chunkCount: 0 } } as const;
