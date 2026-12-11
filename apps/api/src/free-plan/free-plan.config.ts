import type { FreePlanConfig, FreePlanLimits, Limit } from './free-plan.types';

/**
 * The free plan's defaults: what a setting is when its env var is unset. acruxcore.com runs on
 * these, and the public pricing page shows them, so a change here is a change to the hosted
 * offer.
 */
export const FREE_PLAN_DEFAULTS = {
  answersPerMonth: 100,
  websitePages: 200,
  documents: 20,
  pdfPages: 50,
  spreadsheetFiles: 5,
  spreadsheetMb: 5,
  // `:floor` makes OpenRouter pick the cheapest provider serving the model.
  chatModel: 'deepseek/deepseek-v4-flash:floor',
  embeddingModel: 'openai/text-embedding-3-small',
  baseUrl: 'https://openrouter.ai/api/v1',
} as const;

/** The word that turns one limit off. */
const UNLIMITED = 'unlimited';

const BYTES_PER_MB = 1024 * 1024;

/** Each limit's env var and its default, in the order they are checked. */
const LIMIT_VARS = [
  ['answersPerMonth', 'FREE_PLAN_ANSWERS_PER_MONTH', FREE_PLAN_DEFAULTS.answersPerMonth],
  ['websitePages', 'FREE_PLAN_WEBSITE_PAGES', FREE_PLAN_DEFAULTS.websitePages],
  ['documents', 'FREE_PLAN_DOCUMENTS', FREE_PLAN_DEFAULTS.documents],
  ['pdfPages', 'FREE_PLAN_PDF_PAGES', FREE_PLAN_DEFAULTS.pdfPages],
  ['spreadsheetFiles', 'FREE_PLAN_SPREADSHEET_FILES', FREE_PLAN_DEFAULTS.spreadsheetFiles],
] as const;

// Unset or blank means the default; `unlimited` means no limit; a whole number (0 included) is
// kept. Anything else throws, so a typo never silently gives away the default or everything.
function readLimit(name: string, fallback: number): Limit {
  const raw = process.env[name]?.trim();
  if (raw === undefined || raw === '') return fallback;
  if (raw.toLowerCase() === UNLIMITED) return null;
  if (!/^\d+$/.test(raw)) {
    throw new Error(`${name} must be a whole number or "${UNLIMITED}" (got "${raw}").`);
  }
  return Number.parseInt(raw, 10);
}

// A free-text setting: unset or blank means the default.
function readText(name: string, fallback: string): string {
  const raw = process.env[name]?.trim();
  return raw ? raw : fallback;
}

// Reads and checks every limit. Throws on the first bad value, naming its variable.
function readLimits(): FreePlanLimits {
  const limits = {} as Record<keyof FreePlanLimits, Limit>;
  for (const [key, name, fallback] of LIMIT_VARS) limits[key] = readLimit(name, fallback);
  const mb = readLimit('FREE_PLAN_SPREADSHEET_MB', FREE_PLAN_DEFAULTS.spreadsheetMb);
  limits.spreadsheetBytes = mb === null ? null : mb * BYTES_PER_MB;
  return limits;
}

// Reads the base URL and refuses one that is not an http(s) URL.
function readBaseUrl(): string {
  const url = readText('FREE_PLAN_BASE_URL', FREE_PLAN_DEFAULTS.baseUrl);
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`FREE_PLAN_BASE_URL must be an http(s) URL (got "${url}").`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`FREE_PLAN_BASE_URL must be an http(s) URL (got "${url}").`);
  }
  return url;
}

/**
 * Reads the free plan from `process.env`. Read on every call rather than memoized, so a changed
 * value (a rotated key, a new chat model, a test's env) applies without a restart.
 *
 * @returns The free plan, or null when `PLATFORM_OPENROUTER_API_KEY` is unset or blank, which
 *   means this server provides no free models and behaves as it did before the free plan.
 * @throws {Error} If a free-plan setting holds a bad value. {@link assertFreePlanConfig} runs the
 *   same checks at start, so a running server only meets this if its env changed after boot.
 */
export function loadFreePlanConfig(): FreePlanConfig | null {
  const apiKey = process.env.PLATFORM_OPENROUTER_API_KEY?.trim();
  if (!apiKey) return null;
  return {
    apiKey,
    chatModel: readText('FREE_PLAN_CHAT_MODEL', FREE_PLAN_DEFAULTS.chatModel),
    embeddingModel: readText('FREE_PLAN_EMBEDDING_MODEL', FREE_PLAN_DEFAULTS.embeddingModel),
    baseUrl: readBaseUrl(),
    limits: readLimits(),
  };
}

/**
 * Checks every free-plan setting at start, whether or not the platform key is set, so a bad
 * value stops the API with a message instead of surfacing later on a user's request.
 *
 * @throws {Error} Naming the variable, when a limit is not a whole number or `unlimited`, or
 *   `FREE_PLAN_BASE_URL` is not an http(s) URL.
 */
export function assertFreePlanConfig(): void {
  readLimits();
  readBaseUrl();
}
