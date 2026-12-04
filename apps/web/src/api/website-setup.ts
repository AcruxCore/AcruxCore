import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { AgentEmbed } from './agents';
import { api } from './client';
import { keys } from './queryClient';

/** Response of `POST /website-setup/discover`. */
export interface DiscoverSitemapResult {
  /** The sitemap found, or null when none of the usual places has one. */
  sitemapUrl: string | null;
  /** Every address requested, in order. */
  tried: string[];
}

/** Response of `POST /website-setup`: what the one request created. */
export interface WebsiteSetupResult {
  agentId: string;
  knowledgeBaseId: string;
  promptId: string;
  /** The widget's settings; `publicId` goes into the snippet. */
  embed: AgentEmbed;
}

/**
 * Finds a website's sitemap from its address (owner/admin, session only): the address itself
 * when it has a path, the `Sitemap:` lines of robots.txt, then `/sitemap.xml` and
 * `/sitemap_index.xml`.
 *
 * @returns The mutation; its argument is the address as typed, with or without `https://`.
 */
export function useDiscoverSitemap() {
  return useMutation({
    mutationFn: (url: string) => api<DiscoverSitemapResult>('/website-setup/discover', { method: 'POST', body: { url } }),
  });
}

/**
 * Builds a website assistant in one request (owner/admin, session only): a knowledge base that
 * reads the sitemap, a prompt, an agent on it, and the widget turned on for the site's domain.
 * All or nothing: on an error nothing is left behind.
 *
 * @returns The mutation; on success the agents, knowledge bases and plan are read again.
 */
export function useWebsiteSetup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { siteUrl: string; sitemapUrl: string }) =>
      api<WebsiteSetupResult>('/website-setup', { method: 'POST', body }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['agents'] });
      void qc.invalidateQueries({ queryKey: ['knowledge'] });
      void qc.invalidateQueries({ queryKey: ['prompts'] });
      void qc.invalidateQueries({ queryKey: keys.plan });
    },
  });
}
