import { answerToPlainText, type FaqItem } from './faq';
import { DOCS } from './marketing-chrome';
import { WEBSITE_ASSISTANT_PATH } from './website-assistant';

/**
 * The questions a developer asks before building an agent, answered on
 * `/features/agents` and repeated in that page's `FAQPage` JSON-LD.
 *
 * Each answer states the product as it is today, from the agent guides and the
 * `agents` entry in `features.tsx`. A claim those do not make does not belong here.
 */
export const AGENTS_FAQ: FaqItem[] = [
  {
    question: 'What can an agent call?',
    answer: [
      [
        'HTTP tools from your tool catalog, plus one tool for each knowledge base you attach: a search tool for a documents base and a SQL tool for a tables base. A tool your own app runs, through the SDK, cannot be called by an agent, because the agent runs on AcruxCore. ',
        { text: 'Put that code behind an HTTP endpoint', href: DOCS.agentBackend },
        ', then commit a new version of the same tool that calls the endpoint.',
      ],
    ],
  },
  {
    question: 'How is an agent different from a RAG chatbot?',
    answer: [
      [
        'A RAG chatbot searches your documents once and answers from the passages it finds. An agent decides which tools to call, and can call several before it answers. It can search your documents, run a SELECT over a spreadsheet to count or sum rows, and call an HTTP tool such as a currency converter, all for one question.',
      ],
    ],
  },
  {
    question: 'Can I run an agent from my own code on the free plan?',
    answer: [
      [
        'No. On the free plan’s models, an agent answers in the dashboard and in the website widget. To run it from your own code, connect your own provider key and move the agent to a chat model that runs on that key. ',
        { text: 'Move everything to your key', href: DOCS.moveToOwnKey },
        ' shows the one click that does it.',
      ],
    ],
  },
  {
    question: 'How many steps can one answer take?',
    answer: [
      [
        'Each agent has a Max steps setting, 8 by default. It is the most model calls one message may take. The agent stops when the model answers or when it reaches that limit.',
      ],
    ],
  },
  {
    question: 'How do I find out why an answer was wrong?',
    answer: [
      [
        'Open the run’s trace. Each search, SQL query and tool call is a span, with its arguments and what came back, so you can see whether the model searched for the wrong thing, got the wrong passages or ran the wrong SQL. ',
        { text: 'Read the search steps of an agent', href: DOCS.agentSearchSteps },
        '.',
      ],
    ],
  },
  {
    question: 'How are agents and the website assistant connected?',
    answer: [
      [
        'The website assistant is an agent. ',
        { text: 'Its setup', to: WEBSITE_ASSISTANT_PATH },
        ' reads your website, puts the pages in a knowledge base and makes an agent that answers from them, with the chat widget for your site. That agent is on the Agents page with the others, so you can add documents, spreadsheets and HTTP tools to it there. Any agent you build can go on your website too: turn on its Embed on website tab and paste one script tag into your pages. A visitor sees their own messages and the agent’s answers, never the tool calls or the trace.',
      ],
    ],
  },
  {
    question: 'Can I self-host AcruxCore?',
    answer: [
      [
        'Yes. AcruxCore is open source, under Apache 2.0. Agents and knowledge bases need Postgres with the pgvector extension, which the ',
        { text: 'Docker setup', href: DOCS.selfHost },
        ' includes.',
      ],
    ],
  },
];

/**
 * The `FAQPage` JSON-LD for `/features/agents`, built from the same list the page
 * renders, so the two cannot disagree.
 *
 * @returns A JSON string for an `application/ld+json` script tag.
 */
export function agentsFaqStructuredData(): string {
  return JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: AGENTS_FAQ.map((item) => ({
      '@type': 'Question',
      name: item.question,
      acceptedAnswer: { '@type': 'Answer', text: answerToPlainText(item.answer) },
    })),
  });
}
