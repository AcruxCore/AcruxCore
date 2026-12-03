import { randomUUID } from 'node:crypto';
import { ProviderError } from '../providers/adapter';
import { postProviderJson } from '../providers/post-provider-json';
import { decryptStoredSecret } from '../connections/crypto';
import { connectionHeaders } from '../connections/connection-headers';
import { GatewayRepository } from '../completions/gateway.repository';
import { mapProviderError } from '../completions/gateway.service';
import type { GatewayCallContext } from '../completions/completions.types';
import { checkAndRecord, recordTokens } from '../budgets/rate-limiter';
import { AppError, ForbiddenError, NotFoundError, RateLimitedError } from '../../shared/errors';
import { EmbeddingRepository, type ModelWithCredential } from '../embeddings/embedding.repository';
import type { DecisionResult } from './decision.types';
import { BudgetsRepository } from '../budgets/budgets.repository';
import { notifyBudgetCrossings } from '../budgets/notify-budget-crossings';

/**
 * The Decisions endpoint for a connection's `base_url`: a trailing `/v1` (with an optional
 * trailing slash) becomes `/alpha/decisions`.
 *
 * @param baseUrl - The connection's `config.base_url`.
 * @returns The endpoint URL, or null when `baseUrl` does not end in `/v1`.
 */
export function decisionsUrl(baseUrl: string): string | null {
  return /\/v1\/?$/.test(baseUrl) ? baseUrl.replace(/\/v1\/?$/, '/alpha/decisions') : null;
}

/**
 * The cost of one decision call. The team's own prices win when both are set, as for a chat
 * call; otherwise the provider's reported cost is used, so an unpriced model still costs
 * what the provider billed rather than $0.
 *
 * @param model - The decision model, with its per-1M prices (either may be null).
 * @param inputTokens - Input tokens the provider reported.
 * @param outputTokens - Output tokens the provider reported.
 * @param reported - `usage.cost` from the provider's answer, if any.
 * @returns USD, or null when neither the team's prices nor the provider give one.
 */
export function decisionCost(
  model: Pick<ModelWithCredential, 'inputPricePerM' | 'outputPricePerM'>,
  inputTokens: number,
  outputTokens: number,
  reported: unknown,
): number | null {
  if (model.inputPricePerM != null && model.outputPricePerM != null) {
    return (inputTokens / 1e6) * model.inputPricePerM.toNumber() + (outputTokens / 1e6) * model.outputPricePerM.toNumber();
  }
  return typeof reported === 'number' ? reported : null;
}

interface DecisionsBody {
  model?: string;
  answers?: Record<string, { noul?: unknown }>;
  usage?: { input_tokens?: number; output_tokens?: number; cost?: number };
}

/**
 * Asks yes/no questions of a decisions model (OpenRouter's `/alpha/decisions`, e.g.
 * `typesafe/jev-1.14`) and returns a probability per question. Same credential, key scope,
 * rate limit and usage ledger as {@link import('../embeddings/embedding.service').EmbeddingService}:
 * the call is one request for the RPM window, with input tokens counted for TPM, and a
 * `gateway_requests` row. Budgets are not reserved.
 */
export class DecisionService {
  constructor(
    private readonly repo = new EmbeddingRepository(),
    private readonly gatewayRepo = new GatewayRepository(),
    private readonly budgets = new BudgetsRepository(),
  ) {}

