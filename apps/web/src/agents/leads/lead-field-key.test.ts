import { describe, expect, it } from 'vitest';
import { keyFromLabel } from './lead-field-key';

describe('keyFromLabel', () => {
  it.each([
    ['Team size', 'team_size'],
    ['  Company  ', 'company'],
    ['Budget ($/month)', 'budget_month'],
    ['2nd phone', 'nd_phone'],
    ['Café name', 'cafe_name'],
    ['!!!', 'field'],
    ['a'.repeat(60), 'a'.repeat(40)],
  ])('%s → %s', (label, key) => {
    expect(keyFromLabel(label)).toBe(key);
    expect(key).toMatch(/^[a-z][a-z0-9_]{0,39}$/);
  });
});
