import { randomUUID } from 'node:crypto';
import { getAdapter, ProviderError } from '../providers/adapter';
import { resolveConnectionSecret } from '../connections/connection-secret';
import { connectionHeaders } from '../connections/connection-headers';
import { assertFreeEmbeddingAllowed } from '../../free-plan/free-model-guard';
import { managedRequestFields } from '../../free-plan/managed-request-fields';
import { withCurrentManagedSettings } from '../../free-plan/current-managed-settings';
import { ConnectionsRepository } from '../connections/connections.repository';
import { markServedConnectionVerified } from '../connections/mark-served-connection-verified';
import { GatewayRepository } from '../completions/gateway.repository';
import { pausedErrorForManaged402 } from '../../free-plan/platform-key-alert';
import { mapProviderError } from '../completions/gateway.service';
import type { GatewayCallContext } from '../completions/completions.types';
import { checkAndRecord, recordTokens } from '../budgets/rate-limiter';
import { SpansRepository } from '../../traces/spans/spans.repository';
import { AppError, ForbiddenError, NotFoundError, RateLimitedError } from '../../shared/errors';
import { EmbeddingRepository, type ModelWithCredential } from './embedding.repository';
import { EMBED_BATCH_SIZE, type EmbeddingResult, type EmbeddingTraceContext } from './embedding.types';
import { BudgetsRepository } from '../budgets/budgets.repository';
import { notifyBudgetCrossings } from '../budgets/notify-budget-crossings';

/**
 * Embeds text with one of the team's registered gateway models, using the same stored
 * credential, key scope, rate limit and usage ledger as a chat completion. There is no
 * public embeddings endpoint: knowledge-base ingestion, search and the agent runner call
 * this in-process.
 *
 * Budgets are not reserved for embeddings (phase-6 FAQ Q4): the call is priced and recorded
 * in `gateway_requests`, so it shows in usage, and its cost is added to every budget that
 * applies, but a budget cannot refuse it.
 */
export class EmbeddingService {
  constructor(
    private readonly repo = new EmbeddingRepository(),
    private readonly gatewayRepo = new GatewayRepository(),
    private readonly spans = new SpansRepository(),
    private readonly budgets = new BudgetsRepository(),
    private readonly connections = new ConnectionsRepository(),
  ) {}

