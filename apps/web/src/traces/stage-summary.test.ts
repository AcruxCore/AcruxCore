import { describe, expect, it } from 'vitest';
import { stageSummary } from './stage-summary';

describe('stageSummary', () => {
  it('says how many candidates a rerank ranked and how many it kept', () => {
    expect(stageSummary({ kind: 'rerank', status: 'ok', attributes: { candidates: 20, kept: 4 } })).toBe('top 4 of 20');
  });

  it('says how many passages a decision kept, of how many', () => {
    expect(stageSummary({ kind: 'decision', status: 'ok', attributes: { kept: 1, dropped: 2, threshold: 0.6 } })).toBe('kept 1 of 3');
  });

  it('says what the search did instead when the stage failed', () => {
    expect(stageSummary({ kind: 'rerank', status: 'error', attributes: { candidates: 5, kept: 3 } })).toBe('failed · kept search order');
    expect(stageSummary({ kind: 'decision', status: 'error', attributes: { kept: 3, dropped: 0 } })).toBe('failed · kept every passage');
  });

  it('is null for any other span, or one missing the counts', () => {
    expect(stageSummary({ kind: 'llm', status: 'ok', attributes: { kept: 1 } })).toBeNull();
    expect(stageSummary({ kind: 'rerank', status: 'ok', attributes: {} })).toBeNull();
  });
});
