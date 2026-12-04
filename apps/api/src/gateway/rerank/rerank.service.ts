import { randomUUID } from 'node:crypto';
import { ProviderError } from '../providers/adapter';
import type { ProviderCredentials } from '../providers/types';
import { resolveConnectionSecret } from '../connections/connection-secret';
import { GatewayRepository } from '../completions/gateway.repository';
import type { GatewayCallContext } from '../completions/completions.types';
import { checkAndRecord, recordTokens } from '../budgets/rate-limiter';
import { assertModelKind } from '../models/model-kind';
import { EmbeddingRepository, type ModelWithCredential } from '../embeddings/embedding.repository';
import { AppError, ForbiddenError, NotFoundError, RateLimitedError } from '../../shared/errors';
import { connectionHeaders } from '../connections/connection-headers';
import type { RerankAdapter, RerankResponse } from './rerank-adapter';
import { getRerankAdapter } from './rerank-adapters';
import { rerankCost } from './rerank-cost';
import { BudgetsRepository } from '../budgets/budgets.repository';
import { notifyBudgetCrossings } from '../budgets/notify-budget-crossings';
import { ConnectionsRepository } from '../connections/connections.repository';
import { markServedConnectionVerified } from '../connections/mark-served-connection-verified';

/** A {@link RerankService.rerank} answer: the ranking, its cost and the usage row it was logged under. */
export interface LoggedRerankResult extends Omit<RerankResponse, 'model'> {
  /** The rerank model's public name. */
  model: string;
  /** The provider of the connection that served the call, e.g. `jina`. */
  provider: string;
  /** Cost in USD from the model's prices or the provider's stated cost (`rerank-cost.ts`), or null. */
  costUsd: number | null;
  /** The `gateway_requests` row id, for the caller's `rerank` span. */
  gatewayRequestId: string;
}

/** The one document a probe or a model Test reranks. */
const PROBE = { query: 'What colour is the sky?', documents: ['The sky is blue.'] };

/** The provider's own reason for a failure, for a message. */
const reasonOf = (err: unknown): string =>
  err instanceof ProviderError ? (err.detail ?? err.message) : err instanceof Error ? err.message : String(err);

/**
 * Reranks with one of the team's gateway models of kind `rerank`, on the team's own rerank
 * connection (Jina, Cohere, or an OpenAI-compatible host such as OpenRouter), with the same key
 * scope, RPM limit and usage ledger as an embeddings call
 * (phase-6 FAQ Q8). Like embeddings, no budget is reserved (Q4): the call is priced and logged,
 * so it shows in usage, but a budget cannot refuse it.
 */
export class RerankService {
  constructor(
    private readonly repo = new EmbeddingRepository(),
    private readonly gatewayRepo = new GatewayRepository(),
    private readonly budgets = new BudgetsRepository(),
    private readonly connections = new ConnectionsRepository(),
  ) {}

  /**
   * Reranks `documents` by relevance to `query` and writes one `gateway_requests` row
   * (success or error) with the connection, the model, the billed tokens, the cost and
   * `meta.kind = 'rerank'`. A failure to write that row propagates, as in `EmbeddingService`.
   *
   * @param ctx - Team and, for a virtual-key caller, its allow-lists and RPM/TPM limits.
   * @param modelId - `GatewayModel.id` of a rerank model.
   * @param query - The search text.
   * @param documents - Candidate passages; non-empty.
   * @param topN - How many to return.
   * @param signal - Optional abort signal for the provider call.
   * @returns The ranking, billed tokens and cost, plus the usage row's id.
   * @throws {NotFoundError} The model is not one of this team's.
   * @throws {AppError} 400 `MODEL_KIND_MISMATCH` when the model is not a rerank model on a
   *   rerank connection.
   * @throws {ForbiddenError} The key's model or provider allow-list excludes it; nothing is logged.
   * @throws {RateLimitedError} The key's RPM/TPM window is exhausted; nothing is logged.
   * @throws {AppError} 502 `RERANK_FAILED` for any failure once the call started (provider error,
   *   timeout, abort, malformed answer), with `trace.requestId` set to the error row's id.
   */
  async rerank(
    ctx: GatewayCallContext,
    modelId: string,
    query: string,
    documents: string[],
    topN: number,
    signal?: AbortSignal,
  ): Promise<LoggedRerankResult> {
    const { model, adapter } = await this.resolve(ctx.teamId, modelId);
    this.assertAllowed(ctx, model);

    const rlKey = ctx.virtualKeyId ?? ctx.teamId;
    const rl = checkAndRecord(rlKey, ctx.maxRpm ?? null, ctx.maxTpm ?? null, 0);
    if (!rl.ok) throw new RateLimitedError('Rate limit exceeded.', rl.retryAfter);

    const requestId = randomUUID();
    const startedAt = Date.now();
    let out: RerankResponse;
    try {
      out = await adapter.rerank({ model: model.upstreamModel, query, documents, topN }, this.credentials(model), signal);
    } catch (err) {
      // Every failure becomes an AppError carrying the row id, so the caller's span can link
      // the row even for a timeout or an abort, which the adapter reports as a ProviderError.
      const failure =
        err instanceof AppError ? err : new AppError(`Rerank failed: ${reasonOf(err)}`, 502, 'RERANK_FAILED');
      await this.record(ctx, model, requestId, startedAt, documents.length, 0, null, failure.code);
      throw failure.withTrace({ requestId });
    }
    recordTokens(rlKey, out.tokens);

    const costUsd = rerankCost(model, out);
    await this.record(ctx, model, requestId, startedAt, documents.length, out.tokens, costUsd, null, out.model, out.searchUnits);
    // The provider accepted the key, so an untested own connection is now verified.
    await markServedConnectionVerified(this.connections, model.credential);
    return {
      results: out.results,
      tokens: out.tokens,
      searchUnits: out.searchUnits,
      reportedCostUsd: out.reportedCostUsd,
      model: model.publicName,
      provider: model.credential.provider,
      costUsd,
      gatewayRequestId: requestId,
    };
  }

