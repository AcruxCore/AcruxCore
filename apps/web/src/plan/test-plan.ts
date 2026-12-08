import type { PlanKind, PlanStatus } from '@/api';

/**
 * A `GET /plan` body for tests, shaped like the API's real answer with the default limits.
 *
 * @param plan - Which plan; `none` gets null limits, as the API sends.
 * @param overrides - Fields to replace.
 */
export function makePlan(plan: PlanKind, overrides: Partial<PlanStatus> = {}): PlanStatus {
  return {
    plan,
    limits:
      plan === 'none'
        ? null
        : { answersPerMonth: 100, websitePages: 200, documents: 20, pdfPages: 50, spreadsheetFiles: 5, spreadsheetBytes: 5 * 1024 * 1024 },
    usage: { answersThisMonth: 12, websitePages: 37, documents: 2, spreadsheetFiles: 1, spreadsheetBytes: 2 * 1024 * 1024 },
    ownConnection: plan === 'own_key' ? { id: 'c1', provider: 'openai_compatible', label: 'My OpenRouter' } : null,
    agentsOnFreeModel: 0,
    basesOnFreeModel: plan === 'none' ? 0 : 1,
    baseLimits: { sitemapPages: 1000, filesPerUpload: 20, fileBytes: 10 * 1024 * 1024, pdfPages: 5000, tableFiles: 20, tablesBytes: 50 * 1024 * 1024 },
    ...overrides,
  };
}
