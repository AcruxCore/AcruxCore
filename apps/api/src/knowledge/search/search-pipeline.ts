import { randomUUID } from 'node:crypto';
import type { EmbeddingService } from '../../gateway/embeddings/embedding.service';
import type { EmbeddingTraceContext } from '../../gateway/embeddings/embedding.types';
import type { GatewayCallContext } from '../../gateway/completions/completions.types';
import type { DecisionService } from '../../gateway/decisions/decision.service';
import type { RerankService } from '../../gateway/rerank/rerank.service';
import { AppError } from '../../shared/errors';
import type { SpansRepository } from '../../traces/spans/spans.repository';
import type { KnowledgeRepository } from '../knowledge.repository';
import type { KbSearchHit, KbSearchResult, DocumentsBase, QuerySettings } from '../knowledge.types';

/** The collaborators the pipeline calls; the service passes its own. */
export interface SearchPipelineDeps {
  repo: Pick<KnowledgeRepository, 'searchChunks'>;
  embeddings: Pick<EmbeddingService, 'embed'>;
  decisions: Pick<DecisionService, 'judge'>;
  rerank: Pick<RerankService, 'rerank'>;
  spans: Pick<SpansRepository, 'appendSpan' | 'writePayload'>;
}

/** Where a search's spans go, and whether they store what went in and came out. */
export interface SearchTraceContext extends EmbeddingTraceContext {
  /**
   * Store the rerank and decision spans' input and output: the team's payload-capture
   * setting, as the agent run resolved it. Off when omitted.
   */
  capturePayloads?: boolean;
}

/** Characters of a passage a rerank or decision payload keeps; the retrieval span has it whole. */
export const PAYLOAD_EXCERPT_CHARS = 300;

/** The start of a passage, for a payload row a reader can recognise. */
const excerpt = (text: string): string =>
  text.length > PAYLOAD_EXCERPT_CHARS ? `${text.slice(0, PAYLOAD_EXCERPT_CHARS)}…` : text;

/**
 * How many vector candidates to fetch: `topK` alone, or a wider pool for the reranker to
 * choose from.
 *
 * @param topK - Hits the caller wants.
 * @param reranking - Whether a rerank stage follows.
 * @returns `topK` without reranking, else `min(max(topK * 4, 20), 50)`.
 */
export function candidateCount(topK: number, reranking: boolean): number {
  return reranking ? Math.min(Math.max(topK * 4, 20), 50) : topK;
}

/**
 * The text the decision model reads: the search query, the user's message when there is
 * one, then every passage numbered from 1.
 *
 * @param query - The search text.
 * @param userMessage - The user's latest message inside an agent run; omitted otherwise.
 * @param passages - Candidate chunk texts, in order.
 * @returns The `state` for one Decisions call.
 */
export function buildDecisionState(query: string, userMessage: string | undefined, passages: string[]): string {
  const head = [`Search query: ${query}`, ...(userMessage ? [`User's message: ${userMessage}`] : [])].join('\n');
  return `${head}\n\n${passages.map((p, i) => `[${i + 1}] ${p}`).join('\n\n')}`;
}

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** The usage row a failed gateway call wrote, when it got that far. */
const failedRequestId = (err: unknown): string | null => (err instanceof AppError ? (err.trace?.requestId ?? null) : null);

/**
 * Runs vector search, then the optional rerank and decide stages. A stage that fails is
 * skipped: the hits keep the previous stage's order, and the error is reported in
 * `stages` (and on the stage's span) instead of failing the search. That includes a stage the
 * caller's key refuses (allow-list or RPM limit): the embedding already ran, so the hits stand.
 *
 * @param deps - Repository, embedding, decision and span collaborators.
 * @param kb - The documents base to search.
 * @param ctx - The caller's gateway scope; its deadline bounds the rerank call.
 * @param query - Search text.
 * @param settings - `topK` and the optional rerank and decider settings.
 * @param trace - When given, the `embedding`, `rerank` and `decision` spans go under this parent,
 *   each a span of its own kind; with `capturePayloads`, the rerank and decision spans also
 *   store their input (query and passages) and output (ranking or verdicts).
 * @param opts - `userMessage`: the user's latest message, shown to the decider.
 * @returns Kept hits (best first, at most `topK`), dropped hits, and each stage's outcome.
 * @throws Any embedding error: without a query vector there is nothing to degrade to.
 * @throws {AppError} 409 `KB_DIMENSION_MISMATCH` when the query vector's size is not the base's.
 */
