import { type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { MarketingShell } from '../MarketingShell';
import {
  cssToStyle,
  Eyebrow,
  CtaSection,
  btnPrimary,
  btnSecondary,
  useDocumentTitle,
  DOCS,
  ExternalArrow,
  GITHUB_URL,
  GitHubIcon,
  RotatingCodeCard,
} from '../marketing-chrome';
import { DEMO_VIDEO } from '../demo-video';
import { HomeComparison } from '../HomeComparison';
import { FaqAnswer } from '../faq';
import { PLATFORM_TITLE } from '../platform-parts';
import { PLATFORM_FAQ } from '../platform-faq';
import { PART_SLIDES, PLATFORM_CODE, PLATFORM_HERO_SHOT, ROUND_TRIP_SLIDES } from '../platform-round-trip';
import { ShotSlider } from '../shot-slider';
import { PointGrid, ShotFrame, VideoFigure } from '../website-assistant-sections';
import { type Point, WEBSITE_ASSISTANT_PATH } from '../website-assistant';

/** What the open-source licence lets a team do, from the site FAQ and the self-host guide. */
const OPEN_SOURCE_POINTS: Point[] = [
  {
    title: 'Read how a call is handled',
    icon: 'page',
    body: 'The API, the gateway, the dashboard and both SDKs are public on GitHub, so you can read how a prompt renders and how a call is routed and priced.',
  },
  {
    title: 'Run it on your own servers',
    icon: 'switch',
    body: 'docker compose up runs the same Docker images the hosted platform runs, against your own database, with your own keys.',
  },
  {
    title: 'One licence for every part',
    icon: 'no-cost',
    body: 'The whole platform is under the Apache License 2.0, with no folder under a separate paid license.',
  },
  {
    title: 'Your traces on your servers',
    icon: 'shield',
    body: 'Self-hosted, AcruxCore keeps prompts, traces and payloads in your own database. Calls still go to the model providers you connect.',
  },
];

const H2 =
  'font-size:clamp(26px,3.4vw,40px);line-height:1.1;letter-spacing:-.02em;font-weight:700;margin:0 0 14px;text-wrap:balance;';
const LEAD = 'font-size:16.5px;line-height:1.6;color:var(--muted);margin:0;text-wrap:pretty;';
const SECTION = 'padding:clamp(44px,6vw,80px) 0;border-top:1px solid var(--line-soft);';
const SPLIT =
  'display:grid;grid-template-columns:repeat(auto-fit,minmax(min(320px,100%),1fr));gap:clamp(26px,4vw,52px);align-items:center;';
const LINK = 'font-size:14.5px;font-weight:600;color:var(--accent);display:inline-flex;align-items:center;gap:6px;';

/**
 * A section's heading block: eyebrow, h2 and an optional lead paragraph.
 *
 * @param props.eyebrow - The short label above the heading.
 * @param props.title - The h2.
 * @param props.children - The lead paragraph, when the section has one.
 * @returns The heading block.
 */
function Head({ eyebrow, title, children }: { eyebrow: string; title: string; children?: ReactNode }): ReactNode {
  return (
    <div style={cssToStyle('max-width:720px;margin-bottom:clamp(24px,3.5vw,38px);')}>
      <Eyebrow>{eyebrow}</Eyebrow>
      <h2 style={cssToStyle(H2)}>{title}</h2>
      {children ? <p style={cssToStyle(LEAD)}>{children}</p> : null}
    </div>
  );
}

/**
 * A docs link that opens in a new tab, with the external-link arrow.
 *
 * @param props.href - The docs URL.
 * @param props.children - The link text.
 * @returns The anchor.
 */
function DocsLink({ href, children }: { href: string; children: ReactNode }): ReactNode {
  return (
    <a href={href} target="_blank" rel="noreferrer" style={cssToStyle(LINK)}>
      {children}
      <ExternalArrow />
    </a>
  );
}

/**
 * The landing page of the LLMOps platform at `/platform`, for teams with LLM calls
 * in their own app.
 *
 * It follows one wrong answer from a small support app through the platform: the
 * trace, the feedback, the scored rewrites, the promotion and the audit row. The demo
 * video films that story, and the round-trip slider shows its screens. The seven
 * parts follow, each with its own screenshot and a link to its feature page, then
 * the code, the licence and the questions teams ask first.
 *
 * @returns The rendered page.
 */
export function PlatformPage(): ReactNode {
  useDocumentTitle(PLATFORM_TITLE);

  return (
    <MarketingShell wide>
      {/* ===== HERO ===== */}
      <header
        style={cssToStyle(
          'padding:clamp(44px,7vw,84px) 0 clamp(36px,5vw,56px);display:grid;grid-template-columns:repeat(auto-fit,minmax(min(340px,100%),1fr));gap:clamp(32px,5vw,64px);align-items:center;',
        )}
      >
        <div>
          <Eyebrow>LLMOps platform</Eyebrow>
          <h1
            style={cssToStyle(
              'font-size:clamp(32px,4.8vw,54px);line-height:1.04;letter-spacing:-.028em;font-weight:700;margin:0 0 20px;text-wrap:balance;',
            )}
          >
            Version prompts, trace every LLM call, and test a change before it ships.
          </h1>
          <p style={cssToStyle('font-size:clamp(16px,1.6vw,18px);line-height:1.62;color:var(--muted);margin:0 0 14px;max-width:52ch;text-wrap:pretty;')}>
            AcruxCore is an open-source LLMOps platform. Your app gets its prompts from AcruxCore by name and alias, and
            calls models through one gateway, so every call is a trace you can open step by step. When an answer is wrong,
            you score a new prompt version on the cases that failed, then move the production alias to it, with no deploy.
          </p>
          <p style={cssToStyle('font-size:14.5px;color:var(--faint);margin:0 0 30px;max-width:56ch;')}>
            Free to start on models we provide, with no credit card. Apache 2.0, so you can also run it on your own servers.
          </p>
          <div style={cssToStyle('display:flex;flex-wrap:wrap;gap:12px;')}>
            <Link to="/signup" className="acx-hover-bright" style={cssToStyle(btnPrimary())}>
              Start free
            </Link>
            <a href={DOCS.quickstart} target="_blank" rel="noreferrer" className="acx-hover-border" style={cssToStyle(btnSecondary())}>
              Read the quickstart
              <ExternalArrow />
            </a>
          </div>
        </div>
        <ShotFrame shot={PLATFORM_HERO_SHOT} eager />
      </header>

      {/* ===== DEMO ===== */}
      {DEMO_VIDEO.url ? (
        <section id="demo" style={cssToStyle(SECTION)}>
          <Head eyebrow="Demo" title={DEMO_VIDEO.name}>
            {DEMO_VIDEO.description}
          </Head>
          <div style={cssToStyle('max-width:1000px;')}>
            <VideoFigure video={DEMO_VIDEO} />
          </div>
        </section>
      ) : null}

      {/* ===== ROUND TRIP ===== */}
      <section id="round-trip" style={cssToStyle(SECTION)}>
        <div style={cssToStyle(SPLIT)}>
          <div>
            <Eyebrow>The round trip</Eyebrow>
            <h2 style={cssToStyle(H2)}>From a wrong answer to a fixed prompt, without a deploy.</h2>
            <p style={cssToStyle(LEAD + 'margin-bottom:12px;')}>
              One wrong answer, followed through the platform. Each step starts from what the step before it saved: the
              feedback is attached to its trace, the dataset is built from the feedback, and the promotion is a row in the
              audit trail.
            </p>
            <p style={cssToStyle(LEAD + 'margin-bottom:16px;')}>
              Each rewrite is scored on those examples before anyone promotes it, so you know it fixes the cases that failed
              before it goes live.
            </p>
            <div style={cssToStyle('display:flex;flex-wrap:wrap;gap:10px 26px;')}>
              <DocsLink href={DOCS.improveFromFeedback}>Improve a prompt from feedback</DocsLink>
              <DocsLink href={DOCS.versionPrompt}>Version a prompt</DocsLink>
            </div>
          </div>
          <ShotSlider slides={ROUND_TRIP_SLIDES} label="Steps of the round trip" idPrefix="round-trip" />
        </div>
      </section>

      {/* ===== THE PARTS ===== */}
      <section id="parts" style={cssToStyle(SECTION)}>
        <Head eyebrow="The parts" title="Seven parts that share their data.">
          Each part works on its own, so you can start with one. Prompts, tracing and tools do not need your traffic to go
          through the gateway. Together, a trace links to the prompt version that produced it, and a score links to the
          trace it graded.
        </Head>
        <div style={cssToStyle('max-width:1000px;')}>
          <ShotSlider slides={PART_SLIDES} label="Parts of the platform" idPrefix="part" intervalMs={7000} />
        </div>
        <p style={cssToStyle('font-size:15px;line-height:1.6;color:var(--muted);margin:22px 0 0;max-width:72ch;text-wrap:pretty;')}>
          <Link to="/features/agents" style={cssToStyle('color:var(--accent);font-weight:600;')}>
            Agents
          </Link>{' '}
          run on the same parts: an agent runs a versioned prompt and tools from the catalog, and each answer it gives is
          one trace. The{' '}
          <Link to={WEBSITE_ASSISTANT_PATH} style={cssToStyle('color:var(--accent);font-weight:600;')}>
            website assistant
          </Link>{' '}
          is an agent that answers from your website’s pages.
        </p>
      </section>

      {/* ===== CODE ===== */}
      <section id="code" style={cssToStyle(SECTION)}>
        <div style={cssToStyle(SPLIT)}>
          <div>
            <Eyebrow>From your code</Eyebrow>
            <h2 style={cssToStyle(H2)}>The call the demo app makes.</h2>
            <p style={cssToStyle(LEAD + 'margin-bottom:12px;')}>
              Install the TypeScript or Python SDK, or call the REST API. The app asks for the prompt by its name and the
              production alias, and the gateway sends it to the model and records the trace. After you promote a new version,
              the app gets it with no change to its code.
            </p>
            <p style={cssToStyle(LEAD + 'margin-bottom:16px;')}>
              The gateway is OpenAI-compatible, so code that calls OpenAI can call it with a new base URL.
            </p>
            <div style={cssToStyle('display:flex;flex-wrap:wrap;gap:10px 26px;')}>
              <DocsLink href={DOCS.quickstart}>Quickstart</DocsLink>
              <Link to="/sdk" style={cssToStyle(LINK)}>
                The SDKs
              </Link>
            </div>
          </div>
          <div style={cssToStyle('min-width:0;')}>
            <RotatingCodeCard variants={PLATFORM_CODE} />
          </div>
        </div>
      </section>

      {/* ===== COMPARE: the platform against Langfuse, MLflow, Opik and Phoenix ===== */}
      <HomeComparison />

      {/* ===== OPEN SOURCE ===== */}
      <section id="open-source" style={cssToStyle(SECTION)}>
        <Head eyebrow="Open source" title="Read the code, or run all of it yourself." />
        <PointGrid points={OPEN_SOURCE_POINTS} />
        <div style={cssToStyle('display:flex;flex-wrap:wrap;gap:12px;margin-top:clamp(24px,3vw,34px);')}>
          <a href={GITHUB_URL} target="_blank" rel="noreferrer" className="acx-hover-bright" style={cssToStyle(btnPrimary())}>
            <span style={cssToStyle('display:inline-flex;align-items:center;gap:8px;')}>
              <GitHubIcon size={16} />
              View on GitHub
            </span>
          </a>
          <a href={DOCS.selfHost} target="_blank" rel="noreferrer" className="acx-hover-border" style={cssToStyle(btnSecondary())}>
            Self-host with Docker
            <ExternalArrow />
          </a>
        </div>
      </section>

      {/* ===== FAQ ===== */}
      <section id="faq" style={cssToStyle(SECTION)}>
        <Head eyebrow="Questions" title="What teams ask first." />
        <div className="acx-prose" style={cssToStyle('max-width:760px;')}>
          {PLATFORM_FAQ.map((item) => (
            <div key={item.question} style={cssToStyle('padding:18px 0;border-bottom:1px solid var(--line-soft);')}>
              <h3 style={cssToStyle('font-size:16px;font-weight:650;letter-spacing:-.01em;margin:0 0 8px;')}>{item.question}</h3>
              <FaqAnswer answer={item.answer} />
            </div>
          ))}
        </div>
      </section>

      <CtaSection
        title="Start free, with no API key."
        body="Begin on models we provide, or connect your own keys and route your first call. No credit card. You can also self-host the whole stack."
      />
    </MarketingShell>
  );
}
