import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  cssToStyle,
  DOCS,
  GITHUB_URL,
  LANDING_TITLE,
  MARKETING_CSS,
  MarketingHeader,
  MarketingFooter,
  useDocumentTitle,
  RotatingCodeCard,
  type CodeVariant,
  CtaSection,
  btnPrimary,
  btnSecondary,
  ExternalArrow,
} from './marketing-chrome';
import { SiteAssistant } from './SiteAssistant';
import { readRuntimeConfig } from '@/lib/runtime-config';
import { FREE_PLAN_PUBLIC_DEFAULTS as FREE } from './free-plan-defaults';
import { WEBSITE_ASSISTANT_PATH, WEBSITE_SHOTS } from './website-assistant';
import { AGENT_BUILDER_SHOT, HERO_SHOT } from './home-shots';
import { ShotFrame } from './website-assistant-sections';
import { HomeComparison } from './HomeComparison';
import { PlatformShowcase } from './PlatformShowcase';
import { PLATFORM_PATH } from './platform-parts';

/**
 * The facts a reader — or a model summarising this page — needs to classify
 * AcruxCore correctly, in one block above the closing call to action.
 *
 * These are all stated elsewhere on the site, which is the point: an answer
 * engine reading the landing page should not have to infer the licence from a
 * footer link or the deployment model from a screenshot, and a human comparing
 * six tools in a browser tab each should not have to either. Short, literal,
 * and quotable without surrounding context. It is also the one place the page
 * states the licence, hosting and price in full, so the sections above it do
 * not each repeat them.
 *
 * **Where the limitations live.** This block carried a Limitations row for one
 * revision; the owner removed it from the landing page on 2026-09-09. They are
 * still answered in full, and in the same words, by "Where is AcruxCore the
 * wrong choice?" on `/faq` and by AcruxCore's own card on
 * `/best-open-source-llmops-platforms` — so the concession the comparison work
 * is built around is intact, on the two pages a reader weighing alternatives
 * actually reaches. Don't reintroduce the row here without asking.
 */
const AT_A_GLANCE: { label: string; value: ReactNode }[] = [
  {
    label: 'Category',
    value:
      'An open-source LLMOps platform: prompts, gateway, tracing, tools, evaluation, audit trail and MCP server. It includes a RAG agent you can embed on a website.',
  },
  {
    label: 'Best for',
    value:
      'Developer teams that want the gateway in the request path, so budgets, caching and virtual keys have a call to act on, and site owners who want an assistant, live chat and leads with no code.',
  },
  {
    label: 'Licence',
    value: (
      <>
        <a href={`${GITHUB_URL}/blob/main/LICENSE`} target="_blank" rel="noreferrer">
          Apache 2.0
        </a>
        , with no enterprise-only directory.
      </>
    ),
  },
  { label: 'Deployment', value: 'Hosted, or self-hosted with docker compose up. The code is the same either way.' },
  {
    label: 'Price',
    value:
      'Self-hosted is free, always. The hosted platform is free to use: start on models we provide with no API key, or bring your own provider keys with no markup on tokens.',
  },
  { label: 'SDKs', value: 'TypeScript (@acruxcoreai/sdk) and Python (acruxcore).' },
  {
    label: 'Audit trail',
    value: (
      <>
        Every change to keys, members, roles, gateway, secrets, prompts and tools is recorded with the person who made
        it, on every plan and when self-hosted.{' '}
        <Link to="/features/audit" style={{ whiteSpace: 'nowrap' }}>
          What the trail records
        </Link>
      </>
    ),
  },
];

