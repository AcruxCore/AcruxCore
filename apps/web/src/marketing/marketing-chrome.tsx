import { useEffect, useState, type ReactNode, type CSSProperties } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { getTheme, toggleTheme, type Theme } from '@/lib/theme';
import { useOptionalAuth } from '@/auth/auth-context-core';
import { DEFAULT_NEXT } from '@/auth/next-param';
import { REOPEN_COOKIE_BANNER_EVENT } from '@/ui';
import { BrandLockup } from './brand';

/** Public docs site. */
/**
 * The landing page's `<title>`, in one place.
 *
 * It is needed in three: the hand-written head in `apps/web/index.html` (what a
 * crawler reads), the `/` entry in `ROUTES` (what the sitemap and llms.txt
 * describe), and {@link useDocumentTitle} on the page itself (what the tab says
 * after client-side navigation). The third one silently wins over the first,
 * because hydration runs after the crawler-visible HTML is already parsed — so a
 * title updated in the HTML and forgotten here looked correct in the built file
 * and reverted in a real browser. `structured-data.test.ts` asserts the HTML
 * still matches this constant.
 */
export const LANDING_TITLE = 'AcruxCore — the open-source LLMOps platform';

export const DOCS_URL = 'https://docs.acruxcore.com';

/**
 * The blog, on the main domain since it moved off the docs host (cross-cutting
 * FAQ Q129). No trailing slash, so `${BLOG_URL}/<slug>` reads naturally; the
 * index itself is `${BLOG_URL}/`, its one canonical form.
 */
export const BLOG_URL = 'https://acruxcore.com/blog';

/** Public source mirror — Apache License 2.0, synced from every deploy to `main`. */
export const GITHUB_URL = 'https://github.com/AcruxCore/AcruxCore';

/**
 * The single public inbox. Every contact path on the site — general questions,
 * sales, self-hosting, and security disclosure — resolves here rather than to a
 * per-topic alias, so a visitor never has to guess the right address.
 */
export const SUPPORT_EMAIL = 'support@acruxcore.com';

/** Hosted API origin + base path, as used in the public code samples. */
export const API_BASE_URL = 'https://api.acruxcore.com/api/v1';

/**
 * Deep links into the docs site. Kept in one place so a page that moves is fixed
 * once — every one of these resolves to a real published page, and the docs build
 * runs with `onBrokenLinks: 'throw'` to keep them that way.
 */
export const DOCS = {
  quickstart: `${DOCS_URL}/docs/getting-started/quickstart`,
  coreConcepts: `${DOCS_URL}/docs/getting-started/core-concepts`,
  introduction: `${DOCS_URL}/docs/getting-started/introduction`,
  apiReference: `${DOCS_URL}/api-reference`,
  /** The guide the landing page's "Why teams switch" panel links for Langfuse users. */
  migrateFromLangfuse: `${DOCS_URL}/docs/guides/migrate-prompts-from-langfuse`,
  blog: `${BLOG_URL}/`,
  /**
   * Per-language tutorials, attributed by which SDK the guide actually imports.
   * The site's "TypeScript SDK" / "Python SDK" nav entries point at the `/sdk`
   * page, which describes the client surface and then links these.
   */
  tsSdk: `${DOCS_URL}/docs/guides/use-the-sdk-for-chat-and-feedback`,
  pySdk: `${DOCS_URL}/docs/tutorials/build-a-tool-calling-agent-in-python-sdk`,
  /**
   * The per-language API reference — every method, argument and return type.
   * Distinct from the task-shaped guides above: those answer "how do I do this
   * one thing?", these answer "what else can the client do?". The `/sdk` page
   * described the six headline methods without ever linking the full surface.
   */
  nodeSdkReference: `${DOCS_URL}/docs/sdk-reference/node`,
  pythonSdkReference: `${DOCS_URL}/docs/sdk-reference/python`,
  /** The tutorials index — the build-an-outcome pages, as a set. */
  tutorials: `${DOCS_URL}/docs/tutorials`,
  // No trailing slashes: the docs site is built with `trailingSlash: false`, so a
  // trailing slash costs an extra redirect hop on every click.
  /** Per-pillar reference + guide targets used by the feature pages. */
  promptsApi: `${DOCS_URL}/api-reference/prompts`,
  gatewayApi: `${DOCS_URL}/api-reference/gateway`,
  tracesApi: `${DOCS_URL}/api-reference/traces`,
  toolsApi: `${DOCS_URL}/api-reference/tools`,
  datasetsApi: `${DOCS_URL}/api-reference/datasets`,
  versionPrompt: `${DOCS_URL}/docs/guides/version-a-prompt`,
  useGateway: `${DOCS_URL}/docs/guides/route-calls-through-the-gateway`,
  traceCall: `${DOCS_URL}/docs/guides/trace-an-llm-call`,
  sessionsTraces: `${DOCS_URL}/docs/guides/using-sessions-and-traces`,
  createTool: `${DOCS_URL}/docs/guides/create-a-tool`,
  evaluatePrompt: `${DOCS_URL}/docs/guides/evaluate-a-prompt`,
  inviteTeammate: `${DOCS_URL}/docs/guides/invite-a-teammate`,
  /**
   * The second wave of per-pillar guides, added when the feature pages started
   * describing the capabilities they cover. Every one is a published guide —
   * a page here that links a slug the docs site does not build fails the docs
   * build, which is what keeps this list honest.
   */
  conditionalTemplates: `${DOCS_URL}/docs/guides/use-conditional-logic-in-prompt-templates`,
  diffExportImport: `${DOCS_URL}/docs/guides/diff-export-and-import-your-prompt-library`,
  promptsViaSdk: `${DOCS_URL}/docs/guides/manage-prompts-via-the-sdk`,
  modelFallbacks: `${DOCS_URL}/docs/guides/automatic-model-fallbacks`,
  virtualKeys: `${DOCS_URL}/docs/guides/scope-access-with-virtual-keys`,
  budgetsAndRateLimits: `${DOCS_URL}/docs/guides/set-spend-limits-with-gateway-budgets-and-rate-limits`,
  cachingBenchmark: `${BLOG_URL}/exact-match-gateway-caching`,
  otelHelper: `${DOCS_URL}/docs/guides/send-otel-traces-with-the-sdk-helper`,
  tagAndFilterTraces: `${DOCS_URL}/docs/guides/tag-and-filter-traces`,
  traceAnalytics: `${DOCS_URL}/docs/guides/view-trace-analytics`,
  payloadCapture: `${DOCS_URL}/docs/guides/configure-trace-payload-capture`,
  crewaiTracing: `${DOCS_URL}/docs/tutorials/trace-a-crewai-trip-planner`,
  connectToolToPrompt: `${DOCS_URL}/docs/guides/connect-a-tool-to-a-prompt`,
  toolVersions: `${DOCS_URL}/docs/guides/version-and-track-a-tool`,
  evaluationRules: `${DOCS_URL}/docs/guides/score-live-traffic-with-an-evaluation-rule`,
  improveFromFeedback: `${DOCS_URL}/docs/guides/improve-a-prompt-from-feedback`,
  evaluateWithHistory: `${DOCS_URL}/docs/guides/evaluate-a-prompt-with-conversation-history`,
  /**
   * The audit pillar. `auditApi` is the one reference page covering all three
   * trails — per prompt, per tool, and team-wide — so the feature page links it
   * for both the coverage table and the endpoint list.
   */
  auditApi: `${DOCS_URL}/api-reference/audit`,
  auditTrail: `${DOCS_URL}/docs/guides/read-the-team-audit-trail`,
  teamRoles: `${DOCS_URL}/docs/guides/manage-team-roles-and-permissions`,
  /** The MCP pillar: the setup guide and the hosted endpoint's reference page. */
  mcpGuide: `${DOCS_URL}/docs/guides/connect-an-mcp-client`,
  mcpApi: `${DOCS_URL}/api-reference/mcp`,
  /**
   * The agents pillar. The agents and knowledge-bases API pages sit under
   * `docs/api/_internal/`, which the public reference hides, so the feature page
   * links the guides and the tutorial, and no API reference page.
   */
  agentGuide: `${DOCS_URL}/docs/guides/run-an-agent-with-a-knowledge-base`,
  agentSearchSteps: `${DOCS_URL}/docs/guides/read-the-search-steps-of-an-agent`,
  agentRerank: `${DOCS_URL}/docs/guides/rerank-and-filter-search-results`,
  agentSpreadsheet: `${DOCS_URL}/docs/guides/let-an-agent-query-a-spreadsheet`,
  agentTutorial: `${DOCS_URL}/docs/tutorials/build-a-help-desk-agent`,
  agentWebsite: `${DOCS_URL}/docs/guides/add-a-website-to-a-knowledge-base`,
  agentEmbed: `${DOCS_URL}/docs/guides/embed-an-agent-on-your-website`,
  /** A tool your app ran itself, moved behind an HTTP endpoint so an agent can call it. */
  agentBackend: `${DOCS_URL}/docs/guides/let-an-agent-call-your-own-backend`,
  selfHost: `${DOCS_URL}/docs/getting-started/self-host-with-docker`,
  moveToOwnKey: `${DOCS_URL}/docs/guides/add-an-ai-assistant-to-your-website#move-everything-to-your-key`,
  /** The no-code path: a website address in, an assistant and its script tag out. */
  websiteAssistant: `${DOCS_URL}/docs/guides/add-an-ai-assistant-to-your-website`,
  agentLeads: `${DOCS_URL}/docs/guides/collect-leads-from-your-website-agent`,
  /** A teammate takes a website visitor's chat from the dashboard. */
  liveChat: `${DOCS_URL}/docs/guides/chat-live-with-website-visitors`,
} as const;