  /**
   * Judges every question against `state` in one call.
   *
   * @param ctx - Team and, for a virtual-key caller, its allow-lists and RPM/TPM limits.
   * @param modelId - `GatewayModel.id` of the decisions model.
   * @param state - The shared context the questions refer to.
   * @param questions - Question id to instruction text; non-empty.
   * @returns A probability per question id, plus what the caller's `decision` span records:
   *   the model, provider, tokens, cost and usage row id. The caller writes that span, so a
   *   search shows one span per decision, not a wrapper with this call nested inside.
   * @throws {NotFoundError} The model is not one of this team's.
   * @throws {ForbiddenError} The key's model or provider allow-list excludes it.
   * @throws {RateLimitedError} The key's RPM/TPM window is exhausted.
   * @throws {AppError} 400 `DECISIONS_UNSUPPORTED` when the connection cannot serve the
   *   Decisions API, or 502 when the answer lacks a probability for a question; any provider
   *   failure mapped exactly as the gateway maps chat failures. A failure after the usage
   *   row is written carries that row's id in `trace.requestId`.
   */
  async judge(
    ctx: GatewayCallContext,
    modelId: string,
    state: string,
    questions: Record<string, string>,
  ): Promise<DecisionResult> {
    const model = await this.repo.findModel(ctx.teamId, modelId);
    if (!model) throw new NotFoundError('Decisions model not found.');
    this.assertAllowed(ctx, model);
    const { url, creds } = this.resolve(model);

    const rlKey = ctx.virtualKeyId ?? ctx.teamId;
    const rl = checkAndRecord(rlKey, ctx.maxRpm ?? null, ctx.maxTpm ?? null, 0);
    if (!rl.ok) throw new RateLimitedError('Rate limit exceeded.', rl.retryAfter);

    const ids = Object.keys(questions);
    const requestId = randomUUID();
    const startedAt = new Date();
    let data: DecisionsBody;
    try {
      data = (await postProviderJson(
        url,
        { ...creds.headers, Authorization: `Bearer ${creds.apiKey}` },
        {
          model: model.upstreamModel,
          state,
          questions: Object.fromEntries(ids.map((id) => [id, { type: 'noul', instructions: questions[id] }])),
        },
        true,
        'Decisions',
        ctx.chainDeadlineMs ? AbortSignal.timeout(ctx.chainDeadlineMs) : undefined,
      )) as DecisionsBody;
    } catch (err) {
      await this.record(ctx, model, requestId, startedAt, ids.length, 0, 0, null, err);
      const failure = err instanceof ProviderError ? mapProviderError(err, err.retriable) : err;
      throw failure instanceof AppError ? failure.withTrace({ requestId }) : failure;
    }

    const inputTokens = data.usage?.input_tokens ?? 0;
    const outputTokens = data.usage?.output_tokens ?? 0;
    recordTokens(rlKey, inputTokens);
    const costUsd = decisionCost(model, inputTokens, outputTokens, data.usage?.cost);
    const probabilities: Record<string, number> = {};
    for (const id of ids) {
      const p = data.answers?.[id]?.noul;
      if (typeof p !== 'number') {
        const err = new AppError(`The Decisions API gave no probability for question '${id}'.`, 502, 'DECISIONS_FAILED');
        await this.record(ctx, model, requestId, startedAt, ids.length, inputTokens, outputTokens, costUsd, err);
        throw err.withTrace({ requestId });
      }
      probabilities[id] = p;
    }
    await this.record(ctx, model, requestId, startedAt, ids.length, inputTokens, outputTokens, costUsd, null);
    return {
      model: data.model ?? model.upstreamModel,
      probabilities,
      costUsd,
      gatewayRequestId: requestId,
      publicName: model.publicName,
      provider: model.credential.provider,
      inputTokens,
      outputTokens,
    };
  }