export async function runSearchPipeline(
  deps: SearchPipelineDeps,
  kb: DocumentsBase,
  ctx: GatewayCallContext,
  query: string,
  settings: QuerySettings,
  trace?: SearchTraceContext,
  opts: { userMessage?: string } = {},
): Promise<KbSearchResult> {
  const { topK, rerankModelId, deciderModelId, deciderThreshold } = settings;
  const stages: KbSearchResult['stages'] = {};

  const embedTrace = trace ? { traceId: trace.traceId, parentSpanRef: trace.parentSpanRef } : undefined;
  const { vectors } = await deps.embeddings.embed(ctx, kb.embeddingModelId, [query], embedTrace);
  if (vectors[0]!.length !== kb.dimensions) {
    // The provider now answers this model name with another model. Comparing against the
    // base's stored vectors would be a raw pgvector error (a 500), so say what happened.
    throw new AppError(
      `The embedding model "${kb.embeddingModel.publicName}" now returns vectors of size ${vectors[0]!.length}, but this knowledge base stores size ${kb.dimensions}. Re-create the knowledge base to embed its documents again.`,
      409,
      'KB_DIMENSION_MISMATCH',
    );
  }
  let hits = await deps.repo.searchChunks(kb.id, vectors[0]!, candidateCount(topK, rerankModelId !== null));

  if (rerankModelId !== null && hits.length > 0) {
    const startedAt = new Date();
    const candidates = hits.length;
    const before = hits;
    let tokens = 0;
    let failure: string | null = null;
    let gatewayRequestId: string | null = null;
    let served: { model: string; provider: string; costUsd: number | null } | null = null;
    let ranking: Array<{ index: number; score: number }> = [];
    try {
      const out = await deps.rerank.rerank(
        ctx,
        rerankModelId,
        query,
        hits.map((h) => h.content),
        topK,
        ctx.chainDeadlineMs ? AbortSignal.timeout(ctx.chainDeadlineMs) : undefined,
      );
      tokens = out.tokens;
      gatewayRequestId = out.gatewayRequestId;
      served = { model: out.model, provider: out.provider, costUsd: out.costUsd };
      ranking = out.results;
      hits = out.results.map((r) => ({ ...hits[r.index]!, rerankScore: r.score }));
      stages.rerank = { ok: true };
    } catch (err) {
      failure = errorText(err);
      gatewayRequestId = failedRequestId(err);
      hits = hits.slice(0, topK);
      stages.rerank = { ok: false, error: failure };
    }
    if (trace) {
      try {
        const span = await deps.spans.appendSpan({
          teamId: ctx.teamId,
          traceId: trace.traceId,
          spanRef: randomUUID(),
          parentSpanRef: trace.parentSpanRef,
          kind: 'rerank',
          name: 'rerank',
          status: failure ? 'error' : 'ok',
          startedAt,
          endedAt: new Date(),
          latencyMs: Date.now() - startedAt.getTime(),
          errorMessage: failure,
          gatewayRequestId,
          // The served model, provider and cost, when the call succeeded; the usage row has them either way.
          ...(served ? { model: served.model, provider: served.provider, promptTokens: tokens, totalTokens: tokens, costUsd: served.costUsd } : {}),
          attributes: { modelId: rerankModelId, candidates, kept: hits.length, tokens },
        });
        if (trace.capturePayloads) {
          await deps.spans.writePayload(span.id, ctx.teamId, {
            input: { query, topK, candidates: before.map((h, i) => ({ position: i + 1, filename: h.filename, text: excerpt(h.content) })) },
            // The ranking, each row pointing at its candidate by `position`; the text is in the
            // input. A failed stage ranked nothing: the hits kept their vector order.
            ...(failure
              ? {}
              : {
                  output: ranking.map((r, i) => ({
                    rank: i + 1,
                    position: r.index + 1,
                    filename: before[r.index]!.filename,
                    rerankScore: r.score,
                  })),
                }),
          });
        }
      } catch (spanErr) {
        console.error('[knowledge-search] failed to record rerank span', spanErr);
      }
    }
  } else {
    hits = hits.slice(0, topK);
  }

  let dropped: KbSearchHit[] = [];
  if (deciderModelId !== null && hits.length > 0) {
    // The pipeline writes the one `decision` span, so it exists even when the failure comes
    // before the provider is reached, and carries the call's model, tokens and cost when not.
    const startedAt = new Date();
    const candidates = hits;
    let failure: string | null = null;
    let gatewayRequestId: string | null = null;
    let call: Awaited<ReturnType<typeof deps.decisions.judge>> | null = null;
    let judged: Array<KbSearchHit & { decision: number }> = [];
    try {
      const questions = Object.fromEntries(
        hits.map((_, i) => [
          `c${i + 1}`,
          `Does passage [${i + 1}] contain information needed to answer the user's message or the search query?`,
        ]),
      );
      const state = buildDecisionState(query, opts.userMessage, hits.map((h) => h.content));
      const out = await deps.decisions.judge(ctx, deciderModelId, state, questions);
      call = out;
      gatewayRequestId = out.gatewayRequestId;
      judged = hits.map((h, i) => ({ ...h, decision: out.probabilities[`c${i + 1}`]! }));
      hits = judged.filter((h) => h.decision >= deciderThreshold);
      dropped = judged.filter((h) => h.decision < deciderThreshold);
      stages.decide = { ok: true };
    } catch (err) {
      failure = errorText(err);
      gatewayRequestId = failedRequestId(err);
      stages.decide = { ok: false, error: failure };
    }
    if (trace) {
      try {
        const span = await deps.spans.appendSpan({
          teamId: ctx.teamId,
          traceId: trace.traceId,
          spanRef: randomUUID(),
          parentSpanRef: trace.parentSpanRef,
          kind: 'decision',
          name: 'decision',
          status: failure ? 'error' : 'ok',
          startedAt,
          endedAt: new Date(),
          latencyMs: Date.now() - startedAt.getTime(),
          errorMessage: failure,
          gatewayRequestId,
          ...(call
            ? {
                model: call.publicName,
                provider: call.provider,
                promptTokens: call.inputTokens,
                completionTokens: call.outputTokens,
                totalTokens: call.inputTokens + call.outputTokens,
                costUsd: call.costUsd,
              }
            : {}),
          attributes: { modelId: deciderModelId, kept: hits.length, dropped: dropped.length, threshold: deciderThreshold },
        });
        if (trace.capturePayloads) {
          await deps.spans.writePayload(span.id, ctx.teamId, {
            input: {
              query,
              ...(opts.userMessage ? { userMessage: opts.userMessage } : {}),
              threshold: deciderThreshold,
              passages: candidates.map((h, i) => ({ position: i + 1, filename: h.filename, text: excerpt(h.content) })),
            },
            // One row per passage, pointing at it by `position`; `kept` says which ones the agent saw.
            ...(failure
              ? {}
              : {
                  output: judged.map((h, i) => ({
                    position: i + 1,
                    filename: h.filename,
                    decision: h.decision,
                    kept: h.decision >= deciderThreshold,
                  })),
                }),
          });
        }
      } catch (spanErr) {
        console.error('[knowledge-search] failed to record decision span', spanErr);
      }
    }
  }
  return { hits, dropped, stages };
}
