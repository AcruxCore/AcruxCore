import { describe, expect, it } from 'vitest';
import { NEEDS, matchingPlatforms } from './llmops-needs';

describe('matchingPlatforms', () => {
  it('returns null when nothing is selected, so every card shows', () => {
    expect(matchingPlatforms([])).toBeNull();
  });

  it('keeps only platforms that meet every selected need', () => {
    expect([...matchingPlatforms(['gateway', 'jinja'])!].sort()).toEqual(['acruxcore', 'mlflow']);
  });

  it('returns an empty set when no platform meets them all', () => {
    expect(matchingPlatforms(['org', 'tools'])!.size).toBe(0);
  });

  it('gives every chip a unique id and at least one match', () => {
    expect(new Set(NEEDS.map((n) => n.id)).size).toBe(NEEDS.length);
    for (const need of NEEDS) expect(Object.keys(need.matches).length).toBeGreaterThan(0);
  });
});
