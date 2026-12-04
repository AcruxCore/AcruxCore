import type { NamespaceHost } from './host';

/**
 * What a gateway model is for: `chat` answers completions (agents, prompts, judges),
 * `embedding` embeds a knowledge base, `decision` is an attachment's decision model, and
 * `rerank` is an attachment's rerank model (on a `jina` connection).
 * Set it in the dashboard (Gateway → Models → Kind).
 */
export type GatewayModelKind = 'chat' | 'embedding' | 'decision' | 'rerank';

/** One model registered in the team's gateway, as `GET /gateway/models` returns it. */
export interface GatewayModel {
  /** What `agents.create({ modelId })` and `knowledgeBases.create({ embeddingModelId })` take. */
  id: string;
  /** The name the dashboard shows and callers send as `model`. */
  publicName: string;
  /** The model id sent to the provider. */
  upstreamModel: string;
  /** The connection's provider: `openai`, `anthropic`, `gemini`, `openai_compatible`, `runware`, `jina` or `cohere`. */
  provider: string;
  credentialId: string;
  credentialLabel: string;
  /** USD per 1M tokens; `null` when not set. */
  inputPricePerM: number | null;
  outputPricePerM: number | null;
  cachedInputPricePerM: number | null;
  /** USD per 1,000 searches, for a rerank model billed per search; `null` when not set. */
  searchPricePerK: number | null;
  /** What the model is for; each agent and knowledge-base field accepts only its own kind. */
  kind: GatewayModelKind;
  fallbacks: unknown[];
  createdAt: string;
  updatedAt: string;
}

/**
 * The team's gateway models, reached as `hub.models`. Read-only: register and edit models
 * in the dashboard (Gateway → Models). Use it to find a model's id by its name.
 */
export class ModelsNamespace {
  constructor(private readonly client: NamespaceHost) {}

  /**
   * Lists the team's gateway models, newest first.
   *
   * @param options - `kind` keeps only models of that kind; omitted, every kind is listed.
   * @returns The registered models.
   * @throws {acruxcoreError} API_ERROR on a non-2xx response (an unknown `kind` is a 400).
   * @example
   * ```typescript
   * const embed = (await hub.models.list({ kind: 'embedding' })).find((m) => m.publicName === 'text-embedding-3-small');
   * ```
   */
  async list(options: { kind?: GatewayModelKind } = {}): Promise<GatewayModel[]> {
    const path = options.kind ? `/gateway/models?kind=${encodeURIComponent(options.kind)}` : '/gateway/models';
    const response = await this.client._request('GET', path, undefined, 'listing models');
    return (await this.client._parseJsonOrThrow(response, 'listing models')) as GatewayModel[];
  }
}
