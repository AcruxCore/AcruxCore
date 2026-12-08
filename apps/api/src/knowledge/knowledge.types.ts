import { z } from 'zod';
import type { KnowledgeBase } from '@prisma/client';

/** Most tokens a chunk may hold, and the least. */
export const MAX_CHUNK_SIZE = 2000;
export const MIN_CHUNK_SIZE = 100;
/** Most tokens two neighbouring chunks may share. */
export const MAX_CHUNK_OVERLAP = 500;

/** How a base splits documents into chunks; see `ingest/chunkers`. */
export const CHUNK_STRATEGIES = ['recursive', 'fixed', 'markdown', 'semantic'] as const;

const chunkSettings = {
  chunkSize: z.number().int().min(MIN_CHUNK_SIZE).max(MAX_CHUNK_SIZE),
  chunkOverlap: z.number().int().min(0).max(MAX_CHUNK_OVERLAP),
};

const nameField = z.string().trim().min(1, 'name is required').max(100);
const descriptionField = z.string().max(1000).default('');

const DocumentsBaseSchema = z.object({
  kind: z.literal('documents'),
  name: nameField,
  description: descriptionField,
  embeddingModelId: z.string().uuid('embeddingModelId must be a gateway model id'),
  chunkSize: chunkSettings.chunkSize.default(500),
  chunkOverlap: chunkSettings.chunkOverlap.default(50),
  chunkStrategy: z.enum(CHUNK_STRATEGIES).default('recursive'),
});

/** A tables base takes no model and no chunk settings: those keys are ignored. */
const TablesBaseSchema = z.object({
  kind: z.literal('tables'),
  name: nameField,
  description: descriptionField,
});

/**
 * Body of `POST /knowledge-bases`, chosen by `kind` (`documents` when absent). A documents
 * base needs `embeddingModelId`; a tables base takes only `name` and `description`.
 */
export const CreateKnowledgeBaseSchema = z.preprocess(
  (body) =>
    typeof body === 'object' && body !== null && !Array.isArray(body) && (body as { kind?: unknown }).kind === undefined
      ? { ...body, kind: 'documents' }
      : body,
  z
    .discriminatedUnion('kind', [DocumentsBaseSchema, TablesBaseSchema])
    .refine((b) => b.kind === 'tables' || b.chunkOverlap < b.chunkSize, { message: 'chunkOverlap must be smaller than chunkSize.' }),
);
export type CreateKnowledgeBaseDto = z.infer<typeof DocumentsBaseSchema> | z.infer<typeof TablesBaseSchema>;

/** Body of `PATCH /knowledge-bases/:id`; every field optional. */
export const UpdateKnowledgeBaseSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  description: z.string().max(1000).optional(),
  embeddingModelId: z.string().uuid().optional(),
  chunkSize: chunkSettings.chunkSize.optional(),
  chunkOverlap: chunkSettings.chunkOverlap.optional(),
  chunkStrategy: z.enum(CHUNK_STRATEGIES).optional(),
});
export type UpdateKnowledgeBaseDto = z.infer<typeof UpdateKnowledgeBaseSchema>;

/**
 * How a base is searched. Lives on an agent's attachment of a base (two agents can search
 * one base differently) and in the body of the search endpoint, so it can be tried first.
 */
export const QuerySettingsSchema = z.object({
  topK: z.number().int().min(1).max(20).default(5),
  /** A gateway model of kind `rerank` (on the team's Jina connection), or null for no reranking. */
  rerankModelId: z.string().uuid().nullable().default(null),
  /** A gateway model served by the Decisions API, or null for no decider. */
  deciderModelId: z.string().uuid().nullable().default(null),
  /** Chunks the decider rates below this probability are dropped. */
  deciderThreshold: z.number().min(0).max(1).default(0.5),
});
/** The validated settings: both model ids are UUIDs or null, `deciderThreshold` is 0–1. */
export type QuerySettings = z.infer<typeof QuerySettingsSchema>;


