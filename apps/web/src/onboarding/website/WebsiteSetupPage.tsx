import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ApiError, useAgentEmbed, useDiscoverSitemap, hasDocumentsInFlight, useKnowledgeDocuments, useSitemap, useWebsiteSetup } from '@/api';
import { useAuth } from '@/auth/AuthContext';
import { snippetFor } from '@/agents/embed-format';
import { WidgetPreview } from '@/agents/WidgetPreview';
import { crawlLimitLine } from '@/knowledge/WebsitePanel';
import { LockNotice } from '@/plan/LockNotice';
import { isFreePlanError } from '@/plan/free-plan-errors';
import { formatCount } from '@/plan/plan-format';
import { usePlan } from '@/plan/usePlan';
import { useSetupPath } from '../useSetupPath';
import { Button, CopyButton, Field, Input, MonoBlock, NumberedCard, Spinner } from '@/ui';
import { PLATFORM_NOTES, WEBSITE_GUIDE_URL } from './platform-notes';

/** Search params that hold what the setup made, so a reload keeps steps 2 and 3. */
const AGENT_PARAM = 'agent';
const KB_PARAM = 'kb';

/** The line every member who cannot run the setup sees. */
export const ASK_ADMIN_TEXT = 'Ask a team owner or admin to add the assistant to your website.';

/**
 * Adds an address with no scheme the `https://` a browser would.
 *
 * @param value - An address as typed.
 */
function withScheme(value: string): string {
  const v = value.trim();
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(v) ? v : `https://${v}`;
}

/**
 * "Add an AI assistant to my website": the website address, then one request that builds the
 * knowledge base, prompt, agent and widget, then indexing progress with a live preview, then
 * the snippet with where to paste it. Everything it makes is an ordinary agent, prompt and
 * knowledge base, editable later.
 */
export function WebsiteSetupPage() {
  const { canManageTeam } = useAuth();
  const [params] = useSearchParams();
  const agentId = params.get(AGENT_PARAM);
  const kbId = params.get(KB_PARAM);
  const built = agentId !== null && kbId !== null;

  return (
    <div className="mx-auto flex w-full min-w-0 max-w-3xl flex-col gap-6" data-testid="website-setup">
      <header>
        <h1 className="text-[22px] font-semibold tracking-tight">Add an AI assistant to your website</h1>
        <p className="mt-1 text-[13px] text-muted">
          Give us your website&apos;s address. We read its pages and build an assistant that answers visitors&apos; questions
          from them. Then you paste one line of code into your site.
        </p>
      </header>

      {!canManageTeam ? (
        <p className="rounded-xl border border-line bg-surface px-4 py-3.5 text-[13px] text-ink" data-testid="website-ask-admin">
          {ASK_ADMIN_TEXT}
        </p>
      ) : (
        <ol className="flex flex-col gap-3">
          <NumberedCard n={1} title="Your website address" done={built} testId="setup-step-1">
            {built ? <p>Your assistant is ready.</p> : <AddressForm />}
          </NumberedCard>
          <NumberedCard n={2} title="Your assistant reads your pages" muted={!built} testId="setup-step-2">
            {built && <Progress agentId={agentId} kbId={kbId} />}
          </NumberedCard>
          <NumberedCard n={3} title="Add it to your website" muted={!built} testId="setup-step-3">
            {built && <Snippet agentId={agentId} kbId={kbId} />}
          </NumberedCard>
        </ol>
      )}
    </div>
  );
}

/**
 * The address, and the sitemap's address when it cannot be found. One button finds the sitemap
 * and, when it is there, builds everything at once.
 */
