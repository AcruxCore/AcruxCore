import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  cssToStyle,
  LANDING_TITLE,
  MARKETING_CSS,
  MarketingHeader,
  MarketingFooter,
  useDocumentTitle,
  CtaSection,
  btnPrimary,
  btnSecondary,
} from './marketing-chrome';
import { SiteAssistant } from './SiteAssistant';
import { readRuntimeConfig } from '@/lib/runtime-config';
import { FREE_PLAN_PUBLIC_DEFAULTS as FREE } from './free-plan-defaults';
import { WEBSITE_ASSISTANT_PATH, WEBSITE_SHOTS } from './website-assistant';
import { HERO_SLIDES } from './hero-slides';
import { AgentTabSlider } from './agent-tab-slider';
import { ShotSlider } from './shot-slider';
import { ShotFrame } from './website-assistant-sections';
import { VideoDialogLink } from './video-dialog';
import { HOME_VIDEO } from './demo-video';
import { HOME_PARTS } from './home-parts';
import { countWord } from './platform-counts';
import { PlatformShowcase } from './PlatformShowcase';
import { PLATFORM_PATH } from './platform-parts';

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
 * The page presents AcruxCore as one platform for AI agents and LLMOps, with the
 * agent side and the platform side given equal weight (owner, 2026-12-08): the
 * hero names both and opens the demo video in a dialog, the website chat has a
 * block on the first screen, and the parts
 * showcase lists the agent parts beside the seven platform parts. The comparison
 * with Langfuse, MLflow, Opik and Phoenix lives on `/platform`.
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
              The open-source platform for AI agents and LLMOps.
            </h1>
            <p
              style={cssToStyle(
                'font-size:clamp(16.5px,1.5vw,18px);line-height:1.6;color:var(--muted);margin:0 0 28px;max-width:54ch;text-wrap:pretty;',
              )}
            >
              Build an agent from your documents, spreadsheets, tools or website, and put it on your site as a chat. Your
              own app calls models through the same gateway as the agent, with versioned prompts. Every answer and every call is a
              trace you can open, score and fix.
            </p>
            <div style={cssToStyle('display:flex;flex-wrap:wrap;gap:12px;margin-bottom:16px;')}>
              <Link to="/signup" className="acx-hover-bright" style={cssToStyle(btnPrimary(46))}>
                Start free
              </Link>
              <VideoDialogLink video={HOME_VIDEO} className="acx-hover-border" style={cssToStyle(btnSecondary(46) + 'gap:8px;')}>
                <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M7 4.5v15l13-7.5z" />
                </svg>
                Watch the {HOME_VIDEO.durationSeconds}-second demo
              </VideoDialogLink>
            </div>
            <p style={cssToStyle('font-size:13.5px;line-height:1.6;color:var(--muted);margin:0;')}>
              Free to start with no API key. Self-host with{' '}
              <code style={cssToStyle('font-family:var(--mono);font-size:.94em;color:var(--ink);')}>docker compose up</code>.
            </p>
          </div>

          {/* The product itself, not a drawing of it: real screenshots of four parts, cycling. */}
          <ShotSlider slides={HERO_SLIDES} label="Features" idPrefix="hero" intervalMs={5000} eagerFirst />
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
                An AI assistant for your website, built from your pages.
              </h2>
              <p style={cssToStyle('font-size:16.5px;line-height:1.6;color:var(--muted);margin:0 0 22px;max-width:56ch;text-wrap:pretty;')}>
                Give it your website’s address or your documents. It answers visitors from them, hands a visitor to
                your team when they ask for a person, and goes live with one script tag. You need no code and no API
                key to start.
              </p>
              <div style={cssToStyle('display:flex;flex-wrap:wrap;gap:12px;')}>
                <Link
                  to={WEBSITE_ASSISTANT_PATH}
                  className="acx-hover-bright"
                  style={cssToStyle(btnPrimary(46) + 'background:var(--ink);border-color:var(--ink);color:var(--bg);white-space:normal;')}
                >
                  Add an assistant to my website
                </Link>
                <Link to="/features/agents" className="acx-hover-border" style={cssToStyle(btnSecondary(46))}>
                  See how the agent works
                </Link>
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

        {/* ===== THE PLATFORM, PART BY PART: the agent side, then LLMOps ===== */}
        <section id="platform" style={cssToStyle('padding:clamp(48px,7vw,88px) 0;border-top:1px solid var(--line-soft);')}>
          <div
            style={cssToStyle(
              'display:flex;flex-wrap:wrap;gap:18px 48px;align-items:flex-end;justify-content:space-between;margin-bottom:clamp(26px,4vw,40px);',
            )}
          >
            <div style={cssToStyle('flex:1 1 520px;min-width:0;max-width:700px;')}>
              <h2 style={cssToStyle(H2)}>{countWord(HOME_PARTS.length, { capitalize: true })} parts, one platform. Use one or all of them.</h2>
              <p style={cssToStyle(LEAD)}>
                Agents and the website chat run on the same prompts, gateway and tracing as the calls from your own app.
                Each part works on its own, and prompts, tracing and tools do not need your traffic routed through us.
              </p>
            </div>
            <div style={cssToStyle('display:flex;flex-wrap:wrap;gap:12px;')}>
              <Link to={PLATFORM_PATH} className="acx-hover-bright" style={cssToStyle(btnPrimary())}>
                Open the platform overview
              </Link>
              <Link to="/features/agents" className="acx-hover-border" style={cssToStyle(btnSecondary())}>
                See how agents work
              </Link>
            </div>
          </div>

          <PlatformShowcase parts={HOME_PARTS} label="Parts of the platform" />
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

            {/* The agent page's four tabs, cycling: Settings, Runs, Leads, Embed on website. */}
            <AgentTabSlider />
          </div>
        </section>

        {/* ===== FINAL CTA ===== */}
        <CtaSection
          title="Start free, with no API key."
          body="Put an agent on your website, or route your first call through the gateway. One account covers both, and you can self-host the whole stack."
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