  /**
   * Checks that a model can rerank by sending it one document. Called when an agent's
   * attachment picks the model, and by the model Test button. Writes no usage row and no span.
   *
   * @param teamId - Isolation boundary.
   * @param modelId - `GatewayModel.id` to test.
   * @returns Resolves when the provider answered with a usable ranking.
   * @throws {NotFoundError} The model is not one of this team's.
   * @throws {AppError} 400 `MODEL_KIND_MISMATCH` when it is not a rerank model on a rerank
   *   connection; 400 `RERANK_PROBE_FAILED` with the provider's message when the call fails.
   */
  async probe(teamId: string, modelId: string): Promise<void> {
    const { model, adapter } = await this.resolve(teamId, modelId);
    try {
      await adapter.rerank({ model: model.upstreamModel, ...PROBE, topN: 1 }, this.credentials(model));
    } catch (err) {
      throw new AppError(`"${model.publicName}" could not rerank: ${reasonOf(err)}`, 400, 'RERANK_PROBE_FAILED');
    }
  }

  /** The team's rerank model and its provider's adapter. */
  private async resolve(teamId: string, modelId: string): Promise<{ model: ModelWithCredential; adapter: RerankAdapter }> {
    const model = await this.repo.findModel(teamId, modelId);
    if (!model) throw new NotFoundError('Rerank model not found.');
    assertModelKind(model, 'rerank', 'a rerank model');
    const adapter = getRerankAdapter(model.credential.provider);
    if (!adapter) {
      // Unreachable through the API, which refuses a rerank model on any other connection.
      throw new AppError(`"${model.publicName}" is on a ${model.credential.provider} connection, which cannot rerank.`, 400, 'MODEL_KIND_MISMATCH');
    }
    return { model, adapter };
  }

  /**
   * The connection's decrypted key, its own base URL when it sets one, and its extra headers
   * (only the OpenAI-compatible adapter sends them, as on the chat path).
   */
  private credentials(model: ModelWithCredential): ProviderCredentials {
    const config = (model.credential.config ?? {}) as Record<string, unknown>;
    return {
      apiKey: resolveConnectionSecret(model.credential),
      baseUrl: typeof config['base_url'] === 'string' ? (config['base_url'] as string) : undefined,
      headers: connectionHeaders(model.credential.config, model.credential.id),
    };
  }

  /** Same allow-list rules as a chat completion's primary deployment. */
  private assertAllowed(ctx: GatewayCallContext, model: ModelWithCredential): void {
    if (ctx.allowedProviders?.length && !ctx.allowedProviders.includes(model.credential.provider)) {
      throw new ForbiddenError('PROVIDER_NOT_ALLOWED', `Provider '${model.credential.provider}' is not allowed for this key.`);
    }
    if (ctx.allowedModels?.length && !ctx.allowedModels.includes(model.publicName)) {
      throw new ForbiddenError('MODEL_NOT_ALLOWED', `Model '${model.publicName}' is not allowed for this key.`);
    }
  }

  /** Writes the call's `gateway_requests` row; `errorCode` null means it succeeded. */
  private async record(
    ctx: GatewayCallContext,
    model: ModelWithCredential,
    id: string,
    startedAt: number,
    documents: number,
    tokens: number,
    costUsd: number | null,
    errorCode: string | null,
    resolvedModel = model.upstreamModel,
    searchUnits = 0,
  ): Promise<void> {
    await this.gatewayRepo.recordRequest({
      id,
      teamId: ctx.teamId,
      virtualKeyId: ctx.virtualKeyId ?? null,
      providerConnectionId: model.credentialId,
      gatewayModelId: model.id,
      provider: model.credential.provider,
      requestedModel: model.publicName,
      resolvedModel,
      status: errorCode ? 'error' : 'success',
      promptTokens: tokens,
      completionTokens: 0,
      totalTokens: tokens,
      costUsd,
      latencyMs: Date.now() - startedAt,
      cacheHit: false,
      // A per-search call bills no tokens; its search count is the only usage the row can show.
      meta: searchUnits > 0 ? { kind: 'rerank', documents, searchUnits } : { kind: 'rerank', documents },
      errorCode,
    });
    // Never refused by a budget (FAQ Q4), but the spend counts toward every budget that applies.
    if (!errorCode) {
      await notifyBudgetCrossings(await this.budgets.chargeUnreserved(ctx.teamId, ctx.virtualKeyId, costUsd), ctx.teamId, ctx.contributingSource, this.budgets);
    }
  }
}