/** Body of `POST /knowledge-bases/:id/search`: the query plus every setting, all optional. */
export const SearchKnowledgeBaseSchema = QuerySettingsSchema.extend({
  query: z.string().trim().min(1, 'query is required').max(2000),
});
export type SearchKnowledgeBaseDto = z.infer<typeof SearchKnowledgeBaseSchema>;

/** A knowledge base row plus its model's public name and its document totals. */
export type KnowledgeBaseWithStats = KnowledgeBase & {
  /** Null for a tables base, which has no embedding model. `managed`: a free-plan provided model. */
  embeddingModel: { publicName: string; managed: boolean } | null;
  documentCount: number;
  chunkCount: number;
};

/**
 * A documents base: its model and vector size are always set. Get one from a
 * {@link KnowledgeBaseWithStats} with `assertDocumentsBase`.
 */
export type DocumentsBase = KnowledgeBaseWithStats & {
  embeddingModelId: string;
  dimensions: number;
  embeddingModel: { publicName: string; managed: boolean };
};

/** A knowledge base as the API returns it. */
export interface KnowledgeBaseDto {
  id: string;
  name: string;
  description: string;
  kind: KnowledgeBase['kind'];
  /** Null for a tables base, which has no embedding model. */
  embeddingModelId: string | null;
  /** The embedding model's public name; null for a tables base. */
  embeddingModel: string | null;
  /** True when the base embeds on the free plan's provided model, so its pages and documents count against the free limits (FAQ Q27). */
  onFreeModel: boolean;
  /** Null for a tables base. */
  dimensions: number | null;
  chunkStrategy: KnowledgeBase['chunkStrategy'];
  chunkSize: number;
  chunkOverlap: number;
  documentCount: number;
  chunkCount: number;
  createdAt: string;
  updatedAt: string;
}

/**
 * @param row - A knowledge base with its stats.
 * @returns The API shape.
 */
export function toKnowledgeBaseDto(row: KnowledgeBaseWithStats): KnowledgeBaseDto {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    kind: row.kind,
    embeddingModelId: row.embeddingModelId,
    embeddingModel: row.embeddingModel?.publicName ?? null,
    onFreeModel: row.embeddingModel?.managed ?? false,
    dimensions: row.dimensions,
    chunkStrategy: row.chunkStrategy,
    chunkSize: row.chunkSize,
    chunkOverlap: row.chunkOverlap,
    documentCount: row.documentCount,
    chunkCount: row.chunkCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** One search result: a chunk and how close it is to the query. */
export interface KbSearchHit {
  chunkId: string;
  documentId: string;
  filename: string;
  /** The web page the passage comes from (a crawled or pushed page); null for an upload. */
  sourceUrl: string | null;
  content: string;
  /** `1 - cosine distance`; higher is closer. */
  score: number;
  /** The rerank model's relevance score, when the rerank stage ran. */
  rerankScore?: number;
  /** The decision model's probability that the chunk is relevant, when the decide stage ran. */
  decision?: number;
}

/** What one stage of the search pipeline did; a failed stage was skipped. */
export interface StageOutcome {
  ok: boolean;
  /** Why the stage failed. */
  error?: string;
}

/** A search's outcome: the kept hits, the chunks the decider dropped, and each stage's result. */
export interface KbSearchResult {
  hits: KbSearchHit[];
  /** Chunks the decider rated below the threshold, with their `decision`. */
  dropped: KbSearchHit[];
  stages: { rerank?: StageOutcome; decide?: StageOutcome };
}

/** One chunk to store, with its vector (the base's dimension). */
export interface ChunkInsert {
  teamId: string;
  knowledgeBaseId: string;
  documentId: string;
  position: number;
  content: string;
  tokenCount: number;
  embedding: number[];
}

/** A stored chunk as listed and edited: everything but its vector. */
export interface ChunkRow {
  id: string;
  position: number;
  content: string;
  tokenCount: number;
  /** True once a person changed the text. */
  edited: boolean;
}
