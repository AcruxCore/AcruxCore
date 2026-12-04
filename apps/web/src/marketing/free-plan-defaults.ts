/**
 * The free plan's limits as the public pricing page states them: acruxcore.com's hosted
 * numbers, which are the API's defaults.
 *
 * There is no package shared by `apps/api` and `apps/web`, so this file repeats
 * `FREE_PLAN_DEFAULTS` from `apps/api/src/free-plan/free-plan.config.ts`. The API test
 * `free-plan-defaults-match-web.test.ts` fails when the two differ, so a changed default cannot
 * leave the pricing page wrong. The page never reads a self-hoster's `.env`.
 */
export const FREE_PLAN_PUBLIC_DEFAULTS = {
  answersPerMonth: 100,
  websitePages: 200,
  documents: 20,
  pdfPages: 50,
  spreadsheetFiles: 5,
  spreadsheetMb: 5,
} as const;
