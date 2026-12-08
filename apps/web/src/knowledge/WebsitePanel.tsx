import { useEffect, useState, type FormEvent } from 'react';
import { useCrawlSitemap, useDeleteSitemap, useKnowledgeBase, useSaveSitemap, useSitemap } from '@/api';
import type { KnowledgeDocument, KnowledgeSitemap, PlanStatus } from '@/api';
import { LockNotice } from '@/plan/LockNotice';
import { formatCount } from '@/plan/plan-format';
import { usePlan } from '@/plan/usePlan';
import { ConfirmDialog } from '@/evaluations/ConfirmDialog';
import { timeAgo } from '@/lib/format';
import { shellSingleQuote } from '@/lib/shell-quote';
import { Badge, Button, CopyButton, Field, IconButton, Input, MonoBlock, Select, useToast } from '@/ui';
import { crawlSummaryLine, lastmodNote } from './knowledge-format';

const DEFAULT_PAGES = 200;
/** Most sitemaps one base reads; the API refuses more. */
export const MAX_SITEMAPS = 10;

/** Why the daily refresh is off for a base on the free embedding model, with the lock line. */
export const DAILY_REFRESH_LOCK_REASON = 'Daily refresh needs this knowledge base on your own embedding model.';

/**
 * The line under a crawl that the free page limit cut short. It says the limit belongs to the
 * free embedding model and is shared, so "End limited quota" is not read as "this base only".
 *
 * @param plan - From `GET /plan`; the numbers are the team's live usage and limit.
 * @returns e.g. "200 of 200 pages used on the free embedding model, shared by your knowledge bases on it. …"
 */
export function crawlLimitLine(plan: PlanStatus): string {
  const limit = plan.limits?.websitePages;
  const used = formatCount(plan.usage.websitePages);
  return `${used} of ${limit === null || limit === undefined ? 'your' : formatCount(limit)} pages used on the free embedding model, shared by your knowledge bases on it. End limited quota moves them to your own key.`;
}

/**
 * A documents base's website: the sitemap to read, how many pages and how often, and what the
 * last crawl did. The scheduled refresh trusts the sitemap's `<lastmod>` only, which the copy
 * says, and pages with no date are updated by **Re-crawl whole site**.
 */
export function WebsitePanel({ kbId, canWrite }: { kbId: string; canWrite: boolean }) {
  const sitemap = useSitemap(kbId);
  const { plan } = usePlan();
  // The free page limit and the daily-refresh lock follow the base's model, not the team's plan.
  const onFreeModel = useKnowledgeBase(kbId).data?.onFreeModel === true && plan !== null && plan.plan !== 'none';
  if (sitemap.isLoading) return null;
  return (
    <section aria-labelledby="website-heading" className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-4">
      <h2 id="website-heading" className="text-[15px] font-semibold">
        Website
      </h2>
      <p className="text-[12.5px] text-muted">
        Reads the pages listed in your site's sitemap and keeps each page's main text. A scheduled refresh adds new pages,
        removes pages that left the sitemap, and updates only pages whose sitemap entry has a newer last-modified date
        (<span className="font-mono">&lt;lastmod&gt;</span>). Pages with no date are updated only when you click{' '}
        <strong>Re-crawl whole site</strong>.
      </p>
      <SitemapForm kbId={kbId} saved={sitemap.data ?? null} canWrite={canWrite} plan={plan} onFreeModel={onFreeModel} />
      {sitemap.data && <CrawlStatus kbId={kbId} sitemap={sitemap.data} canWrite={canWrite} plan={plan} onFreeModel={onFreeModel} />}
    </section>
  );
}

