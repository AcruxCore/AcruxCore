import type { Comparison, CompetitorSlug } from './comparisons';

/** The answer a cell opens with. It renders as a badge, so a row reads at a glance. */
export type Verdict = 'Yes' | 'Partial' | 'No';

/** One cell of the home page comparison: the answer, then the fact behind it. */
export interface HomeComparisonCell {
  verdict: Verdict;
  /** A few words on what the tool does on this row. Omitted when "No" says it all. */
  note?: string;
}

/**
 * The rows of `Comparison` that the home page summarises.
 *
 * Each one names a field of {@link Comparison}, so `home-comparison.test.ts` can
 * hold every cell here to the win, tie and loss flags recorded on `/compare`.
 */
export type HomeComparisonKey = Extract<
  keyof Comparison,
  'gateway' | 'toolCatalog' | 'auditLog' | 'promptTemplating' | 'promptOptimizer' | 'license'
>;

/** One row of the home page comparison. */
export interface HomeComparisonRow {
  key: HomeComparisonKey;
  /** What the reader gets, written so that "Yes" is the good answer. */
  label: string;
  acruxCore: HomeComparisonCell;
  competitors: Record<HomeCompetitorSlug, HomeComparisonCell>;
}

/**
 * The four tools the home page names, in column order.
 *
 * These are the tools the hero calls AcruxCore an alternative to. `/compare`
 * covers seven; the home page shows four so the table fits a laptop without a
 * sideways scroll.
 */
export const HOME_COMPETITORS = ['langfuse', 'mlflow', 'opik', 'phoenix'] as const satisfies readonly CompetitorSlug[];

/** One of the four tools in {@link HOME_COMPETITORS}. */
export type HomeCompetitorSlug = (typeof HOME_COMPETITORS)[number];

/**
 * The home page comparison, one row per capability.
 *
 * Every cell is a short restatement of the sourced fact in `comparisons.tsx`,
 * never a new claim. The test beside this file fails when a cell says "Yes" for
 * a tool on a row `/compare` records as an AcruxCore win, or anything but "Yes"
 * on a row it records as a tie or a win for the other tool.
 */
export const HOME_COMPARISON_ROWS: HomeComparisonRow[] = [
  {
    key: 'gateway',
    label: 'A gateway in the request path',
    acruxCore: { verdict: 'Yes', note: 'Routing, caching, budgets and virtual keys' },
    competitors: {
      langfuse: { verdict: 'Partial', note: 'Public beta: budgets and guardrails, no fallbacks' },
      mlflow: { verdict: 'Yes', note: 'More than 60 providers, with content guardrails' },
      opik: { verdict: 'No', note: 'Receives the trace after the call' },
      phoenix: { verdict: 'No', note: 'Your client calls the provider directly' },
    },
  },
  {
    key: 'toolCatalog',
    label: 'A versioned tool catalog',
    acruxCore: { verdict: 'Yes', note: 'Every version kept, and the gateway runs the tools' },
    competitors: {
      langfuse: { verdict: 'Partial', note: 'Saved schemas, with no versions' },
      mlflow: { verdict: 'Partial', note: 'A registry of whole MCP servers' },
      opik: { verdict: 'No' },
      phoenix: { verdict: 'No', note: 'A schema written per prompt' },
    },
  },
  {
    key: 'auditLog',
    label: 'An audit trail',
    acruxCore: { verdict: 'Yes', note: 'On every plan, and when self-hosted' },
    competitors: {
      langfuse: { verdict: 'Partial', note: 'Enterprise plan only' },
      mlflow: { verdict: 'No', note: 'None found' },
      opik: { verdict: 'No', note: 'None found' },
      phoenix: { verdict: 'No', note: 'None found' },
    },
  },
  {
    key: 'promptTemplating',
    label: 'Conditions and loops in prompt templates',
    acruxCore: { verdict: 'Yes', note: 'The same syntax as Jinja2' },
    competitors: {
      langfuse: { verdict: 'No', note: 'Variables only' },
      mlflow: { verdict: 'Yes', note: 'Full Jinja2' },
      opik: { verdict: 'Partial', note: 'In the SDK, not in the playground' },
      phoenix: { verdict: 'Partial', note: 'Mustache sections, with no if or for' },
    },
  },
  {
    key: 'promptOptimizer',
    label: 'A prompt optimizer in the dashboard',
    acruxCore: { verdict: 'Yes', note: 'Rewrites from failed cases, scored on several models' },
    competitors: {
      langfuse: { verdict: 'No', note: 'None in the product' },
      mlflow: { verdict: 'Partial', note: 'Experimental, started from the SDK' },
      opik: { verdict: 'Partial', note: 'Started from the SDK, with more algorithms' },
      phoenix: { verdict: 'Partial', note: 'A separate research repo' },
    },
  },
  {
    key: 'license',
    label: 'One open-source licence for the whole repository',
    acruxCore: { verdict: 'Yes', note: 'Apache 2.0' },
    competitors: {
      langfuse: { verdict: 'Partial', note: 'MIT, except the enterprise folders' },
      mlflow: { verdict: 'Yes', note: 'Apache 2.0' },
      opik: { verdict: 'Yes', note: 'Apache 2.0' },
      phoenix: { verdict: 'No', note: 'Elastic License 2.0' },
    },
  },
];
