import { z } from 'zod';
import { WebUrlSchema } from '../knowledge/website/website.types';
import type { EmbedSettingsDto } from '../agents/embed/embed.types';

/**
 * Turns the address a person typed into an absolute URL: `example.com` becomes
 * `https://example.com/`, and an address that already has a scheme keeps it.
 *
 * @param raw - The address as typed, e.g. `example.com`, `Example.com/help` or `http://example.com`.
 * @returns The normalized URL (host lowercased, `/` path when none), or the trimmed input when it
 *   cannot be parsed, so the URL check that follows reports it.
 */
export function toSiteUrl(raw: string): string {
  const trimmed = raw.trim();
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    return new URL(withScheme).toString();
  } catch {
    return trimmed;
  }
}

/** A site or sitemap address: a scheme is optional (https is assumed), then the crawler's URL rules. */
const SiteAddressSchema = z.preprocess((v) => (typeof v === 'string' ? toSiteUrl(v) : v), WebUrlSchema);

/** Body of `POST /website-setup/discover`. */
export const DiscoverSitemapSchema = z.object({
  url: SiteAddressSchema,
});
export type DiscoverSitemapDto = z.infer<typeof DiscoverSitemapSchema>;

/** Body of `POST /website-setup`. */
export const WebsiteSetupSchema = z.object({
  /** The website the assistant answers for; its host names the new rows and the widget's domains. */
  siteUrl: SiteAddressSchema,
  /** The sitemap the knowledge base crawls, usually what `discover` found. */
  sitemapUrl: SiteAddressSchema,
});
export type WebsiteSetupDto = z.infer<typeof WebsiteSetupSchema>;

/** What `POST /website-setup/discover` answers. */
export interface DiscoverSitemapResult {
  /** The first address that answered with a sitemap, or null when none did. */
  sitemapUrl: string | null;
  /** Every address requested, in order. */
  tried: string[];
}

/** What `POST /website-setup` answers: the ids of what it built, and the widget's settings. */
export interface WebsiteSetupResult {
  agentId: string;
  knowledgeBaseId: string;
  promptId: string;
  embed: EmbedSettingsDto;
}