function SitemapForm({
  kbId,
  saved,
  canWrite,
  plan,
  onFreeModel,
}: {
  kbId: string;
  saved: KnowledgeSitemap | null;
  canWrite: boolean;
  plan: PlanStatus | null;
  /** The base embeds on the free model: the page allowance shows and daily refresh is locked. */
  onFreeModel: boolean;
}) {
  const free = onFreeModel;
  const maxPages = plan?.baseLimits.sitemapPages ?? 1000;
  const pageLimit = plan?.limits?.websitePages;
  const pagesLeft = free && pageLimit !== null && pageLimit !== undefined ? Math.max(0, pageLimit - plan!.usage.websitePages) : null;
  const toast = useToast();
  const save = useSaveSitemap(kbId);
  const [urls, setUrls] = useState<string[]>(saved?.urls ?? ['']);
  const [pages, setPages] = useState(String(saved?.maxPages ?? DEFAULT_PAGES));
  const [refresh, setRefresh] = useState(saved?.refreshHours ? String(saved.refreshHours) : '');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!saved) return;
    setUrls(saved.urls);
    setPages(String(saved.maxPages));
    setRefresh(saved.refreshHours ? String(saved.refreshHours) : '');
  }, [saved?.urls.join('\n'), saved?.maxPages, saved?.refreshHours]); // eslint-disable-line react-hooks/exhaustive-deps

  const setUrlAt = (i: number, value: string) => setUrls((prev) => prev.map((u, j) => (j === i ? value : u)));

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await save.mutateAsync({ urls: urls.map((u) => u.trim()), maxPages: Number(pages), refreshHours: refresh ? Number(refresh) : null });
      toast.success(saved ? 'Website settings saved' : 'Website saved; the crawl has started');
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-3">
      <fieldset disabled={!canWrite} className="grid gap-3 sm:grid-cols-[1fr_140px_200px]">
        <Field
          label="Sitemap URL"
          htmlFor="kb-sitemap-url"
          hint="Usually https://your-site.com/sitemap.xml. A sitemap index works too. Several sitemaps are read in the order shown."
        >
          <div className="flex flex-col gap-2">
            {urls.map((u, i) => (
              <div key={i} className="flex items-center gap-2">
                <Input
                  id={i === 0 ? 'kb-sitemap-url' : undefined}
                  aria-label={i === 0 ? undefined : `Sitemap URL ${i + 1}`}
                  type="url"
                  required
                  placeholder="https://example.com/sitemap.xml"
                  value={u}
                  onChange={(e) => setUrlAt(i, e.target.value)}
                  className="min-w-0 flex-1"
                />
                {urls.length > 1 && canWrite && (
                  <IconButton tone="danger" aria-label={`Remove sitemap ${i + 1}`} onClick={() => setUrls((prev) => prev.filter((_, j) => j !== i))}>
                    −
                  </IconButton>
                )}
              </div>
            ))}
            {canWrite && urls.length < MAX_SITEMAPS && (
              <Button size="sm" variant="ghost" className="self-start" onClick={() => setUrls((prev) => [...prev, ''])}>
                + Add sitemap
              </Button>
            )}
          </div>
        </Field>
        <Field
          label="Page limit"
          htmlFor="kb-sitemap-pages"
          hint={
            pagesLeft === null
              ? `The first pages listed, up to ${formatCount(maxPages)}.`
              : `The first pages listed, up to ${formatCount(maxPages)}. Free plan: ${formatCount(pagesLeft)} of ${formatCount(pageLimit!)} website pages left.`
          }
        >
          <Input id="kb-sitemap-pages" type="number" min={1} max={maxPages} required value={pages} onChange={(e) => setPages(e.target.value)} />
        </Field>
        <Field label="Refresh" htmlFor="kb-sitemap-refresh" hint="Checks the sitemap for changed pages.">
          <Select id="kb-sitemap-refresh" value={refresh} onChange={(e) => setRefresh(e.target.value)}>
            <option value="">Only when I click</option>
            <option value="24" disabled={free}>
              Daily
            </option>
            <option value="168">Weekly</option>
          </Select>
        </Field>
      </fieldset>
      {free && <LockNotice reason={DAILY_REFRESH_LOCK_REASON} />}
      {error && (
        <p className="text-[13px] text-danger" role="alert">
          {error}
        </p>
      )}
      {canWrite && (
        <div>
          <Button type="submit" size="sm" variant="primary" disabled={save.isPending}>
            {save.isPending ? 'Saving…' : saved ? 'Save' : 'Save and crawl'}
          </Button>
        </div>
      )}
    </form>
  );
}

