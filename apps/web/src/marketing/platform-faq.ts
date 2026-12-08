import { answerToPlainText, type FaqItem } from './faq';
import { DOCS } from './marketing-chrome';
import { WEBSITE_ASSISTANT_PATH } from './website-assistant';

/**
 * The questions a team asks before it adopts the platform, answered on `/platform`
 * and repeated in that page's `FAQPage` JSON-LD.
 *
 * Each answer states the product as it is today, from the site FAQ, the quickstart
 * and the feature pages. A claim those do not make does not belong here.
 */
export const PLATFORM_FAQ: FaqItem[] = [
  {
    question: 'Do I have to send my LLM calls through the gateway?',
    answer: [
      [
        'No. You can call your model provider directly with your own key and still use AcruxCore for prompt versions and tracing. If your app already uses OpenTelemetry, it can ',
        { text: 'send its traces to the OTLP endpoint', href: DOCS.otelHelper },
        '. Caching, budgets, virtual keys and automatic fallbacks work only on calls that go through the gateway.',
      ],
    ],
  },
  {
    question: 'How does a prompt change reach my app without a deploy?',
    answer: [
      [
        'Your app asks for a prompt by its name and an alias, such as production. Promoting a version moves the alias, and the next render returns that version. The SDKs cache a render for 60 seconds by default, so an SDK caller gets the new version within that window. A gateway call that names the prompt renders it on the server and has no client cache. See ',
        { text: 'version a prompt', href: DOCS.versionPrompt },
        '.',
      ],
    ],
  },
  {
    question: 'How do I test a prompt change before it goes live?',
    answer: [
      [
        'Score prompt versions and models against a dataset, or let the optimizer write rewrites and rank them, as in the demo. A dataset can come from feedback on real traces or from examples you add. A judge model grades each answer against the feedback comments, or against your own judge prompt. See ',
        { text: 'evaluate a prompt', href: DOCS.evaluatePrompt },
        ' and ',
        { text: 'improve a prompt from feedback', href: DOCS.improveFromFeedback },
        '.',
      ],
    ],
  },
  {
    question: 'How do agents and the website chat use the platform?',
    answer: [
      [
        'An agent runs on the platform. It runs a versioned prompt and calls tools from the tool catalog, and each answer it gives is one trace you can open step by step. The chat on a website is an agent too: one script tag puts any agent on your site as a chat widget. See ',
        { text: 'agents', to: '/features/agents' },
        '. The ',
        { text: 'website assistant', to: WEBSITE_ASSISTANT_PATH },
        ' builds that agent and its chat from your website’s pages, with no code.',
      ],
    ],
  },
  {
    question: 'I don’t write code. Can I still use AcruxCore?',
    answer: [
      [
        'Yes, with the ',
        { text: 'website assistant', to: WEBSITE_ASSISTANT_PATH },
        '. Give it your website’s address, and it builds a chat for your site that answers your visitors from your pages. It runs on free models we provide, so you need no API key, and you paste one script tag into your pages to add it.',
      ],
    ],
  },
  {
    question: 'Can I move my prompts from Langfuse?',
    answer: [
      [
        'Yes. The ',
        { text: 'Langfuse migration guide', href: DOCS.migrateFromLangfuse },
        ' copies your prompts with every version and label. To compare the platforms first, read the ',
        { text: 'comparison matrix', to: '/compare' },
        '.',
      ],
    ],
  },
  {
    question: 'Is AcruxCore free?',
    answer: [
      [
        'Hosted AcruxCore is free to use, with no credit card at sign-up. You can start on models we provide, with limits, or connect your own provider key to remove them. AcruxCore does not mark up model tokens. See ',
        { text: 'pricing', to: '/pricing' },
        '.',
      ],
    ],
  },
  {
    question: 'Can I self-host AcruxCore?',
    answer: [
      [
        'Yes. AcruxCore is open source under Apache 2.0. ',
        { text: 'docker compose up', href: DOCS.selfHost },
        ' runs the same Docker images the hosted platform runs.',
      ],
    ],
  },
];

/**
 * The `FAQPage` JSON-LD for `/platform`, built from the same list the page renders,
 * so the two cannot disagree.
 *
 * @returns A JSON string for an `application/ld+json` script tag.
 */
export function platformFaqStructuredData(): string {
  return JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: PLATFORM_FAQ.map((item) => ({
      '@type': 'Question',
      name: item.question,
      acceptedAnswer: { '@type': 'Answer', text: answerToPlainText(item.answer) },
    })),
  });
}