/**
 * Set `document.title` for a client-rendered marketing page and restore the
 * previous title on unmount.
 *
 * The build prerenders the correct `<title>` into each page's static HTML, but a
 * client-side SPA navigation between marketing pages does not touch the title on
 * its own — this keeps the browser tab accurate after those transitions.
 *
 * @param title - The full document title to apply while mounted.
 */
export function useDocumentTitle(title: string): void {
  useEffect(() => {
    const previous = document.title;
    document.title = title;
    return () => {
      document.title = previous;
    };
  }, [title]);
}

/**
 * Convert a raw CSS declaration string into a React style object, so the design's
 * exact inline styles are preserved verbatim.
 *
 * @param css - Semicolon-separated CSS declarations (e.g. `"margin:0;color:red"`).
 * @returns The equivalent {@link CSSProperties} object.
 */
export function cssToStyle(css: string): CSSProperties {
  const out: Record<string, string> = {};
  for (const decl of css.split(';')) {
    const i = decl.indexOf(':');
    if (i === -1) continue;
    const prop = decl.slice(0, i).trim();
    const value = decl.slice(i + 1).trim();
    if (!prop) continue;
    const key = prop
      .replace(/^-ms-/, 'ms-')
      .replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
    out[key] = value;
  }
  return out as CSSProperties;
}

/** Small svg wrapper matching the design's icon defaults. */
export function Ic({ size = 20, sw = 1.9, children }: { size?: number; sw?: number; children: ReactNode }): ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={sw} strokeLinecap="round" strokeLinejoin="round">
      {children}
    </svg>
  );
}

/** Uppercase accent section label. */
export function Eyebrow({ children }: { children: ReactNode }): ReactNode {
  return (
    <p
      style={cssToStyle(
        'font-size:12px;letter-spacing:.09em;text-transform:uppercase;color:var(--accent);font-weight:600;margin:0 0 14px;',
      )}
    >
      {children}
    </p>
  );
}

/**
 * Style string for the accent-filled primary action, shared by every marketing
 * CTA so hero, feature, and pricing buttons stay identical.
 *
 * @param height - Button height in px; 44 for in-page CTAs, 46 for the big
 *   closing block, 34 for the nav.
 * @returns A declaration string for {@link cssToStyle}.
 */
export function btnPrimary(height = 44): string {
  return `display:inline-flex;align-items:center;justify-content:center;height:${height}px;padding:0 ${
    height >= 44 ? 22 : 15
  }px;border-radius:8px;background:var(--accent);color:var(--accent-ink);font-size:${
    height >= 44 ? 15 : 13.5
  }px;font-weight:650;border:1px solid var(--accent);transition:filter .15s;white-space:nowrap;`;
}

/**
 * Style string for the bordered secondary action that sits next to
 * {@link btnPrimary}.
 *
 * @param height - Button height in px, matched to the primary beside it.
 * @returns A declaration string for {@link cssToStyle}.
 */
export function btnSecondary(height = 44): string {
  return `display:inline-flex;align-items:center;justify-content:center;gap:8px;height:${height}px;padding:0 20px;border-radius:8px;background:var(--surface);color:var(--ink);font-size:15px;font-weight:550;border:1px solid var(--line);transition:border-color .15s;white-space:nowrap;`;
}

/** The small "opens elsewhere" arrow used on outbound links. */
export function ExternalArrow(): ReactNode {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M7 17 17 7" />
      <path d="M8 7h9v9" />
    </svg>
  );
}

/** GitHub mark, used on the {@link GITHUB_URL} link in the nav and footer. */
export function GitHubIcon({ size = 15 }: { size?: number }): ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 .5C5.37.5 0 5.87 0 12.5c0 5.29 3.44 9.79 8.21 11.38.6.11.82-.26.82-.58 0-.29-.01-1.04-.02-2.04-3.34.73-4.04-1.61-4.04-1.61-.55-1.39-1.34-1.76-1.34-1.76-1.09-.75.08-.73.08-.73 1.2.08 1.84 1.24 1.84 1.24 1.07 1.83 2.81 1.3 3.5.99.11-.78.42-1.3.76-1.6-2.67-.3-5.47-1.34-5.47-5.93 0-1.31.47-2.38 1.24-3.22-.12-.3-.54-1.52.12-3.18 0 0 1.01-.32 3.3 1.23a11.5 11.5 0 0 1 6 0c2.29-1.55 3.3-1.23 3.3-1.23.66 1.66.24 2.88.12 3.18.77.84 1.24 1.91 1.24 3.22 0 4.6-2.8 5.63-5.48 5.93.43.37.81 1.1.81 2.22 0 1.6-.02 2.89-.02 3.28 0 .32.22.7.83.58C20.56 22.28 24 17.79 24 12.5 24 5.87 18.63.5 12 .5Z" />
    </svg>
  );
}

const CARD_SHELL =
  'border:1px solid var(--line);background:var(--surface);border-radius:12px;overflow:hidden;box-shadow:0 24px 60px -30px rgba(0,0,0,.55);';
const CARD_BAR =
  'display:flex;align-items:center;gap:8px;padding:11px 14px;border-bottom:1px solid var(--line);background:var(--elevated);';
const CARD_DOT = 'height:10px;width:10px;border-radius:50%;background:var(--line);';
const CARD_FILENAME = 'margin-left:8px;font-family:var(--mono);font-size:12px;color:var(--faint);';
const CARD_PRE =
  'margin:0;padding:18px 18px 20px;font-family:var(--mono);font-size:13px;line-height:1.7;overflow-x:auto;color:var(--ink);';

/** The three macOS-style window dots shared by every code panel. */
function CardDots(): ReactNode {
  return (
    <>
      <span style={cssToStyle(CARD_DOT)} />
      <span style={cssToStyle(CARD_DOT)} />
      <span style={cssToStyle(CARD_DOT)} />
    </>
  );
}

/**
 * A code panel with a macOS-style title bar and syntax-colored body.
 *
 * The body is pre-highlighted HTML (spans carrying the design's token colors)
 * rather than a runtime highlighter, so the panel costs nothing at render time
 * and prerenders to static markup.
 *
 * @param filename - Shown in the title bar, e.g. `agent.ts`.
 * @param lang - Uppercase language badge on the right of the title bar.
 * @param html - Pre-highlighted inner HTML for the `<pre>`.
 * @returns The rendered code panel.
 */
