import { type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { MarketingShell, ContentHeader } from '../MarketingShell';
import { GITHUB_URL, SUPPORT_EMAIL } from '../marketing-chrome';
import { FaqAnswer } from '../faq';
import { AGENT_DEVELOPMENT_FAQ } from '../agent-development-faq';

/** `<title>` of the page; the prerender manifest uses the same string. */
export const AGENT_DEVELOPMENT_TITLE = 'Custom AI Agent Development Services | AcruxCore';

/** The founder's own page for the same service, on his personal site. */
const FOUNDER_URL = 'https://talhaanwar.com/ai-agent-developer/';

const MAILTO = `mailto:${SUPPORT_EMAIL}?subject=Custom%20agent%20project`;

/**
 * The services page: we build an agent for a business, on AcruxCore. It targets
 * buyers searching for an AI agent development company or service, so it
 * speaks about the work and the outcome, and links the product pages for the
 * detail rather than repeating them.
 *
 * @returns The rendered page.
 */
export function AgentDevelopmentPage(): ReactNode {
  return (
    <MarketingShell>
      <ContentHeader
        eyebrow="Agent development"
        docTitle="Custom AI Agent Development Services | AcruxCore"
        title="Custom AI agent development services"
        lead="We design, build and run AI agents for your business: chat and voice agents, RAG over your documents, and tools that call your systems. Every agent runs on AcruxCore, so you can see each decision it makes."
      />
      <div className="acx-prose">
        <h2>What we build</h2>
        <ul>
          <li>
            <strong>Website and support agents.</strong> They answer from your pages and documents,
            hand a visitor to your team for a live chat, and collect leads.{' '}
            <Link to="/website-assistant">The website assistant</Link>.
          </li>
          <li>
            <strong>Agents that act.</strong> HTTP tools call your APIs, and read-only SQL answers
            questions over your CSV and Excel tables.
          </li>
          <li>
            <strong>Custom RAG.</strong> Search over your documents, website and tables, with
            embedding, rerank and decision steps that you can read in each trace.{' '}
            <Link to="/features/agents">What an agent can do</Link>.
          </li>
          <li>
            <strong>Voice and phone agents.</strong> Phone and WhatsApp agents on Telnyx, ElevenLabs
            and the Meta WhatsApp Business platform.
          </li>
        </ul>

        <h2>Why we build on AcruxCore</h2>
        <ul>
          <li>
            <strong>Every answer is a trace.</strong> Each run shows a span for every model call,
            search, rerank, decision, SQL query and tool call, so a wrong answer has a cause you can
            find. <Link to="/features/tracing">Tracing</Link>.
          </li>
          <li>
            <strong>Prompts change without a deploy.</strong> Prompts are versioned, and you move a
            production alias to a new version. <Link to="/features/prompts">Prompt management</Link>.
          </li>
          <li>
            <strong>Changes are tested.</strong> Offline experiments run against datasets, and
            online rules score live traffic. <Link to="/features/evaluation">Evaluation</Link>.
          </li>
          <li>
            <strong>No lock-in.</strong> The platform is open source under the{' '}
            <a href={GITHUB_URL} target="_blank" rel="noreferrer">
              Apache License 2.0
            </a>
            , so you can self-host the agent and its data.
          </li>
        </ul>

        <h2>Who builds it</h2>
        <p>
          Talha Anwar, the engineer who built AcruxCore, builds every agent. He has 6 years in
          production ML and leads the agent system behind 30+ enterprise deployments, which includes
          a phone and WhatsApp voice agent.{' '}
          <a href={FOUNDER_URL} target="_blank" rel="noreferrer">
            His work as an AI agent developer
          </a>
          .
        </p>

        <h2>How to start</h2>
        <p>
          Email <a href={MAILTO}>{SUPPORT_EMAIL}</a> with what the agent must do, and which data and
          tools it can use. We reply with a plan and an estimate for a first milestone. You can also
          ask the assistant in the corner of this page.
        </p>

        <h2>Questions</h2>
        {AGENT_DEVELOPMENT_FAQ.map((item) => (
          <section key={item.question}>
            <h3>{item.question}</h3>
            <FaqAnswer answer={item.answer} />
          </section>
        ))}
      </div>
    </MarketingShell>
  );
}
