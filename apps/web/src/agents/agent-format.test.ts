import { describe, expect, it } from 'vitest';
import type { AgentRun } from '@/api';
import {
  applyRunEvent,
  cardErrorsFor,
  newKbChoice,
  formatCost,
  parseVariables,
  runStatusView,
  summarizeArguments,
  previewToolName,
  type ChatTurn,
} from './agent-format';

const RUN: AgentRun = {
  id: 'r1',
  agentId: 'a1',
  conversationId: 'c1',
  status: 'succeeded',
  source: 'dashboard',
  input: { message: 'Refunds?', variables: {} },
  output: 'Within 30 days.',
  stepCount: 2,
  traceId: 't1',
  promptVersionId: 'v1',
  model: 'chat',
  totalTokens: 30,
  costUsd: 0.00004,
  error: null,
  startedAt: '2026-11-24T10:00:00.000Z',
  endedAt: '2026-11-24T10:00:01.000Z',
  steps: [
    { kind: 'llm', content: null, toolCalls: [{ name: 'search_docs', arguments: '{"query":"refund"}' }] },
    { kind: 'tool', name: 'search_docs', ok: true, preview: 'Refunds within 30 days.' },
    { kind: 'llm', content: 'Within 30 days.', toolCalls: [] },
  ],
};

describe('applyRunEvent', () => {
  const start: ChatTurn = { runId: null, message: 'Refunds?', steps: [], output: null, traceId: null, status: 'running', error: null };

  it('collects steps as they stream, then takes the stored run', () => {
    let t = applyRunEvent(start, { type: 'run.started', runId: 'r1', traceId: 't1', conversationId: 'c1' });
    t = applyRunEvent(t, { type: 'step.llm', step: 1, content: null, toolCalls: [{ name: 'search_docs', arguments: '{}' }] });
    t = applyRunEvent(t, { type: 'step.tool', step: 1, name: 'search_docs', ok: false, preview: 'boom' });
    expect(t).toMatchObject({ runId: 'r1', traceId: 't1', status: 'running' });
    expect(t.steps.map((s) => s.kind)).toEqual(['llm', 'tool']);

    const done = applyRunEvent(t, { type: 'run.completed', run: RUN });
    expect(done).toMatchObject({ status: 'succeeded', output: 'Within 30 days.', message: 'Refunds?' });
    expect(done.steps).toHaveLength(3);
  });

  it('keeps the error of a failed run, with or without the stored run', () => {
    const error = { code: 'PROVIDER_ERROR', message: 'down' };
    expect(applyRunEvent(start, { type: 'run.failed', error })).toMatchObject({ status: 'failed', error });
    const withRun = applyRunEvent(start, { type: 'run.failed', run: { ...RUN, status: 'failed', output: null }, error });
    expect(withRun).toMatchObject({ status: 'failed', error, runId: 'r1' });
  });
});

describe('newKbChoice', () => {
  it('attaches with the API defaults: 5 results, no reranker, no decision model, threshold 0.5', () => {
    expect(newKbChoice('a')).toEqual({ knowledgeBaseId: 'a', topK: 5, rerankModelId: null, deciderModelId: null, deciderThreshold: 0.5 });
  });
});

describe('cardErrorsFor', () => {
  const kb = (id: string, over: Partial<ReturnType<typeof newKbChoice>> = {}) => ({ ...newKbChoice(id), ...over });

  it('puts DECISIONS_UNSUPPORTED on the cards whose decision model changed since the last save', () => {
    const choices = [kb('a', { deciderModelId: 'm1' }), kb('b', { deciderModelId: 'm2' }), kb('c')];
    const saved = [
      { id: 'a', deciderModelId: 'm1', rerankModelId: null },
      { id: 'b', deciderModelId: null, rerankModelId: null },
    ];
    expect(cardErrorsFor('DECISIONS_UNSUPPORTED', 'no', choices, saved)).toEqual({ b: { decider: 'no' } });
  });

  it('puts RERANK_PROBE_FAILED on the cards whose rerank model changed, and ignores other errors', () => {
    const choices = [kb('a', { rerankModelId: 'r1' }), kb('b', { rerankModelId: 'r2' }), kb('c')];
    const saved = [
      { id: 'a', deciderModelId: null, rerankModelId: 'r1' },
      { id: 'b', deciderModelId: null, rerankModelId: 'r1' },
    ];
    expect(cardErrorsFor('RERANK_PROBE_FAILED', 'bad key', choices, saved)).toEqual({ b: { rerank: 'bad key' } });
    expect(cardErrorsFor('RERANK_PROBE_FAILED', 'bad key', [kb('a', { rerankModelId: 'r1' })], saved)).toEqual({ a: { rerank: 'bad key' } });
    expect(cardErrorsFor('VALIDATION_ERROR', 'bad', choices, [])).toBeNull();
  });
});

describe('previewToolName', () => {
  it('follows the API: search_ for documents, query_ for tables, lower snake case, 50 characters at most', () => {
    expect(previewToolName('Product Docs (EU)', 'documents')).toBe('search_product_docs_eu');
    expect(previewToolName('Orders 2026', 'tables')).toBe('query_orders_2026');
    expect(previewToolName('!!!', 'documents')).toBe('search_knowledge');
    expect(previewToolName(`${'a'.repeat(49)} b`, 'tables')).toBe(`query_${'a'.repeat(49)}`);
  });
});

describe('small formatters', () => {
  it('labels run statuses', () => {
    expect(runStatusView('max_steps')).toEqual({ label: 'Hit step limit', tone: 'warn' });
    expect(runStatusView('running').label).toBe('Running');
  });

  it('formats cost', () => {
    expect(formatCost(null)).toBe('—');
    expect(formatCost(0)).toBe('$0');
    expect(formatCost(0.00004)).toBe('<$0.0001');
    expect(formatCost(0.0012)).toBe('$0.0012');
    expect(formatCost(1.5)).toBe('$1.50');
  });

  it('summarizes tool arguments', () => {
    expect(summarizeArguments('{"query":"refund policy","topK":3}')).toBe('query: "refund policy", topK: 3');
    expect(summarizeArguments('not json')).toBe('not json');
    expect(summarizeArguments(JSON.stringify({ q: 'x'.repeat(200) }), 20)).toHaveLength(20);
  });

  it('parses the variables box', () => {
    expect(parseVariables('  ')).toEqual({ ok: true, value: {} });
    expect(parseVariables('{"tone":"calm"}')).toEqual({ ok: true, value: { tone: 'calm' } });
    expect(parseVariables('[1]').ok).toBe(false);
    expect(parseVariables('{bad').ok).toBe(false);
  });
});
