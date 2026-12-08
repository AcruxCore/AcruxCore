import type { ProductShot } from './website-assistant';

/**
 * The home page's own screenshots, each in a light and a dark file.
 *
 * Both files of a pair were captured from one open page: the light one first,
 * then the dark one after the dashboard's theme toggle was clicked, with no
 * reload in between. That is what keeps every number in a pair identical. They
 * are cut from a 1040px-wide window at double density, so the spans stay
 * readable when the image is shown at half the width of the page.
 */

/**
 * The hero screenshot: the trace detail page, cut to the trace itself so the
 * spans stay readable at half the width of the page.
 *
 * It is the trace of one answer of the Help desk agent that the docs tutorial
 * "Build a help-desk agent" sets up, with two HTTP tools bound to its prompt.
 */
export const HERO_SHOT: ProductShot = {
  src: '/img/home/hero-trace.png',
  darkSrc: '/img/home/hero-trace-dark.png',
  alt: 'The trace of one agent answer, with nine spans. A model call of 2.21 seconds starts three tools: a SQL query over the orders table, a search of the policy documents, and a convert_currency call. The search has three spans of its own, for the embedding, the rerank and the decision model. A second model call of 2.06 seconds writes the answer. Below the spans, one piece of feedback is labelled correct.',
  width: 1616,
  height: 1540,
};

/**
 * The agent builder, shown in the agent section: the Settings tab of the same
 * Help desk agent, cut above its Knowledge cards. The Tools list on the right
 * holds one row for each thing the section names: two HTTP tools, lead
 * capture, a document search and a SQL query.
 */
export const AGENT_BUILDER_SHOT: ProductShot = {
  src: '/img/home/agent-builder.png',
  darkSrc: '/img/home/agent-builder-dark.png',
  alt: 'The agent builder for an agent named Help desk. On the left are its name, its prompt at the production alias, the gpt-4.1 model and a limit of 8 steps. On the right, the Tools list has five rows: two HTTP tools named get_weather and convert_currency, the built-in capture_lead, a search over the policy documents and a SQL query over the orders table.',
  width: 1616,
  height: 1236,
};

/**
 * The Knowledge page of the marketing team: the talhaanwar.com website the home
 * video reads, a table queried with SQL, and policy documents.
 */
export const KNOWLEDGE_SHOT: ProductShot = {
  src: '/img/home/knowledge-list.png',
  darkSrc: '/img/home/knowledge-list-dark.png',
  alt: 'The Knowledge page with three knowledge bases. talhaanwar.com website holds 9 documents in 120 chunks read from the site. Help desk orders is a table of every web-shop order, queried with SQL. Help desk policies holds 4 documents on returns, shipping, warranty and product care.',
  width: 2016,
  height: 1230,
};
