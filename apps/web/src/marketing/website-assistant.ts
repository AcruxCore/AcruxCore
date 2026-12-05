/**
 * The website assistant, described once for every public page that shows it.
 *
 * The landing page and `/website-assistant` both render these lists, so the two
 * pages cannot describe the setup or lead capture differently. Every claim here
 * comes from the shipped product and its two guides ("Add an AI assistant to your
 * website" and "Collect leads from a website agent"). A claim the guides do not
 * make does not belong here.
 */

/** Router path of the website assistant page. */
export const WEBSITE_ASSISTANT_PATH = '/website-assistant';

/**
 * A real product screenshot, cropped from a 1.5x capture of the dashboard.
 * Width and height are the file's true pixels, so the browser reserves the box
 * before the image loads and the page does not shift.
 */
export interface ProductShot {
  src: string;
  /** The same screen in the dark theme, when one was captured. Same pixel size as `src`. */
  darkSrc?: string;
  /** What the image shows, for a reader who cannot see it. */
  alt: string;
  width: number;
  height: number;
}

/**
 * The screenshots under `public/img/website-assistant/`. They were taken on a
 * local stack running the free plan, with an assistant built from acruxcore.com
 * by the website setup, so every value in them came from a real run.
 */
export const WEBSITE_SHOTS = {
  widgetLead: {
    src: '/img/website-assistant/widget-lead.png',
    alt: 'The chat widget on a website. The assistant offers to pass the visitor’s contact details to the team. The visitor answers that she is Sara from Acme Cycling and gives sara.khan@example.com, and the assistant says someone from the team will reach out to her at that address.',
    width: 555,
    height: 840,
  },
  stepAddress: {
    src: '/img/website-assistant/step-address.png',
    alt: 'Step 1 of the setup: the Website address box with acruxcore.com typed in, and the Create my assistant button.',
    width: 1190,
    height: 460,
  },
  stepPagesRead: {
    src: '/img/website-assistant/step-pages-read.png',
    alt: 'Step 2 of the setup: Done: 19 pages ready. One page could not be read, and a button tries the assistant on the same page.',
    width: 1190,
    height: 290,
  },
  leadsTab: {
    src: '/img/website-assistant/leads-tab.png',
    alt: 'The assistant’s Leads tab with one new lead: sara.khan@example.com with a Copy button, the name Sara, what she needs with a Wants a person badge, Acme Cycling in the Company column, saved just now from the website, the status New, and links to the conversation and the trace.',
    width: 1592,
    height: 470,
  },
  leadSettings: {
    src: '/img/website-assistant/collect-leads-settings.png',
    alt: 'The Collect leads settings: the switch is on, Contact is set to Email or phone, and one extra field is labelled Company, which the agent asks for as the visitor’s company name if they mention it.',
    width: 990,
    height: 710,
  },
} satisfies Record<string, ProductShot>;

/** One step of the setup, with a screenshot or the code the step produces. */
export interface SetupStep {
  n: string;
  title: string;
  body: string;
  shot?: ProductShot;
  code?: string;
}

/** The three setup steps, in the order the dashboard shows them. */
export const SETUP_STEPS: SetupStep[] = [
  {
    n: '1',
    title: 'Give us your website’s address',
    body: 'Type your home page, such as example.com. AcruxCore finds your sitemap, the list of pages that most website builders publish for search engines.',
    shot: WEBSITE_SHOTS.stepAddress,
  },
  {
    n: '2',
    title: 'It reads your pages',
    body: 'The assistant can answer from each page as soon as it is read, and you can try it in the dashboard while the rest are added. Your site is read again every week.',
    shot: WEBSITE_SHOTS.stepPagesRead,
  },
  {
    n: '3',
    title: 'Paste one line into your site',
    body: 'Paste the script tag before </body>. The setup shows where that is in WordPress, Shopify, Wix, Squarespace and Webflow, and the chat button appears in the bottom-right corner.',
    code: '<script src="https://acruxcore.com/widget.js" data-agent="emb_…" async></script>',
  },
];

/** A titled point in a card grid. */
export interface Point {
  title: string;
  body: string;
}

/** What lead capture does, as the lead guide states it. */
export const LEAD_POINTS: Point[] = [
  {
    title: 'You choose what it asks for',
    body: 'Require an email address, a phone number, or either one. Add up to five fields of your own, such as a company name or a budget, and make each one required or optional.',
  },
  {
    title: 'Your team gets an email',
    body: 'Owners, admins and editors get an email for each new lead, with the details and a link to it. Each person can turn these emails off.',
  },
  {
    title: 'Every lead in one list',
    body: 'The Leads tab shows each contact, what the visitor needs and whether they asked for a person. Each lead links to the conversation it came from, and you move it from New to Contacted to Closed.',
  },
  {
    title: 'Only details the visitor typed',
    body: 'A contact is saved only when it appears in the visitor’s own messages, so the model cannot make one up. A visitor who asks twice updates the same lead, and your team gets one email.',
  },
];

/** What a visitor and the site owner get from the assistant, beyond leads. */
export const ANSWER_POINTS: Point[] = [
  {
    title: 'Answers from your pages only',
    body: 'The assistant’s instructions tell it to answer only from your website, to say so when your pages do not answer a question, and to keep answers short. You can edit those instructions.',
  },
  {
    title: 'A rating on every answer',
    body: 'Each answer has a thumbs-up and a thumbs-down button and an optional comment, so you see which answers visitors found wrong.',
  },
  {
    title: 'Every conversation in your dashboard',
    body: 'Conversations from your site are labelled Website. Each answer links to a trace that shows which pages the assistant searched and what it found.',
  },
  {
    title: 'A limit on messages per visitor',
    body: 'Each IP address can send 20 messages an hour by default, and you can change that. The chat runs only on the domains you list.',
  },
];
