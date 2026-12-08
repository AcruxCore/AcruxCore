import { describe, expect, it } from 'vitest';
import { quotaPressure } from './quota-pressure';
import { makePlan } from './test-plan';

const usage = { answersThisMonth: 0, websitePages: 0, documents: 0, spreadsheetFiles: 0, spreadsheetBytes: 0 };

describe('quotaPressure', () => {
  it('is calm for a free team under 80% of every limit', () => {
    expect(quotaPressure(makePlan('free', { usage: { ...usage, websitePages: 159 } }))).toBe('calm');
  });

  it('is near at 80% of a limit', () => {
    expect(quotaPressure(makePlan('free', { usage: { ...usage, websitePages: 160 } }))).toBe('near');
    expect(quotaPressure(makePlan('free', { usage: { ...usage, answersThisMonth: 80 } }))).toBe('near');
  });

  it('is none on a server without free models', () => {
    expect(quotaPressure(makePlan('none'))).toBe('none');
  });

  it('is none for an own-key team with nothing left on the free models', () => {
    expect(quotaPressure(makePlan('own_key', { agentsOnFreeModel: 0, basesOnFreeModel: 0 }))).toBe('none');
  });

  it('is near for an own-key team whose base on the free model is at the page limit', () => {
    expect(quotaPressure(makePlan('own_key', { basesOnFreeModel: 1, usage: { ...usage, websitePages: 200 } }))).toBe('near');
  });

  it('ignores spreadsheets on an own key, whose limit the key already lifted', () => {
    expect(quotaPressure(makePlan('own_key', { basesOnFreeModel: 1, usage: { ...usage, spreadsheetFiles: 5 } }))).toBe('calm');
  });

  it('ignores the answer count on an own key once no assistant is on the free model', () => {
    expect(quotaPressure(makePlan('own_key', { agentsOnFreeModel: 0, basesOnFreeModel: 1, usage: { ...usage, answersThisMonth: 100 } }))).toBe('calm');
  });

  it('ignores a null (unlimited) limit', () => {
    const plan = makePlan('free', { usage: { ...usage, websitePages: 999 } });
    expect(quotaPressure({ ...plan, limits: { ...plan.limits!, websitePages: null } })).toBe('calm');
  });
});
