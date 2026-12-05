import { describe, expect, it } from 'vitest';
import { COMPARISONS } from './comparisons';
import { HOME_COMPARISON_ROWS, HOME_COMPETITORS } from './home-comparison';

/**
 * The home page table is a summary of `/compare`, so it may not be kinder or
 * harsher to a tool than the sourced rows are. `comparisons.tsx` records who a
 * row favours; these tests hold every summary cell to that record.
 */
describe('home page comparison', () => {
  const cells = HOME_COMPARISON_ROWS.flatMap((row) =>
    HOME_COMPETITORS.map((slug) => ({ row, slug, cell: row.competitors[slug], fact: COMPARISONS[slug][row.key] })),
  );

  it('says Yes for AcruxCore on every row it shows', () => {
    for (const row of HOME_COMPARISON_ROWS) expect(row.acruxCore.verdict).toBe('Yes');
  });

  it.each(cells.filter(({ fact }) => fact.acruxWins).map((c) => [`${c.slug}.${c.row.key}`, c] as const))(
    '%s is an AcruxCore win on /compare, so the other tool is not given a Yes',
    (_name, { cell }) => {
      expect(cell.verdict).not.toBe('Yes');
    },
  );

  it.each(
    cells.filter(({ fact }) => fact.tie || fact.competitorWins).map((c) => [`${c.slug}.${c.row.key}`, c] as const),
  )('%s is a tie or a win for the other tool on /compare, so it gets a Yes', (_name, { cell }) => {
    expect(cell.verdict).toBe('Yes');
  });

  it('has a cell for each of the four tools on every row', () => {
    for (const row of HOME_COMPARISON_ROWS) {
      expect(Object.keys(row.competitors).sort()).toEqual([...HOME_COMPETITORS].sort());
    }
  });
});
