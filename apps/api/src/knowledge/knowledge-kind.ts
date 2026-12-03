import { AppError } from '../shared/errors';
import type { DocumentsBase, KnowledgeBaseWithStats } from './knowledge.types';

/**
 * Refuses a documents-only operation (search, chunks, document text, ingest settings) on a
 * tables base.
 *
 * @param kb - The loaded base.
 * @param what - The operation, for the message ("Search", "Chunks").
 * @returns `kb`, narrowed to a documents base whose model and vector size are set.
 * @throws {AppError} 400 `KB_KIND_MISMATCH` for a tables base.
 * @throws {Error} A documents base with no model or dimensions, which only a broken row has.
 */
export function assertDocumentsBase(kb: KnowledgeBaseWithStats, what: string): DocumentsBase {
  if (kb.kind === 'tables') {
    throw new AppError(
      `"${kb.name}" is a tables base. ${what} applies to documents bases only; use the base's rows and query routes.`,
      400,
      'KB_KIND_MISMATCH',
    );
  }
  if (!kb.embeddingModelId || !kb.embeddingModel || kb.dimensions === null) {
    throw new Error(`Knowledge base ${kb.id} has no embedding model.`);
  }
  return kb as DocumentsBase;
}

/**
 * Refuses a tables-only operation (rows, SQL query) on a documents base.
 *
 * @param kb - The loaded base.
 * @throws {AppError} 400 `KB_KIND_MISMATCH` for a documents base.
 */
export function assertTablesBase(kb: KnowledgeBaseWithStats): void {
  if (kb.kind !== 'tables') {
    throw new AppError(`"${kb.name}" is a documents base. Rows and SQL queries apply to tables bases only.`, 400, 'KB_KIND_MISMATCH');
  }
}