/** Shared heading style for each section's `<h2>`, so the page has one scale. */
const H2 = 'font-size:clamp(26px,3.4vw,40px);line-height:1.1;letter-spacing:-.02em;font-weight:700;margin:0 0 14px;text-wrap:balance;';
/** The paragraph under a section heading. */
const LEAD = 'font-size:16.5px;line-height:1.6;color:var(--muted);margin:0;text-wrap:pretty;';
/** A small heading inside a section. */
const H3 = 'font-size:18px;line-height:1.3;letter-spacing:-.01em;font-weight:700;margin:0 0 6px;';
/** Body text under an `H3`. */
const BODY = 'font-size:15px;line-height:1.6;color:var(--muted);margin:0;text-wrap:pretty;';
/** A text link with a full-height hit area. */
const TEXT_LINK = 'display:inline-flex;align-items:center;gap:6px;min-height:44px;font-size:15px;font-weight:600;color:var(--accent);';

/**
 * Public marketing landing page shown at `/` to signed-out visitors.
 *
 * The page presents two products in the order the owner set (cross-cutting FAQ
 * Q169): the LLMOps platform first, and the embeddable RAG agent second. The
 * hero and the comparison table make the case for the platform against
 * Langfuse, MLflow, Opik and Phoenix; the agent has one block on the first
 * screen and one section lower down. Everything that explains how the parts
 * connect lives on `/platform`.
 *
 * The shared nav and footer come from {@link MarketingHeader} /
 * {@link MarketingFooter}, and all scoped design tokens live in
 * {@link MARKETING_CSS} (class `.acx-landing`) so the design's resets and
 * colors cannot leak into the app.
 *
 * @returns The rendered landing page.
 */
