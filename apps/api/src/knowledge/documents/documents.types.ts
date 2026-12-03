import { z } from 'zod';
import type { KnowledgeDocument } from '@prisma/client';
import { WebUrlSchema } from '../website/website.types';

/** Largest file a knowledge base accepts, in bytes (10 MB). */
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;
/** Most files one upload request may carry. */
export const MAX_FILES_PER_UPLOAD = 20;

/** Message for pasted, pushed or edited text over {@link MAX_DOCUMENT_BYTES}. */
export const TEXT_TOO_LARGE = 'text is larger than 10 MB';

/** Document text of at most {@link MAX_DOCUMENT_BYTES} as UTF-8, the same limit as an uploaded file. */
const DocumentTextSchema = z.string().refine((t) => Buffer.byteLength(t) <= MAX_DOCUMENT_BYTES, TEXT_TOO_LARGE);

/**
 * JSON body of `POST /knowledge-bases/:id/documents` for pasted text. With `sourceUrl` it is a
 * page the team scraped itself: it creates or replaces the document with that URL, and
 * `filename` may be left out.
 */
export const PasteDocumentSchema = z
  .object({
    filename: z.string().trim().min(1, 'filename is required').max(255).optional(),
    text: DocumentTextSchema,
    sourceUrl: WebUrlSchema.optional(),
  })
  .refine((b) => b.filename !== undefined || b.sourceUrl !== undefined, { message: 'filename is required', path: ['filename'] });
export type PasteDocumentDto = z.infer<typeof PasteDocumentSchema>;

/** JSON body of `PATCH /knowledge-bases/:id/documents/:docId`: rename, replace the text, or both. */
export const UpdateDocumentSchema = z
  .object({
    filename: z.string().trim().min(1, 'filename is required').max(255),
    text: DocumentTextSchema,
  })
  .partial()
  .refine((b) => b.filename !== undefined || b.text !== undefined, { message: 'Send filename, text, or both.' });
export type UpdateDocumentDto = z.infer<typeof UpdateDocumentSchema>;

/** Most characters one chunk's text may have. */
export const MAX_CHUNK_CHARS = 20000;

/** JSON body of `PATCH …/chunks/:chunkId`. */
export const UpdateChunkSchema = z.object({
  content: z.string().trim().min(1, 'content is required').max(MAX_CHUNK_CHARS),
});

/** One file to store, after upload or paste, before extraction. */
export interface IncomingDocument {
  filename: string;
  /** Raw bytes for an upload; absent for pasted text. */
  buffer?: Buffer;
  /** Pasted text; absent for an upload. */
  text?: string;
  sizeBytes: number;
}

/** A document as the API returns it: everything but its text. */
export interface KnowledgeDocumentDto {
  id: string;
  knowledgeBaseId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  /** SHA-256 of the stored text. Tables: send it back as `expectedHash` when editing rows. */
  contentHash: string;
  status: string;
  error: string | null;
  chunkCount: number;
  /** True when the text was changed after the chunks search uses were built (they are the previous version). */
  searchUsesPreviousVersion: boolean;
  /** Tables bases: the SQL table this file is. Null for a documents base. */
  tableName: string | null;
  /** Tables bases: column names and DuckDB types. Null for a documents base. */
  columns: Array<{ name: string; type: string }> | null;
  /** Tables bases: data rows, header excluded. Null for a documents base. */
  rowCount: number | null;
  /** `upload` (a file or pasted text), `sitemap` (read by the crawler) or `push` (sent for a URL). */
  source: string;
  /** The web page this document is; null for an upload. */
  sourceUrl: string | null;
  /** When the crawler last fetched the page or found it unchanged; null for others. */
  fetchedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A document with its full text, as `GET …/documents/:docId` returns it. */
export type KnowledgeDocumentWithText = KnowledgeDocumentDto & { text: string };

/**
 * @param row - A document row, with or without its text.
 * @returns The API shape, which never carries the text.
 */
export function toDocumentDto(row: Omit<KnowledgeDocument, 'text'>): KnowledgeDocumentDto {
  return {
    id: row.id,
    knowledgeBaseId: row.knowledgeBaseId,
    filename: row.filename,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    contentHash: row.contentHash,
    status: row.status,
    error: row.error,
    chunkCount: row.chunkCount,
    searchUsesPreviousVersion: row.indexedHash !== null && row.indexedHash !== row.contentHash,
    tableName: row.tableName,
    columns: row.columns as KnowledgeDocumentDto['columns'], // written only by the tables upload, as [{name, type}]
    rowCount: row.rowCount,
    source: row.source,
    sourceUrl: row.sourceUrl,
    fetchedAt: row.fetchedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