  /**
   * Embeds `inputs` in batches of {@link EMBED_BATCH_SIZE}.
   *
   * @param ctx - Team and, for a virtual-key caller, its allow-lists and RPM/TPM limits.
   * @param modelId - `GatewayModel.id` of the embedding model.
   * @param inputs - Texts to embed; must be non-empty.
   * @param trace - When given, an `embedding` span is appended under this parent.
   * @returns The vectors in input order, plus usage and cost.
   * @throws {NotFoundError} The model is not one of this team's.
   * @throws {ForbiddenError} The key's model or provider allow-list excludes it, or 403
   *   `FREE_MODEL_NOT_ALLOWED` for a managed model when `ctx.freeModelOrigin` is unset.
   * @throws {RateLimitedError} The key's RPM/TPM window is exhausted, before any batch or
   *   between two (each batch counts as one request); the batches already sent are recorded.
   * @throws {AppError} 422 `EMBEDDINGS_UNSUPPORTED` for a provider with no embeddings API;
   *   any provider failure mapped exactly as the gateway maps chat failures.
   */
  async embed(
    ctx: GatewayCallContext,
    modelId: string,
    inputs: string[],
    trace?: EmbeddingTraceContext,
  ): Promise<EmbeddingResult> {
    const model = await this.repo.findModel(ctx.teamId, modelId);
    if (!model) throw new NotFoundError('Embedding model not found.');
    // The free plan's origin rule (spec section 2): free-embedding for dashboard search, the
    // widget, indexing and the knowledge search of any agent run.
    assertFreeEmbeddingAllowed(ctx, model);
    this.assertAllowed(ctx, model);

    const adapter = getAdapter(model.credential.provider);
    if (!adapter.embed) {
      throw new AppError(
        `${model.credential.provider} has no embeddings API. Pick a model from an OpenAI, OpenAI-compatible or Gemini connection.`,
        422,
        'EMBEDDINGS_UNSUPPORTED',
      );
    }

    // Each batch is its own upstream request, so each one takes an RPM slot and is checked
    // against TPM with the tokens of the batches before it already counted.
    const rlKey = ctx.virtualKeyId ?? ctx.teamId;
    const admitBatch = (): void => {
      const rl = checkAndRecord(rlKey, ctx.maxRpm ?? null, ctx.maxTpm ?? null, 0);
      if (!rl.ok) throw new RateLimitedError('Rate limit exceeded.', rl.retryAfter);
    };
    // The first batch is admitted before the try: refused there, nothing was sent or billed.
    admitBatch();

    // A managed connection's base URL is the server's current setting, not the stored one.
    const config = (withCurrentManagedSettings({ model, credential: model.credential }).credential.config ?? {}) as Record<string, unknown>;
    const creds = {
      apiKey: resolveConnectionSecret(model.credential),
      baseUrl: typeof config['base_url'] === 'string' ? (config['base_url'] as string) : undefined,
      headers: connectionHeaders(model.credential.config, model.credential.id),
      bodyFields: managedRequestFields(model.credential),
    };

    const requestId = randomUUID();
    const startedAt = new Date();
    const vectors: number[][] = [];
    let promptTokens = 0;
    // True once any batch's tokens were estimated because the provider reported none.
    let usageEstimated = false;
    const costOf = (tokens: number): number | null =>
      model.inputPricePerM == null ? null : (tokens / 1e6) * model.inputPricePerM.toNumber();
    try {
      for (let i = 0; i < inputs.length; i += EMBED_BATCH_SIZE) {
        if (i > 0) admitBatch();
        const out = await adapter.embed(
          { model: model.upstreamModel, input: inputs.slice(i, i + EMBED_BATCH_SIZE) },
          creds,
          ctx.chainDeadlineMs ? AbortSignal.timeout(ctx.chainDeadlineMs) : undefined,
        );
        vectors.push(...out.vectors);
        promptTokens += out.usage.promptTokens;
        if (out.usage.estimated) usageEstimated = true;
        recordTokens(rlKey, out.usage.promptTokens);
      }
    } catch (err) {
      // The batches before the failing one were billed by the provider: record and charge
      // them, or a retried ingest pays for them again while usage and budgets show $0. A
      // batch refused by the rate limit lands here too, after the batches already billed.
      await this.record(ctx, model, requestId, startedAt, inputs.length, promptTokens, costOf(promptTokens), 'error', err, usageEstimated, trace);
      if (err instanceof ProviderError)
        throw pausedErrorForManaged402(model.credential, err.status, ctx.teamId) ?? mapProviderError(err, err.retriable);
      throw err;
    }

    const costUsd = costOf(promptTokens);
    await this.record(ctx, model, requestId, startedAt, inputs.length, promptTokens, costUsd, 'success', null, usageEstimated, trace);
    // The provider accepted the key, so an untested own connection is now verified.
    await markServedConnectionVerified(this.connections, model.credential);
    return {
      vectors,
      dimensions: vectors[0]?.length ?? 0,
      model: model.publicName,
      promptTokens,
      costUsd,
      gatewayRequestId: requestId,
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

  /**
   * Writes the `gateway_requests` row and, with a trace context, the `embedding` span.
   * Tracing is best-effort: a span that fails to write never fails the embeddings call.
   * `usageEstimated` marks both when any batch's tokens were estimated, not reported.
   */
  private async record(
    ctx: GatewayCallContext,
    model: ModelWithCredential,
    requestId: string,
    startedAt: Date,
    inputCount: number,
    promptTokens: number,
    costUsd: number | null,
    status: 'success' | 'error',
    err: unknown,
    usageEstimated: boolean,
    trace?: EmbeddingTraceContext,
  ): Promise<void> {
    const latencyMs = Date.now() - startedAt.getTime();
    const errorMessage = err instanceof Error ? (err instanceof ProviderError ? (err.detail ?? err.message) : err.message) : null;
    await this.gatewayRepo.recordRequest({
      id: requestId,
      teamId: ctx.teamId,
      virtualKeyId: ctx.virtualKeyId ?? null,
      providerConnectionId: model.credentialId,
      gatewayModelId: model.id,
      provider: model.credential.provider,
      requestedModel: model.publicName,
      resolvedModel: model.upstreamModel,
      status,
      promptTokens,
      completionTokens: 0,
      totalTokens: promptTokens,
      costUsd,
      latencyMs,
      cacheHit: false,
      // `usageEstimated` as on a chat stream that ended without usage: the tokens, and the
      // cost priced from them, are the gateway's count, not the provider's.
      meta: { kind: 'embedding', inputs: inputCount, ...(usageEstimated ? { usageEstimated: true } : {}) },
      errorCode: status === 'error' ? (err instanceof AppError ? err.code : 'PROVIDER_ERROR') : null,
    });
    // Never refused by a budget (FAQ Q4), but the spend counts toward every budget that applies,
    // a failed call's included: `costUsd` then covers only the batches the provider billed.
    await notifyBudgetCrossings(await this.budgets.chargeUnreserved(ctx.teamId, ctx.virtualKeyId, costUsd), ctx.teamId, ctx.contributingSource, this.budgets);
    if (!trace) return;
    try {
      await this.spans.appendSpan({
        teamId: ctx.teamId,
        traceId: trace.traceId,
        spanRef: randomUUID(),
        parentSpanRef: trace.parentSpanRef,
        kind: 'embedding',
        name: trace.name ?? `embed ${model.publicName}`,
        status: status === 'success' ? 'ok' : 'error',
        startedAt,
        endedAt: new Date(),
        latencyMs,
        model: model.publicName,
        provider: model.credential.provider,
        promptTokens,
        completionTokens: 0,
        totalTokens: promptTokens,
        costUsd,
        gatewayRequestId: requestId,
        errorMessage,
        attributes: { inputs: inputCount, ...(usageEstimated ? { usageEstimated: true } : {}) },
      });
    } catch (spanErr) {
      console.error('[embeddings] failed to record span', spanErr);
    }
  }
}