export function LandingPage(): ReactNode {
  useDocumentTitle(LANDING_TITLE);

  return (
    <div
      className="acx-landing"
      style={cssToStyle(
        // `position:relative` is what makes `overflow-x:hidden` actually bite. The
        // hero glow below is `position:absolute` and 120vw wide; without a
        // positioned ancestor its containing block is the document, so the wrapper's
        // overflow rule did not clip it and phones got ~38px of horizontal scroll.
        'position:relative;min-height:100vh;background:var(--bg);color:var(--ink);font-family:var(--sans);overflow-x:hidden;',
      )}
    >
      <style>{MARKETING_CSS}</style>

      {/* faint hero glow */}
      <div
        style={cssToStyle(
          'position:absolute;top:-180px;left:50%;transform:translateX(-50%);width:min(1100px,120vw);height:620px;background:radial-gradient(ellipse at center, color-mix(in oklch, var(--accent) 22%, transparent) 0%, transparent 62%);opacity:.4;filter:blur(20px);pointer-events:none;z-index:0;',
        )}
      />

      <MarketingHeader />

      <main id="top" style={cssToStyle('position:relative;z-index:1;max-width:1160px;margin:0 auto;padding:0 24px;')}>
        {/* ===== HERO: the LLMOps platform ===== */}
        <section className="acx-split" style={cssToStyle('padding:clamp(48px,8vw,96px) 0 clamp(40px,6vw,64px);')}>
          <div>
            <h1
              style={cssToStyle(
                'font-size:clamp(34px,4.6vw,54px);line-height:1.05;letter-spacing:-.03em;font-weight:700;margin:0 0 22px;text-wrap:balance;',
              )}
            >
              The open-source LLMOps platform for prompts, gateway, tracing and evaluation.
            </h1>
            <p
              style={cssToStyle(
                'font-size:clamp(16.5px,1.5vw,18px);line-height:1.6;color:var(--muted);margin:0 0 28px;max-width:54ch;text-wrap:pretty;',
              )}
            >
              An Apache 2.0 alternative to Langfuse, MLflow, Opik and Phoenix. The gateway sits in the request path,
              so budgets, caching and fallbacks act on every call, and each call becomes a trace you can score.
            </p>
            <div style={cssToStyle('display:flex;flex-wrap:wrap;gap:12px;margin-bottom:16px;')}>
              <Link to="/signup" className="acx-hover-bright" style={cssToStyle(btnPrimary(46))}>
                Start free
              </Link>
              <a href="#compare" className="acx-hover-border" style={cssToStyle(btnSecondary(46))}>
                See how it compares
              </a>
            </div>
            <p style={cssToStyle('font-size:13.5px;line-height:1.6;color:var(--muted);margin:0;')}>
              Free to start with no API key. Self-host with{' '}
              <code style={cssToStyle('font-family:var(--mono);font-size:.94em;color:var(--ink);')}>docker compose up</code>.
            </p>
          </div>

          {/* The product itself, not a drawing of it: the trace of one agent answer. Its model,
              embedding, rerank and decision calls all went through the gateway. */}
          <figure style={cssToStyle('margin:0;min-width:0;')}>
            <ShotFrame shot={HERO_SHOT} eager />
            <figcaption style={cssToStyle('margin-top:10px;font-size:13.5px;line-height:1.5;color:var(--muted);')}>
              One agent answer as one trace: two model calls, a SQL query, an HTTP tool, and a document search
              with its rerank and decision steps. The feedback on the answer sits below the spans.
            </figcaption>
          </figure>
        </section>

        {/* ===== THE SECOND PRODUCT, ON THE FIRST SCREEN ===== */}
        <section aria-labelledby="acx-agent-block-heading" style={cssToStyle('padding:0 0 clamp(48px,7vw,80px);')}>
          <div
            className="acx-split acx-split-text-wide"
            style={cssToStyle(
              'padding:clamp(24px,4vw,40px) clamp(20px,4vw,44px);border-radius:16px;background:color-mix(in oklch, var(--accent) 9%, var(--surface));border:1px solid color-mix(in oklch, var(--accent) 30%, var(--line));',
            )}
          >
            <div>
              <h2
                id="acx-agent-block-heading"
                style={cssToStyle(
                  'font-size:clamp(24px,2.8vw,32px);line-height:1.12;letter-spacing:-.02em;font-weight:700;margin:0 0 12px;text-wrap:balance;',
                )}
              >
                Built in: a RAG agent you can embed on your website.
              </h2>
              <p style={cssToStyle('font-size:16.5px;line-height:1.6;color:var(--muted);margin:0 0 22px;max-width:56ch;text-wrap:pretty;')}>
                Give it your website’s address or your documents. It answers visitors from them, hands a visitor to
                your team when they ask for a person, and goes live with one script tag. You need no code and no API
                key to start.
              </p>
              <div style={cssToStyle('display:flex;flex-wrap:wrap;gap:12px;')}>
                <Link
                  to="/signup"
                  className="acx-hover-bright"
                  style={cssToStyle(btnPrimary(46) + 'background:var(--ink);border-color:var(--ink);color:var(--bg);white-space:normal;')}
                >
                  Add an assistant to my website
                </Link>
                <a href="#agents" className="acx-hover-border" style={cssToStyle(btnSecondary(46))}>
                  See how the agent works
                </a>
              </div>
              <LiveAssistantNote />
            </div>
            {/* The whole widget, from its header to its input, in a real conversation: the
                visitor asked for a person and a teammate joined. */}
            <div style={cssToStyle('width:100%;max-width:290px;justify-self:center;')}>
              <ShotFrame shot={WEBSITE_SHOTS.liveJoined} />
            </div>
          </div>
        </section>

        {/* ===== COMPARE ===== */}
        <HomeComparison />

        {/* ===== THE PLATFORM, PART BY PART ===== */}
        <section id="platform" style={cssToStyle('padding:clamp(48px,7vw,88px) 0;border-top:1px solid var(--line-soft);')}>
          <div
            style={cssToStyle(
              'display:flex;flex-wrap:wrap;gap:18px 48px;align-items:flex-end;justify-content:space-between;margin-bottom:clamp(26px,4vw,40px);',
            )}
          >
            <div style={cssToStyle('flex:1 1 520px;min-width:0;max-width:700px;')}>
              <h2 style={cssToStyle(H2)}>Seven parts, one platform. Use one or all of them.</h2>
              <p style={cssToStyle(LEAD)}>
                Each part works on its own and connects to the rest. Prompts, tracing and tools do not need your
                traffic routed through us.
              </p>
            </div>
            <div style={cssToStyle('display:flex;flex-wrap:wrap;gap:12px;')}>
              <Link to={PLATFORM_PATH} className="acx-hover-bright" style={cssToStyle(btnPrimary())}>
                Open the platform overview
              </Link>
              <Link to={`${PLATFORM_PATH}#demo`} className="acx-hover-border" style={cssToStyle(btnSecondary())}>
                Watch the 90-second demo
              </Link>
            </div>
          </div>

          <PlatformShowcase />

          <div className="acx-split" style={cssToStyle('margin-top:clamp(40px,6vw,64px);')}>
            <div>
              <h3 style={cssToStyle('font-size:clamp(22px,2.6vw,28px);line-height:1.15;letter-spacing:-.02em;font-weight:700;margin:0 0 12px;text-wrap:balance;')}>
                Install the SDK, or point any OpenAI client at the gateway.
              </h3>
              <p style={cssToStyle(BODY + 'margin-bottom:16px;max-width:52ch;')}>
                The TypeScript and Python clients render a prompt version by its alias, call the gateway and report
                the trace. When an answer is bad, you open its trace, jump to the prompt version behind it, fix it,
                and score the fix on a dataset.
              </p>
              <pre
                style={cssToStyle(
                  'margin:0 0 14px;padding:14px 16px;border:1px solid var(--line);border-radius:8px;background:var(--surface);font-family:var(--mono);font-size:13.5px;line-height:1.7;color:var(--ink);overflow-x:auto;',
                )}
              >
                <code>
                  npm install @acruxcoreai/sdk{'\n'}pip install acruxcore
                </code>
              </pre>
              <div style={cssToStyle('display:flex;flex-wrap:wrap;gap:4px 24px;')}>
                <a href={DOCS.quickstart} target="_blank" rel="noreferrer" style={cssToStyle(TEXT_LINK)}>
                  Read the quickstart
                  <ExternalArrow />
                </a>
                <Link to={`${PLATFORM_PATH}#round-trip`} style={cssToStyle(TEXT_LINK)}>
                  See the round trip, step by step
                </Link>
              </div>
            </div>
            <div style={cssToStyle('min-width:0;')}>
              <RotatingCodeCard variants={HERO_VARIANTS} />
            </div>
          </div>
        </section>

        {/* ===== THE EMBEDDABLE RAG AGENT ===== */}
        <section id="agents" style={cssToStyle('padding:clamp(48px,7vw,88px) 0;border-top:1px solid var(--line-soft);')}>
          <div className="acx-split" style={cssToStyle('align-items:start;')}>
            <div>
              <h2 style={cssToStyle(H2)}>A simple agent that answers from your content, ready to embed.</h2>
              <p style={cssToStyle(LEAD + 'margin-bottom:24px;max-width:54ch;')}>
                It is built for one job. Give it your documents, spreadsheets or website, and it answers from them.
                AcruxCore runs the agent on its own servers, and one script tag puts it on your site as a chat widget.
              </p>
              <div style={cssToStyle('display:flex;flex-direction:column;gap:12px;')}>
                <div style={cssToStyle('padding:18px 20px 8px;border-radius:12px;background:var(--surface);border:1px solid var(--line);')}>
                  <h3 style={cssToStyle(H3)}>From your website’s address, with no code</h3>
                  <p style={cssToStyle(BODY)}>
                    Type your home page. The setup reads your pages and builds the assistant and its widget.{' '}
                    {FREE.answersPerMonth} answers a month are free, on models we provide.
                  </p>
                  <Link to={WEBSITE_ASSISTANT_PATH} style={cssToStyle(TEXT_LINK)}>
                    See the website assistant
                  </Link>
                </div>
                <div style={cssToStyle('padding:18px 20px 8px;border-radius:12px;background:var(--surface);border:1px solid var(--line);')}>
                  <h3 style={cssToStyle(H3)}>From your own files, in the dashboard</h3>
                  <p style={cssToStyle(BODY)}>
                    Upload PDF, Word, Markdown and text files, or CSV and Excel sheets. Add HTTP tools and a step
                    limit, then test a question.
                  </p>
                  <Link to="/features/agents" style={cssToStyle(TEXT_LINK)}>
                    See how RAG agents work
                  </Link>
                </div>
              </div>
            </div>

            {/* The builder itself. Its Tools list has one row for each kind of thing the
                agent can call, which the six points below take one at a time. */}
            <figure style={cssToStyle('margin:0;min-width:0;')}>
              <ShotFrame shot={AGENT_BUILDER_SHOT} />
              <figcaption style={cssToStyle('margin-top:14px;')}>
                <h3 style={cssToStyle(H3)}>One page builds the agent</h3>
                <p style={cssToStyle(BODY)}>
                  Choose a prompt and a model, then attach what the agent may call: documents to search,
                  spreadsheets to query, lead capture, and any HTTP tool from your catalog.
                </p>
              </figcaption>
            </figure>
          </div>

          <div
            style={cssToStyle(
              'margin-top:clamp(32px,5vw,48px);display:grid;grid-template-columns:repeat(auto-fit,minmax(min(280px,100%),1fr));gap:24px 40px;',
            )}
          >
            <div>
              <h3 style={cssToStyle(H3)}>Search over your documents</h3>
              <p style={cssToStyle(BODY)}>
                Files and web pages are cut into passages and stored as vectors, and the agent searches them by
                meaning. With your own provider key, a reranker reorders the passages and a decision model drops
                the ones that do not fit the question.
              </p>
            </div>
            <div>
              <h3 style={cssToStyle(H3)}>SQL over your spreadsheets</h3>
              <p style={cssToStyle(BODY)}>
                For a count, a sum or a filter, the agent writes SQL over your CSV files and Excel sheets.
              </p>
            </div>
            <div>
              <h3 style={cssToStyle(H3)}>Any HTTP tool you attach</h3>
              <p style={cssToStyle(BODY)}>
                Bind HTTP tools from your tool catalog to the agent’s prompt, and the agent calls them during an
                answer. A tool can be any HTTP API, such as an order lookup or a currency converter.
              </p>
            </div>
            <div>
              <h3 style={cssToStyle(H3)}>A person from your team, when a visitor asks</h3>
              <p style={cssToStyle(BODY)}>
                A teammate who is Available takes the chat from the dashboard and answers in the widget. When nobody is
                free, the agent saves the visitor’s email or phone number as a lead.{' '}
                <Link to={`${WEBSITE_ASSISTANT_PATH}#live-chat`} style={cssToStyle('color:var(--accent);font-weight:600;white-space:nowrap;')}>
                  How live chat works
                </Link>
              </p>
            </div>
            <div>
              <h3 style={cssToStyle(H3)}>One line to embed</h3>
              <p style={cssToStyle(BODY)}>
                Paste the script tag into WordPress, Shopify, Wix, Squarespace or Webflow, or into your own HTML.
              </p>
            </div>
            <div>
              <h3 style={cssToStyle(H3)}>Every answer is a trace</h3>
              <p style={cssToStyle(BODY)}>
                The agent runs on the platform, so each search, SQL query and tool call is a span you can open,
                score and use to fix the prompt.
              </p>
            </div>
          </div>
        </section>

        {/* ===== AT A GLANCE ===== */}
        {/* A spec sheet, one fact per row: the heading on the left, the rows on the
            right. The facts differ a lot in length, and in a grid of equal cells
            that left a ragged block with a seventh cell alone on its own row.
            See AT_A_GLANCE for why the block exists. */}
        <section
          aria-labelledby="acx-glance-title"
          className="acx-glance"
          style={cssToStyle('padding:clamp(48px,7vw,88px) 0;border-top:1px solid var(--line-soft);')}
        >
          <div>
            <h2 id="acx-glance-title" style={cssToStyle(H2)}>
              AcruxCore at a glance.
            </h2>
          </div>
          <dl style={cssToStyle('margin:0;border-bottom:1px solid var(--line);')}>
            {AT_A_GLANCE.map((fact) => (
              <div key={fact.label} className="acx-glance-row" style={cssToStyle('border-top:1px solid var(--line);padding:16px 0;')}>
                <dt style={cssToStyle('font-size:15px;line-height:1.6;font-weight:650;color:var(--ink);')}>{fact.label}</dt>
                <dd
                  className="acx-prose"
                  style={cssToStyle('margin:0;font-size:15px;line-height:1.6;color:var(--muted);max-width:68ch;text-wrap:pretty;')}
                >
                  {fact.value}
                </dd>
              </div>
            ))}
          </dl>
        </section>

        {/* ===== FINAL CTA ===== */}
        <CtaSection
          title="Start free, with no API key."
          body="Route your first call through the gateway, or put an agent on your website. One account covers both, and you can self-host the whole stack."
        />
      </main>

      <MarketingFooter />
      <SiteAssistant />
    </div>
  );
}