export function CodeCard({ filename, lang, html }: { filename: string; lang: string; html: string }): ReactNode {
  return (
    <div style={cssToStyle(CARD_SHELL)}>
      <div style={cssToStyle(CARD_BAR)}>
        <CardDots />
        <span style={cssToStyle(CARD_FILENAME)}>{filename}</span>
        <span
          style={cssToStyle(
            'margin-left:auto;font-family:var(--mono);font-size:10.5px;letter-spacing:.06em;text-transform:uppercase;color:var(--accent);',
          )}
        >
          {lang}
        </span>
      </div>
      <pre style={cssToStyle(CARD_PRE)} dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  );
}

/** One language a {@link RotatingCodeCard} can show. */
export interface CodeVariant {
  /** Stable id used for the tab's `id`/`aria-controls` wiring, e.g. `ts`. */
  id: string;
  /** Title-bar filename, e.g. `agent.ts`. */
  filename: string;
  /** Short tab label, e.g. `TS`. */
  label: string;
  /** Accessible name for the tab, e.g. `TypeScript`. */
  lang: string;
  /** Pre-highlighted inner HTML for the `<pre>`. */
  html: string;
}

/**
 * A {@link CodeCard} that cycles through the same example in several languages,
 * cross-fading between them, with a tab per language so a visitor can pin one.
 *
 * Exists so the hero can say "Node *and* Python" without a second card or a
 * sentence claiming it. The rotation is decoration, so it is disabled entirely
 * under `prefers-reduced-motion`, paused while the pointer or keyboard focus is
 * inside the card (nobody should have code move while reading it), and stopped
 * for good once a visitor picks a language — an explicit choice outranks the
 * carousel.
 *
 * Server-safe: the first variant renders with no timer and no `window` access, so
 * the prerendered HTML matches what the client hydrates. Give every variant the
 * same number of lines — the panel is sized by its content, so uneven variants
 * would shift the page on each swap.
 *
 * @param variants - The languages to cycle, in order; the first one renders first.
 * @param intervalMs - Milliseconds each variant is shown. Defaults to 5500.
 * @returns The rendered rotating code panel.
 */
