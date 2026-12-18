import { answerToPlainText, type FaqItem } from './faq';
import { SUPPORT_EMAIL } from './marketing-chrome';

/**
 * The questions a buyer asks before hiring us to build an agent, answered on
 * `/ai-agent-development` and repeated in that page's `FAQPage` JSON-LD.
 *
 * The answers promise only what the owner agreed to: a reply by email with a
 * plan and an estimate. No price is published, on purpose.
 */
export const AGENT_DEVELOPMENT_FAQ: FaqItem[] = [
  {
    question: 'What does a custom AI agent development service include?',
    answer: [
      [
        'We design the agent with you, build it, test it against your own questions, and put it in production. That covers the knowledge base, the tools that call your systems, the prompts, and the evaluation that tells you when an answer gets worse.',
      ],
    ],
  },
  {
    question: 'How much does custom AI agent development cost?',
    answer: [
      [
        `The cost depends on the scope: the number of tools, the data the agent must search, and how you will evaluate it. Email ${SUPPORT_EMAIL} with a description, and we reply with an estimate for a first milestone.`,
      ],
    ],
  },
  {
    question: 'Do I have to use AcruxCore to run the agent?',
    answer: [
      [
        'We build on AcruxCore because it gives every agent tracing, versioned prompts and evaluation from the first day. You can run the agent on acruxcore.com, or self-host the platform, which is open source under the Apache License 2.0.',
      ],
    ],
  },
  {
    question: 'Can you build a voice or phone agent?',
    answer: [
      [
        'Yes. We build phone and WhatsApp voice agents on Telnyx, ElevenLabs and the Meta WhatsApp Business platform. The AcruxCore chat widget has no voice channel today, so we build the voice part as a separate service.',
      ],
    ],
  },
  {
    question: 'Can the agent hand a conversation to my team?',
    answer: [
      [
        'Yes. An agent on your website can hand a visitor to a teammate for a live chat in the same widget, and it collects contact details when nobody is free. ',
        { text: 'How live chat works', to: '/website-assistant#live-chat' },
        '.',
      ],
    ],
  },
];

/**
 * The page's `FAQPage` JSON-LD, built from {@link AGENT_DEVELOPMENT_FAQ} so the
 * visible answers and the structured data cannot drift apart.
 *
 * @returns The payload, stringified for `<script type="application/ld+json">`.
 */
export function agentDevelopmentFaqStructuredData(): string {
  return JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: AGENT_DEVELOPMENT_FAQ.map((item) => ({
      '@type': 'Question',
      name: item.question,
      acceptedAnswer: { '@type': 'Answer', text: answerToPlainText(item.answer) },
    })),
  });
}
