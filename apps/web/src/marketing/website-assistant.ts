/**
 * The website assistant, described once for every public page that shows it.
 *
 * The landing page and `/website-assistant` both render these lists, so the two
 * pages cannot describe the setup, live chat or lead capture differently. Every
 * claim here comes from the shipped product and its three guides ("Add an AI
 * assistant to your website", "Chat live with website visitors" and "Collect leads
 * from a website agent"). A claim the guides do not make does not belong here.
 */

import { type PointIconName } from './point-icons';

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
 * local stack running the free plan, so every value in them came from a real run.
 * The setup steps show an assistant built from acruxcore.com by the website setup.
 *
 * The lead and `live*` shots come from a demo outdoor store's assistant. Each lead
 * is a visitor who chatted in the widget while nobody was Available. The `live*`
 * shots come from one real handover: the visitor asked for a person, the dashboard
 * showed the card, a teammate clicked Take and the two of them wrote to each other
 * while a second visitor's chat waited under Mine. They are crops of 1.5x captures.
 */
export const WEBSITE_SHOTS = {
  widgetLead: {
    src: '/img/website-assistant/widget-lead.png',
    alt: 'The chat widget on an outdoor gear store. A visitor asks about a group discount on tents for a scout troop. The assistant says nobody from the team is available and asks for an email or phone number. The visitor answers that he is Tom Becker from Northside Scouts, tom.becker@example.com, and the assistant says the team will get back to him about the group discount.',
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
    alt: 'The assistant’s Leads tab with six leads from the website, four of them new. Each row has the contact with a Copy button, a name, what the visitor needs, a company where they gave one, when it was saved, a status and links to the conversation and the trace. Tom Becker of Northside Scouts asks about a group discount, Grace Liu of Alpine Rentals about wholesale prices, Daniel Ortiz left a phone number about a boot sole and wants a person, and Priya wants to hear when a pack is back in stock. Two older leads that wanted a person are marked Contacted.',
    width: 2081,
    height: 977,
  },
  leadSettings: {
    src: '/img/website-assistant/collect-leads-settings.png',
    alt: 'The Collect leads settings: the switch is on, Contact is set to Email or phone, and one extra field is labelled Company, which the agent asks for as the visitor’s company name if they mention it.',
    width: 990,
    height: 710,
  },
  liveWaiting: {
    src: '/img/website-assistant/live-widget-waiting.png',
    alt: 'The chat widget on an outdoor gear store. The visitor writes that the zipper on their Ridge 45L pack broke after two trips and asks to talk to someone from the team. The assistant answers that a person from the team will join shortly, and the line Waiting for the team… 0:07 shows below.',
    width: 555,
    height: 840,
  },
  liveCard: {
    src: '/img/website-assistant/live-new-chat-card.png',
    alt: 'The new chat card in the dashboard: Trailhead support, Waiting 0:09, the reason Customer wants to talk about a broken zipper on their Ridge 45L pack, the visitor’s message in quotes, and the buttons Dismiss and Take.',
    width: 512,
    height: 296,
  },
  liveJoined: {
    src: '/img/website-assistant/live-widget-joined.png',
    alt: 'The same chat widget after a teammate took the chat: the line Demo joined the chat, then a message from Demo asking for the order number and saying the pack is under warranty, and the visitor’s answer with the order number.',
    width: 555,
    height: 840,
  },
  liveThread: {
    src: '/img/website-assistant/live-chat-thread.png',
    alt: 'The Live chat page in the dashboard on the Mine tab, holding two chats: one about Scree boot sizes and the open one about the broken zipper. The open chat shows the visitor’s question, the assistant’s reply, Demo joined the chat, then Demo and the visitor agreeing on a new blue pack that ships today with a free return label, with Return to queue and Close chat buttons at the top and a Message the visitor box at the bottom.',
    width: 1542,
    height: 1490,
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

/** Which screen a handover step happens on. */
export type HandoverSide = 'visitor' | 'team';

/** One moment of a live chat handover, with the screen it happens on. */
export interface HandoverStep {
  n: string;
  side: HandoverSide;
  title: string;
  body: string;
  shot: ProductShot;
}

/**
 * One real handover in the order it happened: the visitor asks, a teammate takes
 * the chat, and the teammate answers in the visitor's widget.
 */
export const HANDOVER_STEPS: HandoverStep[] = [
  {
    n: '1',
    side: 'visitor',
    title: 'The visitor asks for a person',
    body: 'The assistant says someone will join, and the widget shows how long the visitor has waited.',
    shot: WEBSITE_SHOTS.liveWaiting,
  },
  {
    n: '2',
    side: 'team',
    title: 'Your team gets a card',
    body: 'Every teammate who is Available sees the reason and the visitor’s message, and hears a sound. One click on Take, and the chat is yours.',
    shot: WEBSITE_SHOTS.liveCard,
  },
  {
    n: '3',
    side: 'visitor',
    title: 'You answer in the same window',
    body: 'The visitor sees your first name and your messages in the widget they already had open. The assistant stays silent until you close the chat.',
    shot: WEBSITE_SHOTS.liveJoined,
  },
];

/** A titled point in a card grid. */
export interface Point {
  title: string;
  body: string;
  /** The line icon above the title; it shows what the point is about. */
  icon: PointIconName;
}

/** What lead capture does, as the lead guide states it. */
export const LEAD_POINTS: Point[] = [
  {
    title: 'You choose what it asks for',
    icon: 'fields',
    body: 'Require an email address, a phone number, or either one. Add up to five fields of your own, such as a company name or a budget, and make each one required or optional.',
  },
  {
    title: 'Your team gets an email',
    icon: 'mail',
    body: 'Owners, admins and editors get an email for each new lead, with the details and a link to it. Each person can turn these emails off.',
  },
  {
    title: 'Every lead in one list',
    icon: 'list',
    body: 'The Leads tab shows each contact, what the visitor needs and whether they asked for a person. Each lead links to the conversation it came from, and you move it from New to Contacted to Closed.',
  },
  {
    title: 'Only details the visitor typed',
    icon: 'shield',
    body: 'A contact is saved only when it appears in the visitor’s own messages, so the model cannot make one up. A visitor who asks twice updates the same lead, and your team gets one email.',
  },
];

/** What live chat does, as the live chat guide states it. */
export const LIVE_CHAT_POINTS: Point[] = [
  {
    title: 'Only when someone is there',
    icon: 'switch',
    body: 'Each teammate has an Available switch. It turns itself off after 30 minutes without activity and when they sign out, so a visitor is never told someone is coming when nobody is.',
  },
  {
    title: 'No model cost while you chat',
    icon: 'no-cost',
    body: 'While a teammate has the chat, the visitor’s messages go to them and start no assistant run, so they cost no model tokens.',
  },
  {
    title: 'Nobody free, and the lead is kept',
    icon: 'inbox',
    body: 'When nobody is Available, or nobody takes the chat within the wait limit you set, the visitor can leave an email or phone number. With Collect leads on, it goes to your Leads tab, and the chat is listed under Missed.',
  },
  {
    title: 'The assistant knows what you said',
    icon: 'conversation',
    body: 'Close the chat, and the assistant answers the visitor’s next message with your conversation in mind. Return to queue puts it back for another teammate.',
  },
];

/** What a visitor and the site owner get from the assistant, beyond leads. */
export const ANSWER_POINTS: Point[] = [
  {
    title: 'Answers from your pages only',
    icon: 'page',
    body: 'The assistant’s instructions tell it to answer only from your website, to say so when your pages do not answer a question, and to keep answers short. You can edit those instructions.',
  },
  {
    title: 'A rating on every answer',
    icon: 'thumb',
    body: 'Each answer has a thumbs-up and a thumbs-down button and an optional comment, so you see which answers visitors found wrong.',
  },
  {
    title: 'Every conversation in your dashboard',
    icon: 'trace',
    body: 'Conversations from your site are labelled Website. Each answer links to a trace that shows which pages the assistant searched and what it found.',
  },
  {
    title: 'A limit on messages per visitor',
    icon: 'timer',
    body: 'Each IP address can send 20 messages an hour by default, and you can change that. The chat runs only on the domains you list.',
  },
];