function AddressForm() {
  const navigate = useNavigate();
  const discover = useDiscoverSitemap();
  const setup = useWebsiteSetup();
  const [, setPath] = useSetupPath();
  const [address, setAddress] = useState('');
  // Null until a search finds no sitemap; then the sitemap field shows.
  const [sitemap, setSitemap] = useState<string | null>(null);
  const [error, setError] = useState<ApiError | Error | null>(null);
  const busy = discover.isPending || setup.isPending;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      let sitemapUrl = sitemap?.trim() ? withScheme(sitemap) : null;
      if (!sitemapUrl) {
        const found = await discover.mutateAsync(address.trim());
        if (!found.sitemapUrl) {
          setSitemap('');
          return;
        }
        sitemapUrl = found.sitemapUrl;
      }
      const result = await setup.mutateAsync({ siteUrl: address.trim(), sitemapUrl });
      // Remember the choice so Get started stays on the website path once the widget makes traces.
      setPath('website');
      navigate(`/setup/website?${AGENT_PARAM}=${result.agentId}&${KB_PARAM}=${result.knowledgeBaseId}`);
    } catch (err) {
      setError(err as Error);
    }
  }

  const code = error instanceof ApiError ? error.code : undefined;

  return (
    <form onSubmit={submit} className="flex w-full flex-col gap-3">
      <Field label="Website address" htmlFor="setup-address" hint="Your home page, such as example.com. A sitemap address works too.">
        <Input
          id="setup-address"
          required
          value={address}
          onChange={(e) => {
            setAddress(e.target.value);
            setSitemap(null);
          }}
          placeholder="example.com"
          autoComplete="url"
        />
      </Field>

      {sitemap !== null && (
        <div className="flex flex-col gap-2" data-testid="setup-sitemap">
          <p className="text-ink">
            We could not find a list of your pages (a sitemap) on this site. Most website builders make one. Paste its address
            here.
          </p>
          <Field label="Sitemap address" htmlFor="setup-sitemap-url" hint="Often https://your-site.com/sitemap.xml. Your website builder's help pages say where it is.">
            <Input
              id="setup-sitemap-url"
              required
              value={sitemap}
              onChange={(e) => setSitemap(e.target.value)}
              placeholder="https://example.com/sitemap.xml"
            />
          </Field>
        </div>
      )}

      {error && isFreePlanError(code) && <LockNotice reason={error.message} />}
      {error && !isFreePlanError(code) && (
        <p role="alert" className="text-danger">
          {error.message}
          {code === 'NO_CHAT_MODEL' || code === 'NO_EMBEDDING_MODEL' ? (
            <>
              {' '}
              <Link to="/gateway/models" className="text-accent hover:underline">Add a model</Link>
            </>
          ) : null}
        </p>
      )}

      <div className="flex items-center gap-3">
        <Button type="submit" variant="primary" disabled={busy}>
          {busy ? 'Working…' : 'Create my assistant'}
        </Button>
        {busy && (
          <span className="flex items-center gap-2 text-[12.5px] text-muted">
            <Spinner /> {discover.isPending ? 'Looking for your pages…' : 'Creating your assistant…'}
          </span>
        )}
      </div>
    </form>
  );
}

/** How the first crawl is going, and a live widget to ask questions while it runs. */
function Progress({ agentId, kbId }: { agentId: string; kbId: string }) {
  const sitemap = useSitemap(kbId);
  const docs = useKnowledgeDocuments(kbId);
  const embed = useAgentEmbed(agentId);
  const { plan } = usePlan();
  const [preview, setPreview] = useState(false);
  const ready = (docs.data ?? []).filter((d) => d.status === 'ready').length;
  const pages = `${formatCount(ready)} ${ready === 1 ? 'page' : 'pages'}`;
  const s = sitemap.data;
  const publicId = embed.data?.enabled ? embed.data.publicId : null;
  // The sitemap goes idle once the page list is read, while its pages are still being ingested.
  // The reading is finished only when the crawl is over and no page is pending or processing;
  // the documents query polls itself until then. A documents list that failed to load
  // cannot say more, so it does not hold the screen on "reading".
  const docsSettling = (docs.data === undefined && !docs.isError) || hasDocumentsInFlight(docs.data);
  const unread = (docs.data ?? []).filter((d) => d.status === 'failed' || d.status === 'needs_content').length;

  return (
    <div className="flex w-full flex-col gap-3" data-testid="setup-progress">
      {/* A failed read keeps the last answer when there is one; only a first read that failed, or
          a base with no website, replaces the progress line. */}
      {s === undefined && sitemap.isError ? (
        <p role="alert" className="text-danger" data-testid="setup-progress-error">
          Could not check on your pages: {errorText(sitemap.error)}. See them on the{' '}
          <Link to="/knowledge" className="text-accent hover:underline">Knowledge</Link> page.
        </p>
      ) : s === null ? (
        <p className="text-ink" data-testid="setup-progress-none">
          This knowledge base has no website to read. Add one on the{' '}
          <Link to="/knowledge" className="text-accent hover:underline">Knowledge</Link> page.
        </p>
      ) : !s ? (
        <Spinner />
      ) : s.status === 'queued' ? (
        <p className="flex items-center gap-2 text-ink"><Spinner /> Waiting to start reading your pages.</p>
      ) : s.status === 'running' || docsSettling ? (
        <p className="flex items-center gap-2 text-ink"><Spinner /> Reading your pages: {pages} ready so far.</p>
      ) : (
        <p className="text-ink">Done: {pages} ready.</p>
      )}
      {s && s.status === 'idle' && !docsSettling && unread > 0 && (
        <p className="text-ink" data-testid="setup-progress-unread">
          {unread} {unread === 1 ? 'page' : 'pages'} could not be read. See them on the{' '}
          <Link to="/knowledge" className="text-accent hover:underline">Knowledge</Link> page.
        </p>
      )}
      {s?.lastError && (
        <p role="alert" className="text-danger">
          {s.lastError}
        </p>
      )}
      {s?.limitedBy === 'free_plan' && plan && plan.plan !== 'none' && <LockNotice reason={crawlLimitLine(plan)} />}

      {publicId && (
        <div className="flex flex-col items-start gap-1.5">
          <Button size="sm" onClick={() => setPreview((p) => !p)}>
            {preview ? 'Close the preview' : 'Try your assistant on this page'}
          </Button>
          <p className="text-[12px] text-faint">
            The chat button appears in the bottom-right corner. You can ask questions while pages are still being added.
          </p>
          {preview && <WidgetPreview publicId={publicId} />}
        </div>
      )}
    </div>
  );
}