  /**
   * Checks that a model can serve the Decisions API by asking it one question. Called when a
   * base picks the model as its decider. Writes no usage row and no span.
   *
   * @param teamId - Isolation boundary.
   * @param modelId - `GatewayModel.id` to test.
   * @returns Resolves when the model answered.
   * @throws {NotFoundError} The model is not one of this team's.
   * @throws {AppError} 400 `DECISIONS_UNSUPPORTED` naming the reason: wrong provider,
   *   `base_url` not ending `/v1`, or the call failing.
   */
  async probe(teamId: string, modelId: string): Promise<void> {
    const model = await this.repo.findModel(teamId, modelId);
    if (!model) throw new NotFoundError('Decisions model not found.');
    const { url, creds } = this.resolve(model);
    let data: DecisionsBody;
    try {
      data = (await postProviderJson(
        url,
        { ...creds.headers, Authorization: `Bearer ${creds.apiKey}` },
        {
          model: model.upstreamModel,
          state: 'Passage [1]: The sky is blue.',
          questions: { c1: { type: 'noul', instructions: 'Does passage [1] mention the sky?' } },
        },
        true,
        'Decisions',
      )) as DecisionsBody;
    } catch (err) {
      const why = err instanceof ProviderError ? (err.detail ?? err.message) : (err as Error).message;
      throw new AppError(`This model does not support the Decisions API: ${why}`, 400, 'DECISIONS_UNSUPPORTED');
    }
    if (typeof data.answers?.['c1']?.noul !== 'number') {
      throw new AppError('This model does not support the Decisions API: the answer had no probability.', 400, 'DECISIONS_UNSUPPORTED');
    }
  }

  /** Endpoint URL and decrypted credentials, or `DECISIONS_UNSUPPORTED` for a connection that cannot serve it. */
  private resolve(model: ModelWithCredential): {
    url: string;
    creds: { apiKey: string; headers: Record<string, string> | undefined };
  } {
    const conn = model.credential;
    if (conn.provider !== 'openai_compatible') {
      throw new AppError(
        `This model does not support the Decisions API: ${conn.provider} connections cannot serve it. Use an OpenAI-compatible connection to OpenRouter.`,
        400,
        'DECISIONS_UNSUPPORTED',
      );
    }
    const config = (conn.config ?? {}) as Record<string, unknown>;
    const baseUrl = typeof config['base_url'] === 'string' ? (config['base_url'] as string) : '';
    const url = decisionsUrl(baseUrl);
    if (!url) {
      throw new AppError(
        "This model does not support the Decisions API: the connection's base_url must end in /v1.",
        400,
        'DECISIONS_UNSUPPORTED',
      );
    }
    return {
      url,
      creds: {
        apiKey: decryptStoredSecret(conn.secretCiphertext, 'provider_credential', conn.label),
        headers: connectionHeaders(conn.config, conn.id),
      },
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
   * Writes the call's `gateway_requests` row (`err` null means it succeeded) and charges
   * `costUsd` to the applicable budgets.
   */
  private async record(
    ctx: GatewayCallContext,
    model: ModelWithCredential,
    requestId: string,
    startedAt: Date,
    questionCount: number,
    inputTokens: number,
    outputTokens: number,
    costUsd: number | null,
    err: unknown,
  ): Promise<void> {
    await this.gatewayRepo.recordRequest({
      id: requestId,
      teamId: ctx.teamId,
      virtualKeyId: ctx.virtualKeyId ?? null,
      providerConnectionId: model.credentialId,
      gatewayModelId: model.id,
      provider: model.credential.provider,
      requestedModel: model.publicName,
      resolvedModel: model.upstreamModel,
      status: err ? 'error' : 'success',
      promptTokens: inputTokens,
      completionTokens: outputTokens,
      totalTokens: inputTokens + outputTokens,
      costUsd,
      latencyMs: Date.now() - startedAt.getTime(),
      cacheHit: false,
      meta: { kind: 'decision', questions: questionCount },
      errorCode: err ? (err instanceof AppError ? err.code : 'PROVIDER_ERROR') : null,
    });
    // Never refused by a budget (FAQ Q4), but the spend counts toward every budget that applies.
    // Charged whatever `err` is: an answer that lacked a probability was still billed, and a
    // call the provider never answered is recorded with a null cost, which charges nothing.
    await notifyBudgetCrossings(await this.budgets.chargeUnreserved(ctx.teamId, ctx.virtualKeyId, costUsd), ctx.teamId, ctx.contributingSource, this.budgets);
  }
}
