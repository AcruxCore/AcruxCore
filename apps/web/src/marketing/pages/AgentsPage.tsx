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
  RotatingCodeCard,
} from '../marketing-chrome';
import { FEATURES } from '../features';
import { HERO_SHOT } from '../home-shots';
import { FaqAnswer } from '../faq';
import { AgentRunDemo } from '../agent-run-demo';
import { AgentTabSlider } from '../agent-tab-slider';
import { AGENTS_FAQ } from '../agents-faq';
import { AGENTS_VIDEO } from '../demo-video';
import { PointGrid, ShotFrame, VideoFigure } from '../website-assistant-sections';
import { type Point, WEBSITE_ASSISTANT_PATH } from '../website-assistant';

/** The agents entry of `features.tsx`: meta, code samples and the knowledge-base table. */
const AGENTS = FEATURES.agents;

/** The knowledge-base section of the feature entry, whose table this page shows. */
const KNOWLEDGE = AGENTS.sections[0];

/** What happens inside one run, from the feature entry and the agent guide. */
const RUN_POINTS: Point[] = [
  {
    title: 'An agent is four things',
    icon: 'list',
    body: 'A prompt, the tools bound to that prompt, up to five knowledge bases and a chat model. The agent runs the prompt version that one alias, such as production, points to, so moving the alias changes the agent.',
  },
  {
    title: 'It runs on the server',
    icon: 'switch',
    body: 'AcruxCore calls the model and runs each search, SQL query and tool call it asks for. It stops when the model answers or reaches the agent’s step limit, 8 model calls by default.',
  },
  {
    title: 'It keeps the conversation',
    icon: 'conversation',
    body: 'Each run belongs to a conversation. Send the conversation’s id with the next message, and the agent sees the earlier turns.',
  },
  {
    title: 'One trace per run',
    icon: 'trace',
    body: 'Each model call, search, SQL query and tool call is a span in the run’s trace, with its arguments, what came back, its time and its cost.',
  },
];

const H2 =
  'font-size:clamp(26px,3.4vw,40px);line-height:1.1;letter-spacing:-.02em;font-weight:700;margin:0 0 14px;text-wrap:balance;';
const H2_SMALL = 'font-size:clamp(23px,2.6vw,30px);line-height:1.15;letter-spacing:-.018em;font-weight:700;margin:0 0 14px;text-wrap:balance;';
const LEAD = 'font-size:16.5px;line-height:1.6;color:var(--muted);margin:0;text-wrap:pretty;';
const NOTE = 'font-size:14px;line-height:1.6;color:var(--faint);margin:16px 0 0;max-width:72ch;text-wrap:pretty;';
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
 * The page for developers who need an agent that does work: several steps per
 * answer, over documents, spreadsheets and HTTP tools, run from their own code and
 * traced. Site owners who want a chatbot with no code have `/website-assistant`,
 * linked from the website section.
 *
 * Meta, the code samples and the knowledge-base table come from the `agents` entry
 * in `features.tsx`, which also feeds llms.txt and the menus, so they say the same.
 *
 * @returns The rendered page.
 */