/** The snippet, where it runs, and where to paste it on the common website builders. */
function Snippet({ agentId, kbId }: { agentId: string; kbId: string }) {
  const embed = useAgentEmbed(agentId);
  if (!embed.data && embed.isError) {
    return (
      <p role="alert" className="text-danger" data-testid="setup-snippet-error">
        Could not load the code for your website: {errorText(embed.error)}. It is on your agent&apos;s Embed tab, under{' '}
        <Link to="/agents" className="text-accent hover:underline">Agents</Link>.
      </p>
    );
  }
  if (!embed.data) return <Spinner />;
  const { publicId, allowedDomains } = embed.data;
  if (!publicId) return <p>The widget has no code yet. Open the agent&apos;s Embed tab and save it.</p>;
  const snippet = snippetFor(publicId, window.location.origin);

  return (
    <div className="flex w-full min-w-0 flex-col gap-3" data-testid="setup-snippet">
      <div className="flex w-full items-center gap-2">
        <p className="min-w-0 flex-1">
          Paste this code before <span className="font-mono">&lt;/body&gt;</span> on every page that should show the chat.
        </p>
        <CopyButton value={snippet} label="Copy code" />
      </div>
      <div className="w-full">
        <MonoBlock value={snippet} collapsible={false} />
      </div>
      {allowedDomains.length > 0 && (
        <p>
          The chat works only on {allowedDomains.join(' and ')}. To change that, open the{' '}
          <Link to={`/agents/${agentId}?tab=embed`} className="text-accent hover:underline">agent&apos;s Embed tab</Link>.
        </p>
      )}

      <dl className="flex w-full flex-col divide-y divide-line-soft rounded-lg border border-line-soft" data-testid="setup-platforms">
        {PLATFORM_NOTES.map((n) => (
          <div key={n.platform} className="flex flex-col gap-0.5 px-3 py-2 sm:flex-row sm:gap-3">
            <dt className="w-28 flex-none font-medium text-ink">{n.platform}</dt>
            <dd>{n.steps}</dd>
          </div>
        ))}
      </dl>
      <p>
        <a href={WEBSITE_GUIDE_URL} target="_blank" rel="noreferrer" className="text-accent hover:underline">
          Read the full guide
        </a>
        . Everything here is an ordinary agent, prompt and knowledge base, so you can change it later on the{' '}
        <Link to={`/agents/${agentId}`} className="text-accent hover:underline">agent</Link> and{' '}
        <Link to={`/knowledge/${kbId}`} className="text-accent hover:underline">knowledge base</Link> pages.
      </p>
    </div>
  );
}

/** The API's own message for a failed read, or a plain fallback for anything else. */
function errorText(e: unknown): string {
  return e instanceof ApiError ? e.message : 'the request failed';
}