export function RotatingCodeCard({
  variants,
  intervalMs = 5500,
}: {
  variants: CodeVariant[];
  intervalMs?: number;
}): ReactNode {
  const [index, setIndex] = useState(0);
  /** True once a visitor picked a language — ends the rotation permanently. */
  const [pinned, setPinned] = useState(false);
  /** True while the pointer or focus is inside the card. */
  const [held, setHeld] = useState(false);
  /** Suppresses the fade on the very first paint, including hydration. */
  const [swapped, setSwapped] = useState(false);

  useEffect(() => {
    if (pinned || held || variants.length < 2) return undefined;
    // Reduced motion means no ambient movement at all, not a faster fade: the
    // tabs still let someone switch deliberately.
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return undefined;

    const timer = window.setInterval(() => {
      setSwapped(true);
      setIndex((i) => (i + 1) % variants.length);
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [pinned, held, intervalMs, variants.length]);

  const active = variants[index] ?? variants[0];

  // min-height/inline-flex rather than vertical padding: the pill is small by
  // design, but its hit area still has to clear the 24px touch-target floor the
  // rest of the site keeps to.
  const tabBase =
    'flex:none;display:inline-flex;align-items:center;min-height:24px;padding:0 9px;border-radius:5px;border:1px solid transparent;background:transparent;font-family:var(--mono);font-size:10.5px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;cursor:pointer;transition:color .15s,border-color .15s,background .15s;';

  return (
    <div
      style={cssToStyle(CARD_SHELL)}
      onMouseEnter={() => setHeld(true)}
      onMouseLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      <div style={cssToStyle(CARD_BAR)}>
        <CardDots />
        {/* The filename is part of the swap — agent.ts becoming agent.py is the
            whole message, so it fades with the body rather than staying put. */}
        <span key={active.filename} className={swapped ? 'acx-code-swap' : undefined} style={cssToStyle(CARD_FILENAME)}>
          {active.filename}
        </span>
        <div
          role="tablist"
          aria-label="Code language"
          style={cssToStyle('margin-left:auto;display:flex;align-items:center;gap:4px;')}
        >
          {variants.map((v, i) => (
            <button
              key={v.id}
              role="tab"
              id={`acx-hero-tab-${v.id}`}
              type="button"
              className="acx-code-tab"
              aria-selected={i === index}
              aria-controls="acx-hero-code"
              aria-label={v.lang}
              onClick={() => {
                setSwapped(true);
                setPinned(true);
                setIndex(i);
              }}
              style={cssToStyle(
                tabBase +
                  (i === index
                    ? 'color:var(--accent);border:1px solid var(--line);background:var(--surface);'
                    : 'color:var(--faint);'),
              )}
            >
              {v.label}
            </button>
          ))}
        </div>
      </div>
      <pre
        key={active.id}
        id="acx-hero-code"
        role="tabpanel"
        aria-labelledby={`acx-hero-tab-${active.id}`}
        className={swapped ? 'acx-code-swap' : undefined}
        style={cssToStyle(CARD_PRE)}
        dangerouslySetInnerHTML={{ __html: active.html }}
      />
    </div>
  );
}

/**
 * The closing "start free" block that ends the landing page and every feature and
 * pricing page.
 *
 * @param title - The block's `<h2>`.
 * @param body - Supporting line under the title.
 * @param primary - The main button. Defaults to "Start free", which opens sign-up.
 * @param secondary - The outlined link beside it, opened in a new tab. Defaults to
 *   the docs quickstart.
 * @returns The rendered CTA section.
 */
export function CtaSection({
  title,
  body,
  primary = { label: 'Start free', to: '/signup' },
  secondary = { label: 'Read the quickstart', href: DOCS.quickstart },
}: {
  title: string;
  body: string;
  primary?: { label: string; to: string };
  secondary?: { label: string; href: string };
}): ReactNode {
  return (
    <section id="cta" style={cssToStyle('padding:clamp(30px,5vw,56px) 0 clamp(48px,7vw,88px);')}>
      <div
        style={cssToStyle(
          'position:relative;overflow:hidden;border:1px solid var(--line);border-radius:16px;background:var(--surface);padding:clamp(38px,6vw,68px) clamp(24px,5vw,56px);text-align:center;',
        )}
      >
        <div
          style={cssToStyle(
            'position:absolute;inset:0;background:radial-gradient(ellipse at 50% -10%, color-mix(in oklch, var(--accent) 16%, transparent), transparent 60%);pointer-events:none;',
          )}
        />
        <div style={cssToStyle('position:relative;')}>
          <h2
            style={cssToStyle(
              'font-size:clamp(26px,3.6vw,42px);line-height:1.08;letter-spacing:-.025em;font-weight:700;margin:0 0 16px;text-wrap:balance;',
            )}
          >
            {title}
          </h2>
          <p
            style={cssToStyle(
              'font-size:16.5px;color:var(--muted);margin:0 auto 30px;max-width:52ch;line-height:1.6;text-wrap:pretty;',
            )}
          >
            {body}
          </p>
          <div style={cssToStyle('display:flex;flex-wrap:wrap;gap:12px;justify-content:center;')}>
            <Link to={primary.to} className="acx-hover-bright" style={cssToStyle(btnPrimary(46))}>
              {primary.label}
            </Link>
            <a
              href={secondary.href}
              target="_blank"
              rel="noreferrer"
              className="acx-hover-border"
              style={cssToStyle(btnSecondary(46) + 'background:transparent;')}
            >
              {secondary.label}
              <ExternalArrow />
            </a>
          </div>
        </div>
      </div>
    </section>
  );
}

/** Sun glyph for the theme button, shown while the dark theme is on. */
export const SunIcon = (): ReactNode => (
  <Ic size={17}>
    <circle cx={12} cy={12} r={4} />
    <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
  </Ic>
);
/** Moon glyph for the theme button, shown while the light theme is on. */
export const MoonIcon = (): ReactNode => (
  <Ic size={17}>
    <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z" />
  </Ic>
);

/** A single footer link — internal (`to`, rendered as a router `<Link>`) or external/anchor (`href`). */
interface FooterLink {
  label: string;
  to?: string;
  href?: string;
  external?: boolean;
  icon?: ReactNode;
}

const FOOTER_COLS: { title: string; links: FooterLink[] }[] = [
  {
    title: 'LLMOps platform',
    links: [
      { label: 'Overview', to: '/platform' },
      { label: 'Prompts', to: '/features/prompts' },
      { label: 'Gateway', to: '/features/gateway' },
      { label: 'Tracing', to: '/features/tracing' },
      { label: 'Tools', to: '/features/tools' },
      { label: 'Evaluation', to: '/features/evaluation' },
      { label: 'Audit', to: '/features/audit' },
      { label: 'MCP server', to: '/features/mcp' },
      { label: 'Compare', to: '/compare' },
      { label: 'Best LLMOps platforms', to: '/best-open-source-llmops-platforms' },
    ],
  },
  {
    title: 'Embeddable agents',
    links: [
      { label: 'Website assistant', to: '/website-assistant' },
      { label: 'RAG agents', to: '/features/agents' },
      { label: 'Pricing', to: '/pricing' },
      { label: 'FAQ', to: '/faq' },
    ],
  },
  {
    title: 'Developers',
    links: [
      { label: 'Quickstart', href: DOCS.quickstart, external: true },
      { label: 'Core concepts', href: DOCS.coreConcepts, external: true },
      // These land on the /sdk page's language sections, which describe the client
      // surface first and then link that language's tutorials — rather than
      // dropping a visitor straight into one tutorial.
      { label: 'TypeScript SDK', to: '/sdk#typescript' },
      { label: 'Python SDK', to: '/sdk#python' },
      { label: 'API reference', href: DOCS.apiReference, external: true },
      { label: 'Blog', href: DOCS.blog, external: true },
    ],
  },
  {
    title: 'Company',
    links: [
      { label: 'About', to: '/about' },
      { label: 'Contact', to: '/contact' },
      { label: 'Security', to: '/security' },
      { label: 'Privacy', to: '/privacy' },
      { label: 'Terms', to: '/terms' },
    ],
  },
  {
    title: 'Follow Us',
    links: [
      { label: 'GitHub', href: GITHUB_URL, external: true, icon: <GitHubIcon size={14} /> },
      {
        label: 'LinkedIn',
        href: 'https://www.linkedin.com/company/acruxcore/',
        external: true,
        icon: (
          <Ic size={14} sw={2}>
            <path d="M16 8a6 6 0 0 1 6 6v7h-4v-7a2 2 0 0 0-4 0v7h-4v-7a6 6 0 0 1 6-6z" />
            <rect x={2} y={9} width={4} height={12} />
            <circle cx={4} cy={4} r={2} />
          </Ic>
        ),
      },
      {
        label: 'X (Twitter)',
        href: 'https://x.com/AcruxCore',
        external: true,
        icon: (
          <Ic size={14} sw={2}>
            <path d="M4 4l6.5 8L4 20h2l5.5-6.5L16 20h4l-6.5-8L20 4h-2l-5.5 6.5L8 4H4z" />
          </Ic>
        ),
      },
      {
        label: 'YouTube',
        href: 'https://www.youtube.com/@AcruxCoreAI',
        external: true,
        icon: (
          <Ic size={14} sw={2}>
            <path d="M22.54 6.42a2.78 2.78 0 0 0-1.94-2C18.88 4 12 4 12 4s-6.88 0-8.6.46a2.78 2.78 0 0 0-1.94 2A29 29 0 0 0 1 11.75a29 29 0 0 0 .46 5.33A2.78 2.78 0 0 0 3.4 19.1c1.72.46 8.6.46 8.6.46s6.88 0 8.6-.46a2.78 2.78 0 0 0 1.94-2 29 29 0 0 0 .46-5.25 29 29 0 0 0-.46-5.43z" />
            <polygon points="9.75,15.02 15.5,11.75 9.75,8.48" />
          </Ic>
        ),
      },
    ],
  },
];

/**
 * Render one footer link, choosing a router `<Link>` for internal routes and an
 * `<a>` for external/anchor targets.
 *
 * @param link - The link descriptor.
 * @returns The rendered anchor element.
 */
function FooterAnchor({ link }: { link: FooterLink }): ReactNode {
  const style = cssToStyle('font-size:13.5px;color:var(--muted);display:inline-flex;align-items:center;gap:6px;');
  const content = (
    <>
      {link.icon}
      {link.label}
    </>
  );
  if (link.to) {
    return (
      <Link to={link.to} className="acx-foot-link" style={style}>
        {content}
      </Link>
    );
  }
  return (
    <a
      href={link.href}
      {...(link.external ? { target: '_blank', rel: 'noreferrer' } : {})}
      className="acx-foot-link"
      style={style}
    >
      {content}
    </a>
  );
}

/** One entry in a nav menu: where it goes, and a few words on what is there. */
interface NavMenuItem {
  label: string;
  to: string;
  blurb: string;
}

/** A top-level nav item that opens a panel of links instead of going somewhere. */
interface NavMenu {
  id: 'platform' | 'agents';
  label: string;
  /** The overview link, shown first and larger than the rest. */
  lead?: NavMenuItem;
  items: NavMenuItem[];
}

/**
 * The two products, as the nav presents them.
 *
 * The LLMOps platform is the main product and comes first; the embeddable agent
 * is the second (cross-cutting FAQ Q169). The part slugs are written out here
 * rather than read from `FEATURE_LIST`, because `features.tsx` imports this
 * file. `nav-menus.test.ts` fails if a part is missing from the menu.
 */
export const NAV_MENUS: NavMenu[] = [
  {
    id: 'platform',
    label: 'LLMOps platform',
    lead: { label: 'Platform overview', to: '/platform', blurb: 'The seven parts and how they connect.' },
    items: [
      { label: 'Prompts', to: '/features/prompts', blurb: 'Versions, aliases and diffs' },
      { label: 'Gateway', to: '/features/gateway', blurb: 'One endpoint for every provider' },
      { label: 'Tracing', to: '/features/tracing', blurb: 'Tokens, latency and cost per call' },
      { label: 'Tools', to: '/features/tools', blurb: 'A versioned tool catalog' },
      { label: 'Evaluation', to: '/features/evaluation', blurb: 'Score versions, judge live traffic' },
      { label: 'Audit', to: '/features/audit', blurb: 'Every change, with a name on it' },
      { label: 'MCP server', to: '/features/mcp', blurb: 'Prompts from Claude Code and Cursor' },
      { label: 'SDKs', to: '/sdk', blurb: 'TypeScript and Python clients' },
    ],
  },
  {
    id: 'agents',
    label: 'Embeddable agents',
    items: [
      { label: 'Website assistant', to: '/website-assistant', blurb: 'Built from your website’s address, with no code' },
      { label: 'RAG agents', to: '/features/agents', blurb: 'Built from your own files, with tools and SQL' },
    ],
  },
];

/**
 * Sticky top navigation shared by every public marketing page.
 *
 * The two products open a panel of links: "LLMOps platform" lists the overview
 * and the seven parts, and "Embeddable agents" lists the two ways to build one.
 * Each is a button with `aria-expanded`, so it works from the keyboard, and it
 * closes on Escape, on a click outside it, and on a route change. Below 900px
 * the same links move into the burger panel, grouped under the two names.
 *
 * @returns The rendered `<header>`.
 */
export function MarketingHeader(): ReactNode {
  const [theme, setThemeState] = useState<Theme>(() => getTheme());
  const [menuOpen, setMenuOpen] = useState(false);
  const [openMenu, setOpenMenu] = useState<NavMenu['id'] | null>(null);
  const flipTheme = (): void => setThemeState(toggleTheme());
  const { pathname } = useLocation();
  // null outside an AuthProvider (the static prerender build) — treated as signed out.
  const isAuthenticated = Boolean(useOptionalAuth()?.isAuthenticated);

  // A route change means the visitor followed a link out of a panel — leaving it
  // open would cover the page they just asked for.
  useEffect(() => {
    setMenuOpen(false);
    setOpenMenu(null);
  }, [pathname]);

  // An open desktop menu closes on Escape and on a press anywhere outside it.
  useEffect(() => {
    if (openMenu === null) return undefined;
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape') setOpenMenu(null);
    };
    const onPress = (event: MouseEvent): void => {
      if (!(event.target instanceof Element) || !event.target.closest('.acx-menu')) setOpenMenu(null);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onPress);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onPress);
    };
  }, [openMenu]);

  const navItems: FooterLink[] = [
    { label: 'Compare', to: '/compare' },
    { label: 'Pricing', to: '/pricing' },
    { label: 'Docs', href: DOCS_URL, external: true },
    // Same domain as the marketing site (Q129), so it opens in the same tab. It is a
    // plain <a>, not a router <Link>: /blog is a separate static build, not an SPA route.
    { label: 'Blog', href: DOCS.blog },
  ];
  // Desktop shows GitHub as its own icon button (`.acx-nav-github`, hidden below
  // 900px) rather than a plain-text item here, so it isn't repeated twice in the
  // same row — the mobile panel adds it back below since that button disappears
  // at the same breakpoint the panel takes over at.
  const githubNavItem: FooterLink = { label: 'GitHub', href: GITHUB_URL, external: true, icon: <GitHubIcon size={14} /> };
  const navLinkStyle = cssToStyle('display:inline-flex;align-items:center;gap:6px;font-size:13.5px;color:var(--muted);font-weight:500;');

  const navLink = (item: FooterLink, onClick?: () => void): ReactNode =>
    item.to ? (
      <Link key={item.label} to={item.to} onClick={onClick} className="acx-hover-muted" style={navLinkStyle}>
        {item.icon}
        {item.label}
      </Link>
    ) : (
      <a
        key={item.label}
        href={item.href}
        onClick={onClick}
        {...(item.external ? { target: '_blank', rel: 'noreferrer' } : {})}
        className="acx-hover-muted"
        style={navLinkStyle}
      >
        {item.icon}
        {item.label}
      </a>
    );

  /** One link inside a desktop menu panel: the name, then a line on what is there. */
  const menuLink = (item: NavMenuItem): ReactNode => (
    <Link key={item.to} to={item.to} className="acx-menu-item" onClick={() => setOpenMenu(null)}>
      <span style={cssToStyle('display:block;font-size:14.5px;font-weight:650;color:var(--ink);')}>{item.label}</span>
      <span style={cssToStyle('display:block;margin-top:2px;font-size:13px;line-height:1.45;color:var(--muted);')}>
        {item.blurb}
      </span>
    </Link>
  );

  const desktopMenu = (menu: NavMenu): ReactNode => {
    const open = openMenu === menu.id;
    return (
      <div key={menu.id} className="acx-menu">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={`acx-menu-${menu.id}`}
          onClick={() => setOpenMenu(open ? null : menu.id)}
          className="acx-menu-button"
          style={cssToStyle(
            'display:inline-flex;align-items:center;gap:5px;height:34px;padding:0;border:0;background:none;cursor:pointer;font-family:inherit;font-size:13.5px;font-weight:650;color:var(--ink);',
          )}
        >
          {menu.label}
          <span aria-hidden="true" style={cssToStyle(`display:inline-flex;transition:transform .15s;${open ? 'transform:rotate(180deg);' : ''}`)}>
            <Ic size={13} sw={2.4}>
              <path d="m6 9 6 6 6-6" />
            </Ic>
          </span>
        </button>
        {open ? (
          <div
            id={`acx-menu-${menu.id}`}
            className="acx-menu-panel"
            style={cssToStyle(`width:${menu.lead ? 'min(600px,calc(100vw - 48px))' : 'min(340px,calc(100vw - 48px))'};`)}
          >
            {menu.lead ? (
              <Link
                to={menu.lead.to}
                className="acx-menu-item"
                onClick={() => setOpenMenu(null)}
                style={cssToStyle('margin-bottom:8px;background:var(--elevated);border:1px solid var(--line-soft);')}
              >
                <span style={cssToStyle('display:block;font-size:15px;font-weight:700;color:var(--ink);')}>{menu.lead.label}</span>
                <span style={cssToStyle('display:block;margin-top:2px;font-size:13px;line-height:1.45;color:var(--muted);')}>
                  {menu.lead.blurb}
                </span>
              </Link>
            ) : null}
            <div style={cssToStyle(`display:grid;gap:2px 8px;grid-template-columns:repeat(${menu.lead ? 2 : 1},minmax(0,1fr));`)}>
              {menu.items.map(menuLink)}
            </div>
          </div>
        ) : null}
      </div>
    );
  };

  /** One product's links inside the burger panel, under the product's name. */
  const panelGroup = (menu: NavMenu): ReactNode => (
    <div key={menu.id} role="group" aria-label={menu.label} style={cssToStyle('display:flex;flex-direction:column;gap:10px;')}>
      <span style={cssToStyle('font-size:13.5px;font-weight:700;color:var(--ink);')}>{menu.label}</span>
      <div style={cssToStyle('display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px 16px;padding-left:2px;')}>
        {[...(menu.lead ? [menu.lead] : []), ...menu.items].map((item) => (
          <Link
            key={item.to}
            to={item.to}
            onClick={() => setMenuOpen(false)}
            className="acx-hover-muted"
            style={cssToStyle('display:flex;align-items:center;min-height:36px;font-size:13.5px;color:var(--muted);font-weight:500;')}
          >
            {item.label}
          </Link>
        ))}
      </div>
    </div>
  );

  return (
    <header
      style={cssToStyle(
        'position:sticky;top:0;z-index:50;backdrop-filter:blur(12px);background:color-mix(in oklch, var(--bg) 78%, transparent);border-bottom:1px solid var(--line);',
      )}
    >
      <nav
        aria-label="Main"
        className="acx-nav"
        style={cssToStyle('max-width:1160px;margin:0 auto;padding:14px 24px;display:flex;align-items:center;gap:24px;')}
      >
        <Link
          to="/"
          state={{ fromLogo: true }}
          className="acx-brand-link"
          style={cssToStyle('display:flex;align-items:center;flex:none;')}
        >
          <BrandLockup height={23} className="acx-nav-wordmark" />
        </Link>

        <div
          className="acx-nav-links"
          style={cssToStyle('display:flex;align-items:center;gap:22px;flex:1;justify-content:center;')}
        >
          {NAV_MENUS.map(desktopMenu)}
          <span aria-hidden="true" style={cssToStyle('width:1px;height:18px;background:var(--line);')} />
          {navItems.map((item) => navLink(item))}
        </div>

        <div style={cssToStyle('display:flex;align-items:center;gap:10px;flex:none;margin-left:auto;')}>
          <a
            href={GITHUB_URL}
            target="_blank"
            rel="noreferrer"
            aria-label="AcruxCore on GitHub — open source, Apache License 2.0"
            title="View source on GitHub"
            className="acx-nav-github acx-hover-faint"
            style={cssToStyle(
              'height:34px;width:34px;display:inline-flex;align-items:center;justify-content:center;border:1px solid var(--line);background:var(--surface);color:var(--muted);border-radius:8px;transition:border-color .15s,color .15s;',
            )}
          >
            <GitHubIcon size={17} />
          </a>
          <button
            onClick={flipTheme}
            aria-label="Toggle color theme"
            title="Toggle theme"
            className="acx-nav-theme acx-hover-faint"
            style={cssToStyle(
              'height:34px;width:34px;display:inline-flex;align-items:center;justify-content:center;border:1px solid var(--line);background:var(--surface);color:var(--muted);border-radius:8px;cursor:pointer;transition:border-color .15s,color .15s;',
            )}
          >
            {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
          </button>
          {isAuthenticated ? (
            <Link
              to={DEFAULT_NEXT}
              className="acx-nav-cta acx-hover-bright"
              style={cssToStyle(
                'display:inline-flex;align-items:center;height:34px;padding:0 15px;border-radius:8px;background:var(--accent);color:var(--accent-ink);font-size:13.5px;font-weight:650;border:1px solid var(--accent);transition:filter .15s;white-space:nowrap;',
              )}
            >
              Go to app
            </Link>
          ) : (
            <>
              <Link
                to="/login"
                className="acx-nav-signin acx-hover-muted"
                style={cssToStyle('font-size:13.5px;color:var(--muted);font-weight:500;padding:0 6px;')}
              >
                Sign in
              </Link>
              <Link
                to="/signup"
                className="acx-nav-cta acx-hover-bright"
                style={cssToStyle(
                  'display:inline-flex;align-items:center;height:34px;padding:0 15px;border-radius:8px;background:var(--accent);color:var(--accent-ink);font-size:13.5px;font-weight:650;border:1px solid var(--accent);transition:filter .15s;white-space:nowrap;',
                )}
              >
                Start free
              </Link>
            </>
          )}
          <button
            className="acx-nav-burger acx-hover-faint"
            onClick={() => setMenuOpen((open) => !open)}
            aria-label={menuOpen ? 'Close menu' : 'Open menu'}
            aria-expanded={menuOpen}
            aria-controls="acx-mobile-nav"
            style={cssToStyle(
              'height:34px;width:34px;align-items:center;justify-content:center;border:1px solid var(--line);background:var(--surface);color:var(--muted);border-radius:8px;cursor:pointer;transition:border-color .15s,color .15s;',
            )}
          >
            {menuOpen ? (
              <Ic size={17}>
                <path d="M18 6 6 18M6 6l12 12" />
              </Ic>
            ) : (
              <Ic size={17}>
                <path d="M3 6h18M3 12h18M3 18h18" />
              </Ic>
            )}
          </button>
        </div>
      </nav>

      {menuOpen ? (
        <div
          id="acx-mobile-nav"
          className="acx-nav-panel"
          style={cssToStyle(
            'border-top:1px solid var(--line-soft);background:var(--surface);padding:14px 24px 20px;flex-direction:column;gap:16px;',
          )}
        >
          {NAV_MENUS.map(panelGroup)}
          {navItems.map((item) => navLink(item, () => setMenuOpen(false)))}
          {navLink(githubNavItem, () => setMenuOpen(false))}
          {isAuthenticated ? null : (
            <Link
              to="/login"
              onClick={() => setMenuOpen(false)}
              className="acx-hover-muted"
              style={cssToStyle('font-size:13.5px;color:var(--muted);font-weight:500;')}
            >
              Sign in
            </Link>
          )}
        </div>
      ) : null}
    </header>
  );
}

/**
 * Shared footer for every public marketing page: brand blurb, the link
 * columns (the two products, Developers, Company, Follow Us), and the legal bottom bar.
 *
 * @returns The rendered `<footer>`.
 */
export function MarketingFooter(): ReactNode {
  return (
    <footer style={cssToStyle('border-top:1px solid var(--line);background:var(--surface);')}>
      <div
        style={cssToStyle(
          'max-width:1160px;margin:0 auto;padding:clamp(40px,5vw,60px) 24px 30px;display:grid;grid-template-columns:repeat(auto-fit,minmax(min(150px,100%),1fr));gap:36px;',
        )}
      >
        <div style={cssToStyle('min-width:200px;')}>
          <Link
            to="/"
            state={{ fromLogo: true }}
            className="acx-brand-link"
            style={cssToStyle('display:flex;align-items:center;margin-bottom:14px;')}
          >
            <BrandLockup height={22} />
          </Link>
          <p style={cssToStyle('font-size:13.5px;color:var(--faint);margin:0;max-width:30ch;line-height:1.6;')}>
            Version prompts, route LLM calls, run agents, trace and evaluate — one platform.
          </p>
        </div>
        {FOOTER_COLS.map((col) => (
          <div key={col.title}>
            <p
              style={cssToStyle(
                'font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--faint);font-weight:600;margin:0 0 16px;',
              )}
            >
              {col.title}
            </p>
            <ul style={cssToStyle('list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:11px;')}>
              {col.links.map((link) => (
                <li key={link.label}>
                  <FooterAnchor link={link} />
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <FooterLegalBar />
    </footer>
  );
}

/**
 * The footer's last row: copyright, the support address and the legal links. Both
 * footers end with it, so a page with its own footer still links Privacy, Terms and
 * the cookie settings.
 *
 * @returns The rendered row.
 */
export function FooterLegalBar(): ReactNode {
  return (
    <div
      style={cssToStyle(
        'max-width:1160px;margin:0 auto;padding:22px 24px 30px;border-top:1px solid var(--line-soft);display:flex;flex-wrap:wrap;gap:14px;justify-content:space-between;align-items:center;',
      )}
    >
      <p style={cssToStyle('font-size:12.5px;color:var(--faint);margin:0;')}>
        © {new Date().getFullYear()} AcruxCore. All rights reserved.
      </p>
      <div style={cssToStyle('display:flex;gap:20px;flex-wrap:wrap;')}>
        <a
          href={`mailto:${SUPPORT_EMAIL}`}
          className="acx-hover-muted"
          style={cssToStyle('font-size:12.5px;color:var(--faint);')}
        >
          {SUPPORT_EMAIL}
        </a>
        <Link to="/privacy" className="acx-foot-legal acx-hover-muted" style={cssToStyle('font-size:12.5px;color:var(--faint);')}>
          Privacy
        </Link>
        <Link to="/terms" className="acx-foot-legal acx-hover-muted" style={cssToStyle('font-size:12.5px;color:var(--faint);')}>
          Terms
        </Link>
        <Link to="/contact" className="acx-foot-legal acx-hover-muted" style={cssToStyle('font-size:12.5px;color:var(--faint);')}>
          Contact
        </Link>
        <button
          type="button"
          onClick={() => window.dispatchEvent(new Event(REOPEN_COOKIE_BANNER_EVENT))}
          className="acx-foot-legal acx-hover-muted"
          style={cssToStyle('font-size:12.5px;color:var(--faint);background:none;border:0;padding:0;cursor:pointer;')}
        >
          Cookie preferences
        </button>
      </div>
    </div>
  );
}

/**
 * Scoped styles for every marketing page: the `.acx-landing` design tokens
 * (color, type) that follow the app-wide `data-theme` on the root, plus the
 * `.acx-prose` rules used by content pages (About, legal, etc.).
 *
 * Kept as a single string so both the landing page and content pages inject the
 * identical scoped CSS — the resets and tokens cannot leak into the app shell.
 */
export const MARKETING_CSS = `
.acx-landing{
  --bg:#0b0e14; --surface:#12161b; --elevated:#171c23;
  --line:#232a34; --line-soft:#1b212a;
  /* --faint was #5c6472, which measured 3.0:1 on --surface — under the 4.5:1 AA
     floor for small text, and it carries the footer's legal links. Lightened until
     the worst of bg/surface/elevated clears 4.5:1 (now 5.12 / 4.81 / 4.53). */
  --ink:#e6eaf0; --muted:#8b94a3; --faint:#7d848e;
  --accent:#b6f400; --accent-dim:#7f9c1e; --accent-ink:#0b0e14;
  --ok:#3fb950; --warn:#e3b341; --varhi:#d2a8ff;
  --str:#9ecb3a;
  --sans:-apple-system,BlinkMacSystemFont,'Segoe UI',system-ui,Roboto,Helvetica,Arial,sans-serif;
  --mono:ui-monospace,'SF Mono',SFMono-Regular,'JetBrains Mono',Menlo,Consolas,monospace;
  font-family:var(--sans); -webkit-font-smoothing:antialiased; line-height:1.5;
}
:root[data-theme='light'] .acx-landing{
  --bg:#f6f7f9; --surface:#ffffff; --elevated:#f0f2f5;
  --line:#dfe3e9; --line-soft:#e9ecf1;
  /* Same AA fix as the dark theme, darkened instead (now 4.72 / 5.06 / 4.51).
     The light --accent is the readable stand-in for the neon brand green, so it is
     nudged too — it was 4.46 on --elevated, where the code-panel language badge
     and the SDK method chips sit. */
  --ink:#10141a; --muted:#5a6472; --faint:#686f7b;
  --accent:#4c7b00; --accent-dim:#6f9c1e; --accent-ink:#ffffff;
  --ok:#1a7f37; --warn:#9a6700; --varhi:#6f42c1; --str:#3e7a12;
}
.acx-landing *{box-sizing:border-box;}
.acx-landing a{color:var(--ink);text-decoration:none;}
.acx-landing a:hover{color:var(--accent);}
.acx-landing ::selection{background:var(--accent);color:var(--accent-ink);}
.acx-landing :focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:4px;}
.acx-landing .acx-hover-bright:hover{filter:brightness(1.1);}
.acx-landing .acx-hover-border:hover{border-color:var(--faint) !important;}
.acx-landing .acx-hover-lift:hover{border-color:var(--faint) !important;transform:translateY(-2px);}
.acx-landing .acx-hover-faint:hover{border-color:var(--faint) !important;color:var(--ink) !important;}
.acx-landing .acx-foot-link:hover{color:var(--accent) !important;}
/* Footer link rows sat at ~18px tall — under the 24px minimum touch target. The
   padding brings each row to 24px without changing the visual rhythm. */
.acx-landing .acx-foot-link,
.acx-landing .acx-foot-legal{display:inline-block;padding:3px 0;}
/* Same for the two wordmark links, which matched neither the 34px nav controls
   nor the 24px floor. */
.acx-landing .acx-brand-link{padding:6px 0;}
.acx-landing .acx-hover-muted:hover{color:var(--muted) !important;}
@keyframes acx-pulse{0%,100%{opacity:.55;}50%{opacity:1;}}
/* The hero code panel swapping languages. React remounts the <pre> on a new key,
   which is what replays this. */
@keyframes acx-code-in{from{opacity:0;transform:translateY(5px);}to{opacity:1;transform:none;}}
.acx-landing .acx-code-swap{animation:acx-code-in .34s ease-out;}
/* The inactive language pill is deliberately quiet, so it needs a hover state to
   read as clickable rather than as a disabled label. */
.acx-landing .acx-code-tab:hover{color:var(--ink) !important;}
@media (prefers-reduced-motion: reduce){.acx-landing *{animation-duration:.001ms !important;transition-duration:.001ms !important;}}

/* Keep the sticky header from covering whatever a #hash link just scrolled to. */
.acx-landing [id]{scroll-margin-top:82px;}
.acx-landing .acx-wa-cta-short{display:none;}
.acx-landing .acx-lead-pair{display:grid;grid-template-columns:minmax(0,1fr);gap:18px;margin-bottom:22px;align-items:start;}
.acx-landing .acx-lead-pair > :first-child{max-width:320px;width:100%;justify-self:center;}
@media (min-width:860px){.acx-landing .acx-lead-pair{grid-template-columns:minmax(0,300px) minmax(0,1fr);gap:22px;}}
@media (max-width:520px){.acx-landing .acx-wa-cta-long{display:none;}.acx-landing .acx-wa-cta-short{display:inline;}}
@media (max-width:400px){.acx-landing .acx-wa-product,.acx-landing .acx-wa-product-sep{display:none;}}

/* ── responsive nav: inline links on desktop, a burger panel below 900px ── */
.acx-landing .acx-nav-burger{display:none;}
.acx-landing .acx-nav-panel{display:flex;}
@media (max-width:900px){
  .acx-landing .acx-nav-links{display:none !important;}
  .acx-landing .acx-nav-signin{display:none !important;}
  .acx-landing .acx-nav-github{display:none !important;}
  .acx-landing .acx-nav-burger{display:inline-flex !important;}
}
/* Small phones: brand + theme toggle + CTA + burger together exceeded a 320-360px
   viewport, so the row was clipped and the burger became unreachable. Tighten the
   gutters and the CTA instead of dropping any of the four. */
/* Every override is !important because the design applies its styles inline for
   pixel fidelity, and an inline declaration beats a stylesheet rule on its own. */
@media (max-width:480px){
  .acx-landing .acx-nav{padding-left:16px !important;padding-right:16px !important;gap:12px !important;}
  /* The brand is an SVG lockup, so it shrinks by height rather than font-size. */
  .acx-landing .acx-nav-wordmark{height:20px !important;}
  .acx-landing .acx-nav-cta{height:32px !important;padding:0 11px !important;font-size:12.5px !important;}
}
/* Touch screens: every control reaches the 44px touch-target size. Scoped to
   pointer:coarse, not to a width, so a narrow desktop window keeps the compact
   34px controls and a tablet in landscape still gets the bigger ones. The hero
   language pills grow their hit area with padding, not their font. */
@media (pointer:coarse){
  .acx-landing .acx-nav-cta{height:44px !important;}
  .acx-landing .acx-nav-github,
  .acx-landing .acx-nav-theme,
  .acx-landing .acx-nav-burger{height:44px !important;width:44px !important;}
  .acx-landing .acx-code-tab{min-height:44px !important;min-width:44px !important;justify-content:center;}
  .acx-landing .acx-landing-tab{height:44px !important;}
}
/* The smallest phones (320-360px) cannot fit the wordmark plus the theme toggle,
   CTA and burger at full size: the burger ended up past the right edge. The
   wordmark, gutters and gaps shrink there instead of a control being dropped. */
@media (max-width:360px){
  .acx-landing .acx-nav{padding-left:12px !important;padding-right:12px !important;gap:8px !important;}
  .acx-landing .acx-nav > div:last-child{gap:6px !important;}
  .acx-landing .acx-nav-wordmark{height:16px !important;}
  .acx-landing .acx-nav-cta{padding:0 8px !important;}
}

/* ── nav product menus ── */
/* The panel hangs under its button. Its width is set inline, capped to the viewport. */
.acx-landing .acx-menu{position:relative;display:inline-flex;}
.acx-landing .acx-menu-button:hover{color:var(--accent) !important;}
.acx-landing .acx-menu-panel{position:absolute;top:calc(100% + 14px);left:-18px;z-index:60;padding:12px;border:1px solid var(--line);border-radius:12px;background:var(--surface);box-shadow:0 24px 48px -24px rgba(0,0,0,.5);}
.acx-landing .acx-menu-item{display:block;padding:9px 12px;border-radius:8px;}
.acx-landing .acx-menu-item:hover{background:var(--elevated);}
@media (pointer:coarse){
  .acx-landing .acx-menu-button{height:44px !important;}
}

/* ── home page: two-column blocks ── */
/* One column on phones and tablets, two from 860px. The grid minimum is 0, not a
   pixel width, so a narrow phone cannot be pushed wider than its viewport. */
.acx-landing .acx-split{display:grid;gap:clamp(28px,4vw,56px);align-items:center;grid-template-columns:minmax(0,1fr);}
@media (min-width:860px){
  .acx-landing .acx-split{grid-template-columns:minmax(0,1fr) minmax(0,1.12fr);}
  .acx-landing .acx-split-text-wide{grid-template-columns:minmax(0,1.6fr) minmax(0,1fr);}
}

/* ── /website-assistant: one live chat handover, left to right ── */
/* Stacked on phones and tablets. From 960px the three steps sit in one row, and a
   dashed rule runs from each step's label to the next step, across the gap, so the
   row reads as one sequence. The middle step is wider: it holds the landscape card. */
.acx-landing .acx-handover{display:grid;gap:40px;grid-template-columns:minmax(0,1fr);}
.acx-landing .acx-handover-rule{display:none;}
@media (min-width:960px){
  .acx-landing .acx-handover{grid-template-columns:minmax(0,1fr) minmax(0,1.15fr) minmax(0,1fr);gap:32px;}
  .acx-landing .acx-handover-rule{display:block;flex:1;min-width:16px;margin-right:-32px;border-top:1px dashed color-mix(in oklch, var(--accent) 45%, var(--line));}
}

/* The Live chat page beside its text: stacked, then the screenshot gets two thirds. */
.acx-landing .acx-live-split{display:grid;gap:clamp(22px,4vw,44px);align-items:center;grid-template-columns:minmax(0,1fr);}
@media (min-width:900px){
  .acx-landing .acx-live-split{grid-template-columns:minmax(0,1fr) minmax(0,2fr);}
}

/* ── /website-assistant: titled points with icons ── */
/* One bordered panel, not four floating cards. The panel's background is the line
   colour and the grid gap is 1px, so the cells' own background leaves a hairline
   between them at any column count. Column counts are set, not auto-fit, so no row
   is left with an empty, line-coloured cell. On phones the icon sits beside the
   text, so a stacked list does not spend a row on each icon. */
.acx-landing .acx-points{list-style:none;margin:0;padding:0;display:grid;gap:1px;grid-template-columns:minmax(0,1fr);background:var(--line);border:1px solid var(--line);border-radius:14px;overflow:hidden;}
.acx-landing .acx-point{background:linear-gradient(180deg,color-mix(in oklch, var(--accent) 5%, var(--surface)),var(--surface) 140px);padding:22px 20px 24px;display:grid;grid-template-columns:46px minmax(0,1fr);column-gap:16px;align-items:start;}
.acx-landing .acx-point-icon{display:inline-flex;align-items:center;justify-content:center;width:46px;height:46px;border-radius:12px;color:var(--accent);background:color-mix(in oklch, var(--accent) 13%, var(--surface));box-shadow:inset 0 0 0 1px color-mix(in oklch, var(--accent) 22%, transparent);}
@media (min-width:640px){
  .acx-landing .acx-points{grid-template-columns:repeat(2,minmax(0,1fr));}
  .acx-landing .acx-point{padding:28px 26px 30px;display:block;}
  .acx-landing .acx-point-icon{margin-bottom:20px;}
}
@media (min-width:1040px){
  .acx-landing .acx-points{grid-template-columns:repeat(4,minmax(0,1fr));}
}

/* ── home page: the seven parts as tabs ── */
/* A row that scrolls sideways on phones, a column beside the screenshot from 860px. */
/* The home page's at-a-glance spec sheet: heading beside the rows on a laptop,
   above them on a phone, where each label also moves above its value. */
.acx-landing .acx-glance{display:grid;gap:28px;grid-template-columns:minmax(0,1fr);}
.acx-landing .acx-glance-row{display:grid;gap:4px;grid-template-columns:minmax(0,1fr);}
@media (min-width:620px){
  .acx-landing .acx-glance-row{grid-template-columns:150px minmax(0,1fr);gap:24px;}
}
@media (min-width:980px){
  .acx-landing .acx-glance{grid-template-columns:minmax(0,300px) minmax(0,1fr);gap:64px;align-items:start;}
}
/* A screenshot with a light and a dark file (ThemedImage). Both are in the HTML and
   one is shown. The tokens above are dark unless the root says light, so the dark
   file is the one shown by default here too. */
.acx-landing .acx-shot,.acx-landing .acx-shot-dark{display:block;}
.acx-landing .acx-shot-light{display:none;}
:root[data-theme='light'] .acx-landing .acx-shot-light{display:block;}
:root[data-theme='light'] .acx-landing .acx-shot-dark{display:none;}
.acx-landing .acx-showcase{display:grid;gap:18px;grid-template-columns:minmax(0,1fr);}
.acx-landing .acx-showcase-tabs{display:flex;gap:6px;overflow-x:auto;padding-bottom:6px;}
.acx-landing .acx-showcase-tab:hover{color:var(--ink) !important;}
@media (min-width:860px){
  .acx-landing .acx-showcase{grid-template-columns:210px minmax(0,1fr);gap:32px;align-items:start;}
  .acx-landing .acx-showcase-tabs{flex-direction:column;overflow:visible;padding-bottom:0;}
}

/* ── home page: comparison table ── */
/* Five columns do not fit a phone, and a sideways scroll hides the tools being
   compared. Below 760px the picker appears and only the picked tool's column
   stays beside AcruxCore's. !important because the table's widths are inline. */
.acx-landing .acx-cmp-picker{display:none;}
@media (max-width:760px){
  .acx-landing .acx-cmp-picker{display:flex;}
  .acx-landing .acx-cmp-table{min-width:0 !important;}
  .acx-landing .acx-cmp-col[data-picked='false']{display:none;}
  .acx-landing .acx-cmp-table th,
  .acx-landing .acx-cmp-table td{padding-left:12px !important;padding-right:12px !important;width:auto !important;}
}

/* ── landing pillar grid ── */
/* Eight pillars. An auto-fit grid put seven of them 3 + 3 + 1 on a laptop, with the last
   card alone on its row. Fixed column counts give 4 + 4 on desktop, and on a tablet an odd
   last card spans both columns. One column on phones. */
.acx-landing .acx-pillar-grid{display:grid;gap:16px;grid-template-columns:1fr;}
@media (min-width:640px){
  .acx-landing .acx-pillar-grid{grid-template-columns:repeat(2,minmax(0,1fr));}
  .acx-landing .acx-pillar-grid > :last-child:nth-child(odd){grid-column:1 / -1;}
}
@media (min-width:1024px){
  .acx-landing .acx-pillar-grid{grid-template-columns:repeat(4,minmax(0,1fr));}
  .acx-landing .acx-pillar-grid > :last-child:nth-child(odd){grid-column:auto;}
}

/* ── /compare matrix ── */
/* A label column plus eight 172px-minimum columns (AcruxCore and seven competitors)
   needs ~1650px, and the shell measure caps at 1160px — so the table was stuck in a
   permanent cramped scroll, and zooming out never helped, because the extra viewport
   width stopped at the cap and never reached the table. From 1300px up the matrix
   breaks out of the measure and centres on the viewport instead. All eight columns fit
   from 1700px, so the scroll hint stays visible until then.

   The 50% resolves against the shell's content box, which is itself centred, so
   centring on it centres on the viewport. This is deliberately scoped to the one
   breakpoint that needs it: below 1300px the table keeps the normal measure and
   scrolls, and stays aligned with the rest of the page. */
@media (min-width:1300px){
  .acx-compare-matrix{width:min(1700px,calc(100vw - 48px));margin-left:calc(50% - min(850px,50vw - 24px));}
}
@media (min-width:1700px){
  /* Nothing to scroll to at this width, so the hint above the table would be a lie. */
  .acx-compare-hint{display:none !important;}
}

/* ── content-page prose (About, Security, legal) ── */
.acx-prose{color:var(--ink);font-size:15.5px;line-height:1.72;}
.acx-prose > *:first-child{margin-top:0;}
.acx-prose h2{font-size:clamp(20px,2.6vw,26px);line-height:1.2;letter-spacing:-.018em;font-weight:700;margin:44px 0 14px;}
.acx-prose h3{font-size:16.5px;font-weight:650;letter-spacing:-.01em;margin:28px 0 10px;}
.acx-prose p{color:var(--muted);margin:0 0 16px;text-wrap:pretty;}
.acx-prose ul{list-style:disc;margin:0 0 18px;padding-left:20px;display:flex;flex-direction:column;gap:9px;color:var(--muted);}
.acx-prose li{line-height:1.6;}
.acx-prose li::marker{color:var(--accent);}
.acx-prose a{color:var(--accent);text-decoration:none;font-weight:550;}
.acx-prose a:hover{text-decoration:underline;}
.acx-prose strong{color:var(--ink);font-weight:650;}
.acx-prose code{font-family:var(--mono);font-size:.9em;background:var(--elevated);border:1px solid var(--line-soft);border-radius:5px;padding:1px 6px;color:var(--ink);}
.acx-prose hr{border:none;border-top:1px solid var(--line-soft);margin:36px 0;}
`;