/**
 * A line saying the chat button on this page is itself an AcruxCore assistant.
 *
 * Shown only when this install has a site assistant configured, which
 * acruxcore.com does and a self-hosted install usually does not. The check runs
 * after mount because the runtime config is read in the browser; the prerendered
 * HTML leaves the line out.
 *
 * @returns The line, or `null` when no site assistant is configured.
 */
function LiveAssistantNote(): ReactNode {
  const [live, setLive] = useState(false);
  useEffect(() => {
    setLive(Boolean(readRuntimeConfig().siteAssistantEmbedId));
  }, []);
  if (!live) return null;
  return (
    <p style={cssToStyle('font-size:14.5px;line-height:1.6;color:var(--ink);margin:14px 0 0;')}>
      The chat button in the corner of this page is an AcruxCore assistant. Ask it a question.
    </p>
  );
}

/**
 * The two hero variants the {@link RotatingCodeCard} cycles.
 *
 * Keep both at **13 rendered lines**: the panel is sized by its content, so a
 * variant one line longer would nudge everything below the hero on every swap.
 */
const HERO_TS_CODE = String.raw`<span style="color:var(--varhi);">import</span> acruxcore <span style="color:var(--varhi);">from</span> <span style="color:var(--str);">'@acruxcoreai/sdk'</span>;

<span style="color:var(--varhi);">const</span> hub = <span style="color:var(--varhi);">new</span> <span style="color:var(--accent);">acruxcore</span>({ apiKey });

<span style="color:var(--faint);">// move 'production' between versions
</span>
<span style="color:var(--faint);">// — no redeploy of your app
</span>
<span style="color:var(--varhi);">const</span> { messages, tools } = <span style="color:var(--varhi);">await</span> hub.prompts.<span style="color:var(--accent);">render</span>(
  <span style="color:var(--str);">'support-agent'</span>,
  <span style="color:var(--str);">'production'</span>,
  { ticket },
);`;

const HERO_PY_CODE = String.raw`<span style="color:var(--varhi);">from</span> acruxcore <span style="color:var(--varhi);">import</span> <span style="color:var(--accent);">AcruxCore</span>

hub = <span style="color:var(--accent);">AcruxCore</span>(api_key=api_key)

<span style="color:var(--faint);"># move 'production' between versions
</span>
<span style="color:var(--faint);"># — no redeploy of your app
</span>
render = <span style="color:var(--varhi);">await</span> hub.prompts.<span style="color:var(--accent);">render</span>(
    <span style="color:var(--str);">"support-agent"</span>,
    <span style="color:var(--str);">"production"</span>,
    {<span style="color:var(--str);">"ticket"</span>: ticket},
)`;

/** Hero code panel variants, in rotation order. */
const HERO_VARIANTS: CodeVariant[] = [
  { id: 'ts', filename: 'agent.ts', label: 'TS', lang: 'TypeScript', html: HERO_TS_CODE },
  { id: 'py', filename: 'agent.py', label: 'PY', lang: 'Python', html: HERO_PY_CODE },
];
