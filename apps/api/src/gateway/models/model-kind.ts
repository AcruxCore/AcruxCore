import type { GatewayModelKind } from '@prisma/client';
import type { ProviderKind } from '../connections/connections.types';
import { canRerank, isRerankOnlyProvider } from '../rerank/rerank-adapters';
import { AppError } from '../../shared/errors';

/** Every model kind, in the order the dashboard lists them. */
export const GATEWAY_MODEL_KINDS = ['chat', 'embedding', 'decision', 'rerank'] as const satisfies readonly GatewayModelKind[];

/** The name the dashboard shows for each kind, used in error messages so they match the Kind select. */
export const MODEL_KIND_LABELS: Record<GatewayModelKind, string> = {
  chat: 'Chat',
  embedding: 'Embedding',
  decision: 'Decision',
  rerank: 'Rerank',
};

/**
 * Refuses a model picked for a job its kind does not do, before any probe calls the
 * provider. An embedding model saved as an agent's LLM would otherwise pass every save
 * check and fail only when the agent runs (issue #887).
 *
 * @param model - The picked model's public name and stored kind.
 * @param expected - The kind the job needs.
 * @param role - What the model is being picked as, for the message (e.g. "an agent's model").
 * @throws {AppError} 400 `MODEL_KIND_MISMATCH` naming the model, its kind and how to change it,
 *   when `model.kind` is not `expected`.
 */
export function assertModelKind(
  model: { publicName: string; kind: GatewayModelKind },
  expected: GatewayModelKind,
  role: string,
): void {
  if (model.kind === expected) return;
  throw new AppError(
    `"${model.publicName}" is ${kindPhrase(model.kind)} model, so it cannot be ${role}. ` +
      `Edit the model in Gateway → Models and set its kind to ${MODEL_KIND_LABELS[expected]}, or pick ${kindPhrase(expected)} model.`,
    400,
    'MODEL_KIND_MISMATCH',
  );
}

/**
 * Refuses a model whose kind its connection cannot serve: a rerank-only provider (Jina, Cohere)
 * serves only rerank models, and a rerank model needs a provider that can rerank (Jina, Cohere,
 * or an OpenAI-compatible host such as OpenRouter). Checked when a model is created, and when an
 * edit changes its kind or its connection.
 *
 * @param publicName - The model's public name, for the message.
 * @param kind - The kind the model would have.
 * @param provider - The provider of the connection it would be on.
 * @throws {AppError} 400 `MODEL_KIND_MISMATCH` naming the model, its connection's provider and
 *   the kind or connection that would fit.
 */
export function assertKindFitsProvider(publicName: string, kind: GatewayModelKind, provider: ProviderKind): void {
  if (isRerankOnlyProvider(provider) && kind !== 'rerank') {
    throw new AppError(
      `"${publicName}" is on a ${provider} connection, which serves only rerank models. Set its kind to ${MODEL_KIND_LABELS.rerank}.`,
      400,
      'MODEL_KIND_MISMATCH',
    );
  }
  if (kind === 'rerank' && !canRerank(provider)) {
    throw new AppError(
      `"${publicName}" cannot be ${kindPhrase('rerank')} model: ${provider} connections cannot rerank. ` +
        'Pick a Jina, Cohere or OpenAI-compatible (OpenRouter) connection for a rerank model.',
      400,
      'MODEL_KIND_MISMATCH',
    );
  }
}

/**
 * The kind with its article, for a sentence: "a chat", "an embedding", "a decision", "a rerank".
 *
 * @param kind - A model kind.
 * @returns The lower-case kind name after "a" or "an".
 */
export function kindPhrase(kind: GatewayModelKind): string {
  const word = MODEL_KIND_LABELS[kind].toLowerCase();
  return `${/^[aeiou]/.test(word) ? 'an' : 'a'} ${word}`;
}
