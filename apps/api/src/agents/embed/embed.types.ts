import { z } from 'zod';
import { normalizeDomain } from './embed-domains';

/** Most allowed domains one embed may list. */
export const MAX_EMBED_DOMAINS = 20;
/** Default messages one client IP may send in a sliding hour. */
export const DEFAULT_MESSAGES_PER_HOUR = 20;
/** Default daily spend cap, in USD. */
export const DEFAULT_DAILY_BUDGET_USD = 5;

/**
 * Body of `PUT /agents/:id/embed`. Every field is optional: an absent field keeps its saved
 * value (or its default before the first save). Domains are normalized here, so a pasted URL
 * is stored as its host.
 */
export const SaveEmbedSchema = z.object({
  enabled: z.boolean().optional(),
  allowedDomains: z
    .array(z.string().max(300))
    .max(MAX_EMBED_DOMAINS, `List at most ${MAX_EMBED_DOMAINS} domains.`)
    .transform((list) => [...new Set(list.filter((d) => d.trim() !== '').map(normalizeDomain))])
    .optional(),
  title: z.string().max(80).optional(),
  greeting: z.string().max(500).optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'The colour must be a hex value such as #4f46e5.').optional(),
  messagesPerHour: z.number().int().min(1).max(1000).optional(),
  dailyBudgetUsd: z.number().min(0.01).max(10_000).optional(),
});
export type SaveEmbedDto = z.infer<typeof SaveEmbedSchema>;

/** The embed settings as the dashboard API returns them. */
export interface EmbedSettingsDto {
  /** Null until the first save. */
  publicId: string | null;
  enabled: boolean;
  allowedDomains: string[];
  title: string;
  greeting: string;
  color: string;
  messagesPerHour: number;
  dailyBudgetUsd: number;
  /** Spend under the widget's key since the budget last reset (00:00 UTC). */
  spentTodayUsd: number;
  /**
   * False when the widget's virtual key was revoked or deleted, or its daily budget was
   * deleted; the widget does not answer then, and the next save puts both back.
   */
  keyActive: boolean;
}