export function AgentsPage(): ReactNode {
  useDocumentTitle(AGENTS.metaTitle);
  const table = KNOWLEDGE.table;

  return (
    <MarketingShell wide>
      {/* ===== HERO ===== */}
      <header
        style={cssToStyle(
          'padding:clamp(44px,7vw,84px) 0 clamp(36px,5vw,56px);display:grid;grid-template-columns:repeat(auto-fit,minmax(min(340px,100%),1fr));gap:clamp(32px,5vw,64px);align-items:center;',
        )}
      >
        <div>
          <Eyebrow>Agents</Eyebrow>
          <h1
            style={cssToStyle(
              'font-size:clamp(32px,4.8vw,54px);line-height:1.04;letter-spacing:-.028em;font-weight:700;margin:0 0 20px;text-wrap:balance;',
            )}
          >
            AI agents that answer from your data and your APIs.
          </h1>
          <p style={cssToStyle('font-size:clamp(16px,1.6vw,18px);line-height:1.62;color:var(--muted);margin:0 0 14px;max-width:50ch;text-wrap:pretty;')}>
            An agent searches your documents, runs SQL over your spreadsheets and calls your HTTP tools, in as many
            steps as one question needs, up to a limit you set. AcruxCore runs the loop on the server, so your app sends one message and gets
            the answer back, with every step in one trace.
          </p>
          <p style={cssToStyle('font-size:14.5px;color:var(--faint);margin:0 0 30px;max-width:56ch;')}>
            Free to build and try in the dashboard. Running an agent from your own code needs your own provider key.
          </p>
          <div style={cssToStyle('display:flex;flex-wrap:wrap;gap:12px;')}>
            <Link to="/signup" className="acx-hover-bright" style={cssToStyle(btnPrimary())}>
              Build an agent
            </Link>
            <a href={DOCS.agentGuide} target="_blank" rel="noreferrer" className="acx-hover-border" style={cssToStyle(btnSecondary())}>
              Read the agent guide
              <ExternalArrow />
            </a>
          </div>
        </div>
        <AgentRunDemo />
      </header>

      {/* ===== DEMO ===== */}
      {AGENTS_VIDEO.url ? (
        <section id="demo" style={cssToStyle(SECTION)}>
          <Head eyebrow="Demo" title={AGENTS_VIDEO.name}>
            {AGENTS_VIDEO.description}
          </Head>
          <div style={cssToStyle('max-width:1000px;')}>
            <VideoFigure video={AGENTS_VIDEO} />
          </div>
        </section>
      ) : null}

      {/* ===== ONE RUN ===== */}
      <section id="run" style={cssToStyle(SECTION)}>
        <Head eyebrow="One run" title="One question, three tools, one answer.">
          The run at the top of this page is a real one. To answer a question about a late order, the model queried the
          orders spreadsheet with SQL, searched the shipping policy and called an HTTP tool to convert euros to krona.
          Then it wrote the answer. The chat page shows each step with its arguments and what came back.
        </Head>
        <ShotFrame shot={AGENTS.shot} />
        <div style={cssToStyle('margin-top:clamp(26px,4vw,40px);')}>
          <PointGrid points={RUN_POINTS} />
        </div>
      </section>

      {/* ===== KNOWLEDGE BASES ===== */}
      <section id="knowledge" style={cssToStyle(SECTION)}>
        <Head eyebrow="Knowledge bases" title={KNOWLEDGE.title}>
          {KNOWLEDGE.lead}
        </Head>
        {table ? (
          <table style={cssToStyle('width:100%;max-width:980px;border-collapse:collapse;font-size:14.5px;border:1px solid var(--line);border-radius:12px;overflow:hidden;background:var(--surface);')}>
            <thead>
              <tr style={cssToStyle('border-bottom:1px solid var(--line);')}>
                {table.head.map((h) => (
                  <th key={h} scope="col" style={cssToStyle('text-align:left;font-weight:650;padding:12px 16px;')}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.rows.map(([source, what]) => (
                <tr key={source} style={cssToStyle('border-bottom:1px solid var(--line-soft);')}>
                  <th scope="row" style={cssToStyle('text-align:left;font-weight:600;padding:13px 16px;width:26%;vertical-align:top;')}>
                    {source}
                  </th>
                  <td style={cssToStyle('padding:13px 16px;color:var(--muted);line-height:1.55;')}>{what}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
        {KNOWLEDGE.note ? <p style={cssToStyle(NOTE)}>{KNOWLEDGE.note}</p> : null}
        <div style={cssToStyle('display:flex;flex-wrap:wrap;gap:10px 26px;margin-top:18px;')}>
          <DocsLink href={DOCS.agentGuide}>Run an agent with a knowledge base</DocsLink>
          <DocsLink href={DOCS.agentWebsite}>Add a website to a knowledge base</DocsLink>
          <DocsLink href={DOCS.agentSpreadsheet}>Let an agent query a spreadsheet</DocsLink>
        </div>
      </section>

      {/* ===== TOOLS ===== */}
      <section id="tools" style={cssToStyle(SECTION)}>
        <div style={cssToStyle(SPLIT)}>
          <div>
            <Eyebrow>Tools</Eyebrow>
            <h2 style={cssToStyle(H2)}>Your APIs, as versioned HTTP tools.</h2>
            <p style={cssToStyle(LEAD + 'margin-bottom:12px;')}>
              An agent calls HTTP tools from your tool catalog. AcruxCore calls your endpoint with the model’s
              arguments, and the model reads the response as the tool’s result. Credentials stay on the server as
              secrets instead of sitting in the tool definition, and each tool has its own versions, like a prompt.
            </p>
            <p style={cssToStyle(LEAD + 'margin-bottom:16px;')}>
              A tool that your own app runs through the SDK cannot be called by an agent, because the agent runs on
              AcruxCore. Put that code behind an HTTP endpoint, then commit a new version of the same tool that calls the
              endpoint.
            </p>
            <div style={cssToStyle('display:flex;flex-wrap:wrap;gap:10px 26px;')}>
              <DocsLink href={DOCS.createTool}>Create a tool</DocsLink>
              <DocsLink href={DOCS.agentBackend}>Let an agent call your own backend</DocsLink>
            </div>
          </div>
          <AgentTabSlider />
        </div>
      </section>

      {/* ===== CODE ===== */}
      <section id="code" style={cssToStyle(SECTION)}>
        <div style={cssToStyle(SPLIT)}>
          <div>
            <Eyebrow>From your code</Eyebrow>
            <h2 style={cssToStyle(H2)}>Run it from your own app.</h2>
            <p style={cssToStyle(LEAD + 'margin-bottom:12px;')}>
              The TypeScript and Python SDKs and the API run an agent by its name or its id and stream each step back.
              You can also wait for the whole run as one JSON reply, or run a SELECT over a table the way the agent’s SQL
              tool does.
            </p>
            <p style={cssToStyle(LEAD)}>
              Running an agent from your code needs your own provider key. On the free plan’s models, an agent answers
              only in the dashboard and in the website widget.
            </p>
          </div>
          <div style={cssToStyle('min-width:0;')}>
            <RotatingCodeCard variants={AGENTS.code} />
          </div>
        </div>
      </section>

      {/* ===== TRACE ===== */}
      <section id="trace" style={cssToStyle(SECTION)}>
        <div style={cssToStyle(SPLIT)}>
          <div>
            <Eyebrow>Tracing</Eyebrow>
            <h2 style={cssToStyle(H2)}>Every step of a run in one trace.</h2>
            <p style={cssToStyle(LEAD)}>
              When an answer is wrong, the trace shows which step went wrong: the query the model searched for, the
              passages that came back, or the SQL it ran.
            </p>
            <p style={cssToStyle(NOTE + 'margin-bottom:14px;')}>
              Model calls, rerank calls and decision calls carry their tokens and cost, and the run reports its total tokens and cost.
            </p>
            <DocsLink href={DOCS.agentSearchSteps}>Read the search steps of an agent</DocsLink>
          </div>
          <ShotFrame shot={HERO_SHOT} />
        </div>
      </section>

      {/* ===== SEARCH SETTINGS AND WEBSITE ===== */}
      <section style={cssToStyle(SECTION)}>
        <div style={cssToStyle('display:grid;grid-template-columns:repeat(auto-fit,minmax(min(320px,100%),1fr));gap:clamp(36px,5vw,64px);align-items:start;')}>
          <div id="search">
            <Eyebrow>Search settings</Eyebrow>
            <h2 style={cssToStyle(H2_SMALL)}>Two agents can search one base in different ways.</h2>
            <p style={cssToStyle(LEAD + 'margin-bottom:12px;')}>
              Each agent sets how many passages a search returns. It can add a reranker, and a decision model that rates how
              relevant each passage is and drops the ones below a threshold. Both need your own provider key, because
              the free plan has neither.
            </p>
            <DocsLink href={DOCS.agentRerank}>Rerank and filter an agent’s search results</DocsLink>
          </div>
          <div id="website">
            <Eyebrow>On your website</Eyebrow>
            <h2 style={cssToStyle(H2_SMALL)}>Put the agent on your site as a chat button.</h2>
            <p style={cssToStyle(LEAD + 'margin-bottom:12px;')}>
              Paste one script tag into your pages, and visitors chat with the agent in a widget. A visitor sees their
              own messages and the agent’s answers, never the tool calls or the trace. With live chat on, a visitor who
              asks for a person reaches a teammate in the same widget.
            </p>
            <div style={cssToStyle('display:flex;flex-wrap:wrap;gap:10px 26px;')}>
              <DocsLink href={DOCS.agentEmbed}>Embed an agent on your website</DocsLink>
              <Link to={WEBSITE_ASSISTANT_PATH} style={cssToStyle(LINK)}>
                A website chatbot with no code
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* ===== FAQ ===== */}
      <section id="faq" style={cssToStyle(SECTION)}>
        <Head eyebrow="Questions" title="What developers ask first." />
        <div className="acx-prose" style={cssToStyle('max-width:760px;')}>
          {AGENTS_FAQ.map((item) => (
            <div key={item.question} style={cssToStyle('padding:18px 0;border-bottom:1px solid var(--line-soft);')}>
              <h3 style={cssToStyle('font-size:16px;font-weight:650;letter-spacing:-.01em;margin:0 0 8px;')}>{item.question}</h3>
              <FaqAnswer answer={item.answer} />
            </div>
          ))}
        </div>
      </section>

      <CtaSection
        title={AGENTS.cta.title}
        body={AGENTS.cta.body}
        primary={{ label: 'Build an agent', to: '/signup' }}
        secondary={{ label: 'Read the agent guide', href: DOCS.agentGuide }}
      />
    </MarketingShell>
  );
}
