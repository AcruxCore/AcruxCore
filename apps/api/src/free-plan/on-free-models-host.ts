import type { Prisma } from '@prisma/client';
import { loadFreePlanConfig } from './free-plan.config';

/**
 * Whether a connection reaches the same provider the free models run on (OpenRouter by default,
 * `FREE_PLAN_BASE_URL` when set). Only there does the free embedding model exist under the same
 * id, so a base can move to the team's key with its vectors as they are.
 *
 * @param conn - A connection: its provider and stored config.
 * @returns True for an OpenAI-compatible connection whose `base_url` host name equals the free
 *   models' host name; false when the server provides no free models or a URL does not parse.
 */
export function isOnFreeModelsHost(conn: { provider: string; config: Prisma.JsonValue }): boolean {
  const config = loadFreePlanConfig();
  if (config === null || conn.provider !== 'openai_compatible') return false;
  const raw = conn.config && typeof conn.config === 'object' && !Array.isArray(conn.config) ? conn.config.base_url : undefined;
  try {
    return new URL(String(raw ?? '')).hostname.toLowerCase() === new URL(config.baseUrl).hostname.toLowerCase();
  } catch {
    return false;
  }
}
