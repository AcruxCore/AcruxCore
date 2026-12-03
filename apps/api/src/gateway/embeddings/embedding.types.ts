/** Where an embeddings call's `embedding` span goes: an existing trace and the parent span's ref. */
export interface EmbeddingTraceContext {
  traceId: string;
  /** The parent span's ref, or null for a root-level span. */
  parentSpanRef: string | null;
  /** Span name; defaults to `embed <model>`. */
  name?: string;
}

/** The outcome of {@link EmbeddingService.embed}. */
export interface EmbeddingResult {
  /** One vector per input, in input order. */
  vectors: number[][];
  /** Length of every vector (all equal). */
  dimensions: number;
  /** The model's public name. */
  model: string;
  promptTokens: number;
  /** Input-token cost in USD, or null when the model has no input price. */
  costUsd: number | null;
  /** The `gateway_requests` row this call wrote. */
  gatewayRequestId: string;
}

/** Most texts sent to a provider in one embeddings request. */
export const EMBED_BATCH_SIZE = 64;
