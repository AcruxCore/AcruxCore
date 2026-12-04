import type { Prisma } from '@prisma/client';
import type { RerankResponse } from './rerank-adapter';

/**
 * The cost of one rerank call, in USD. The team's own prices win when one fits what the
 * provider billed, as for chat and decision calls; otherwise the provider's stated cost is
 * used (phase-6 FAQ Q8):
 *
 * 1. billed tokens and an input price: tokens × `inputPricePerM` / 1M (Jina, Cohere v5, and
 *    OpenRouter's per-token rerankers);
 * 2. billed searches and a search price: searches × `searchPricePerK` / 1,000 (Cohere v3.5 and
 *    v4.0, and the same models on OpenRouter);
 * 3. else the cost the provider stated (OpenRouter's `usage.cost`);
 * 4. else null: nothing prices the call, and it charges no budget.
 *
 * @param model - The rerank model's prices; either may be null.
 * @param billed - What the provider billed and stated for the call.
 * @returns USD, or null when neither the team's prices nor the provider give one.
 */
export function rerankCost(
  model: { inputPricePerM: Prisma.Decimal | null; searchPricePerK: Prisma.Decimal | null },
  billed: Pick<RerankResponse, 'tokens' | 'searchUnits' | 'reportedCostUsd'>,
): number | null {
  if (billed.tokens > 0 && model.inputPricePerM != null) {
    return (billed.tokens / 1e6) * model.inputPricePerM.toNumber();
  }
  if (billed.searchUnits > 0 && model.searchPricePerK != null) {
    return (billed.searchUnits / 1000) * model.searchPricePerK.toNumber();
  }
  return billed.reportedCostUsd;
}