function CrawlStatus({
  kbId,
  sitemap,
  canWrite,
  plan,
  onFreeModel,
}: {
  kbId: string;
  sitemap: KnowledgeSitemap;
  canWrite: boolean;
  plan: PlanStatus | null;
  /** The base still embeds on the free model; a moved base drops the last crawl's limit line. */
  onFreeModel: boolean;
}) {
  const toast = useToast();
  const crawl = useCrawlSitemap(kbId);
  const remove = useDeleteSitemap(kbId);
  const [removeOpen, setRemoveOpen] = useState(false);
  const busy = sitemap.status !== 'idle';
  const note = sitemap.lastSummary ? lastmodNote(sitemap.lastSummary) : null;

  return (
    <div className="flex flex-col gap-2 border-t border-line-soft pt-3 text-[12.5px]">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={busy ? 'default' : 'muted'} dot={busy}>
          {sitemap.status === 'running' ? 'Crawling' : sitemap.status === 'queued' ? 'Queued' : 'Idle'}
        </Badge>
        <span className="text-muted">
          {sitemap.finishedAt ? `Last crawl ended ${timeAgo(sitemap.finishedAt)}` : 'Not crawled yet'}
          {sitemap.refreshHours ? ` · refreshes ${sitemap.refreshHours === 24 ? 'daily' : 'weekly'}` : ' · refreshes only when you click'}
        </span>
        {canWrite && (
          <div className="ml-auto flex gap-2">
            <Button
              size="sm"
              disabled={crawl.isPending}
              onClick={() =>
                crawl.mutate(true, {
                  onSuccess: () => toast.success('Re-crawl queued'),
                  onError: (err) => toast.error(err.message),
                })
              }
            >
              Re-crawl whole site
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setRemoveOpen(true)}>
              Remove website
            </Button>
          </div>
        )}
      </div>
      {sitemap.lastSummary && <p className="text-ink">{crawlSummaryLine(sitemap.lastSummary)}</p>}
      {sitemap.limitedBy === 'free_plan' && onFreeModel && plan && <LockNotice reason={crawlLimitLine(plan)} />}
      {sitemap.lastError && (
        <p className="text-danger" role="alert">
          {sitemap.lastError}
        </p>
      )}
      {note && <p className="rounded-lg bg-warn/10 px-3 py-2 text-ink">{note}</p>}
      <ConfirmDialog
        open={removeOpen}
        onOpenChange={setRemoveOpen}
        title="Remove this website?"
        description="This deletes the sitemap and every page the crawler added, so agents stop finding them. Pages you sent through the API stay."
        confirmLabel="Remove website"
        pending={remove.isPending}
        onConfirm={async () => {
          try {
            await remove.mutateAsync();
            setRemoveOpen(false);
            toast.success('Website removed');
          } catch (err) {
            toast.error((err as Error).message);
          }
        }}
      />
    </div>
  );
}

/**
 * Lists the pages the crawler could not read, with the call that sends a page's text. Shown
 * only when there are such pages.
 */
export function NeedsTextHelp({ kbId, docs }: { kbId: string; docs: KnowledgeDocument[] }) {
  const pages = docs.filter((d) => d.status === 'needs_content' && d.sourceUrl);
  if (pages.length === 0) return null;
  const example = pages[0]!.sourceUrl!;
  // The URL comes from the crawled site's sitemap, so it is untrusted: JSON-encode it for the
  // body, then shell-quote the whole body, or a `'$(…)'` in the URL runs in the user's shell.
  const body = `{"sourceUrl": ${JSON.stringify(example)}, "text": "# Page title\\n\\nThe page text"}`;
  const call = [
    `curl -X POST ${window.location.origin}/api/v1/knowledge-bases/${kbId}/documents \\`,
    `  -H "Authorization: Bearer $ACRUXCORE_API_KEY" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d ${shellSingleQuote(body)}`,
  ].join('\n');
  return (
    <section aria-labelledby="needs-text-heading" className="flex flex-col gap-2 rounded-xl border border-line bg-surface p-4 text-[12.5px]">
      <div className="flex items-center gap-2">
        <h3 id="needs-text-heading" className="flex-1 text-[14px] font-semibold">
          Pages that need their text
        </h3>
        <CopyButton value={call} label="Copy call" />
      </div>
      <p className="text-muted">
        The crawler found too little text on {pages.length === 1 ? 'this page' : `these ${pages.length} pages`}, usually because the
        page builds its text with JavaScript. Scrape the text yourself and send it with the page's URL. Crawls never overwrite a
        page you sent.
      </p>
      <MonoBlock value={call} collapsible={false} />
    </section>
  );
}
