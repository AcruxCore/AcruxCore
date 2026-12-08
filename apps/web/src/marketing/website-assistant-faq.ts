import { answerToPlainText, type FaqItem } from './faq';
import { DOCS } from './marketing-chrome';
import { FREE_PLAN_PUBLIC_DEFAULTS as FREE } from './free-plan-defaults';

/**
 * The questions a site owner asks before adding the assistant, answered on
 * `/website-assistant` and repeated in that page's `FAQPage` JSON-LD.
 *
 * Each answer states the product as it is today, from the website guides. The free
 * limits come from {@link FREE}, which a test keeps equal to the API's defaults.
 */
export const WEBSITE_ASSISTANT_FAQ: FaqItem[] = [
  {
    question: 'Do I need an API key or a credit card?',
    answer: [
      [
        `No. The assistant runs on models we provide, within the free plan: ${FREE.answersPerMonth} answers a month and ${FREE.websitePages} website pages. What you run on your own provider key has no limits.`,
      ],
    ],
  },
  {
    question: 'Which website builders does it work with?',
    answer: [
      [
        'Any site where you can add a script tag before </body>. The setup shows where to paste it in WordPress, Shopify, Wix, Squarespace and Webflow.',
      ],
    ],
  },
  {
    question: 'What does the assistant answer from?',
    answer: [
      [
        'From the pages of your website. Its instructions tell it to answer only from your site and to say so when your pages do not answer a question. You can edit those instructions, and you can add documents and spreadsheets for it to search too.',
      ],
    ],
  },
  {
    question: 'Which pages can it not read?',
    answer: [
      [
        'The crawler does not run JavaScript. A page with fewer than 50 words of main text is marked Needs text, and you can send its text through the API. ',
        { text: 'How the crawler reads a site', href: DOCS.agentWebsite },
        '.',
      ],
    ],
  },
  {
    question: 'Can someone from my team chat with a visitor?',
    answer: [
      [
        'Yes. Turn on Live chat with your team in the assistant’s settings, and switch yourself to Available in the dashboard. When a visitor asks for a person, you get a card with a Take button, and you answer in the visitor’s chat window while the assistant stays silent. If nobody takes the chat within the wait limit, the visitor can leave an email or phone number instead. ',
        { text: 'Live chat guide', href: DOCS.liveChat },
        '.',
      ],
    ],
  },
  {
    question: 'Does AcruxCore email my visitors?',
    answer: [
      [
        'No. AcruxCore never emails or messages a visitor, so nobody can use your chat to send mail to someone else. Your team answers in the live chat, or replies from its own email or phone.',
      ],
    ],
  },
  {
    question: 'Can leads go to my CRM?',
    answer: [
      [
        'The Leads tab and the email to your team are built in. To send leads to a CRM or a chat channel instead, give the assistant an HTTP tool that posts to your webhook. ',
        { text: 'Lead capture guide', href: DOCS.agentLeads },
        '.',
      ],
    ],
  },
  {
    question: 'What happens when the free answers run out?',
    answer: [
      [
        'The chat on your site says it is unavailable until the next month, and nothing already read is removed. Owners and admins get an email at 80% and at 100% of the month’s answers.',
      ],
    ],
  },
  {
    question: 'How do I remove the limits?',
    answer: [
      [
        'Click End limited quota in the dashboard and connect your own OpenRouter key. One click moves your assistants and knowledge bases to that key, and nothing is indexed again. OpenRouter then bills you for what the assistant uses, and AcruxCore sets no limit on answers or pages.',
      ],
    ],
  },
  {
    question: 'How is the website assistant connected to agents?',
    answer: [
      [
        'The website assistant is an agent that the setup builds for you, with your pages in a knowledge base and the chat widget turned on. It is listed on the Agents page with every other agent. There you can give it documents, spreadsheets and HTTP tools, and read the trace of each answer. Once it runs on your own provider key, your own code can run it through the API too. ',
        { text: 'What an agent can do', to: '/features/agents' },
        '.',
      ],
    ],
  },
  {
    question: 'Can I host it myself?',
    answer: [
      [
        'Yes. AcruxCore is open source under the Apache License 2.0, and the website assistant is part of the same code. A self-hosted server sets its own limits.',
      ],
    ],
  },
];

/**
 * The `FAQPage` JSON-LD for `/website-assistant`, built from the same list the page
 * renders, so the two cannot disagree.
 *
 * @returns A JSON string for an `application/ld+json` script tag.
 */
export function websiteAssistantFaqStructuredData(): string {
  return JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: WEBSITE_ASSISTANT_FAQ.map((item) => ({
      '@type': 'Question',
      name: item.question,
      acceptedAnswer: { '@type': 'Answer', text: answerToPlainText(item.answer) },
    })),
  });
}
