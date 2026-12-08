import { API_BASE_URL, type CodeVariant } from './marketing-chrome';
import { PLATFORM_PARTS } from './platform-parts';
import { type ShotSlide } from './shot-slider';
import { type ProductShot } from './website-assistant';

/**
 * Every round-trip file is 2016 x 1230: a 1240px dashboard window at double density,
 * cut to the main area, the same size as the agent page slides.
 */
const SIZE = { width: 2016, height: 1230 };

/**
 * The hero: the ticket-router prompt's Diff tab, from v1 to v2, with production on v2.
 *
 * The screenshots on `/platform` come from a local stack. The prompt, feedback, scores,
 * promotion and audit rows come from one real pass through the demo video's story: a
 * support app sorted three tickets through the gateway, two came back with the wrong
 * priority, a thumbs-down on each became a dataset, and the optimizer's top rewrite was
 * promoted to production as v2.
 */
export const PLATFORM_HERO_SHOT: ProductShot = {
  src: '/img/platform/platform-prompt-diff.png',
  darkSrc: '/img/platform/platform-prompt-diff-dark.png',
  alt: 'The ticket-router prompt in AcruxCore, with the production alias on v2 and staging on v1. Its Diff tab compares v1 with v2: v2 adds four lines, which set the priority from the type of issue and not the customer’s tone, make feature requests P2 and billing issues P1.',
  // A narrower window than the slides, so the text reads at the hero's size.
  width: 1560,
  height: 1240,
};

/** The round trip from one wrong answer to a promoted fix, one screen per step. */
export const ROUND_TRIP_SLIDES: ShotSlide[] = [
  {
    id: 'trace',
    label: 'Trace',
    caption: 'Every call is a trace. In an agent’s answer, each model call, tool call, search and rerank is a span, with its time, and the trace adds up the tokens and the cost. A thumbs-down on a trace records what the right answer was.',
    shot: {
      src: '/img/platform/round-trip-trace.png',
      darkSrc: '/img/platform/round-trip-trace-dark.png',
      alt: 'The trace of one answer from an agent named Help desk: 9 spans, 2,751 tokens and $0.00716. Under the agent span, a gpt-4.1 model call is followed by a SQL query over the orders, a search of the policies for shipping time to Sweden with its embedding, rerank and decision steps, and a convert_currency tool call. A second gpt-4.1 call writes the answer.',
      ...SIZE,
    },
  },
  {
    id: 'feedback',
    label: 'Feedback',
    caption: 'The Feedback page lists every rating on the team. Select the wrong answers and click Improve from feedback.',
    shot: {
      src: '/img/platform/round-trip-feedback.png',
      darkSrc: '/img/platform/round-trip-feedback-dark.png',
      alt: 'The Feedback page. A summary by prompt version shows ticket-router v1 with two ratings, both down. Below it, two thumbs-down rows about the wrong priority are selected, and a bar offers Improve from feedback and Create dataset.',
      ...SIZE,
    },
  },
  {
    id: 'scored',
    label: 'Scores',
    caption: 'AcruxCore makes a dataset from the feedback and writes rewrites of the prompt. A judge model scores each rewrite and the live version on every example, against the comments.',
    shot: {
      src: '/img/platform/round-trip-scored.png',
      darkSrc: '/img/platform/round-trip-scored-dark.png',
      alt: 'One cell of the run report, open in a side panel: candidate-A on gpt-4.1-mini scores 100.0 on the billing ticket. The panel shows the comment it was graded against, the ticket it was given, its output of billing and P1, and the judge’s reasoning, with a Promote to production button at the top.',
      ...SIZE,
    },
  },
  {
    id: 'promote',
    label: 'Promote',
    caption: 'The promote dialog shows the rewrite next to the live version, with the judge’s reasons. Promoting moves the production alias to the rewrite, so your app needs no deploy.',
    shot: {
      src: '/img/platform/round-trip-promote.png',
      darkSrc: '/img/platform/round-trip-promote-dark.png',
      alt: 'The Promote candidate-A dialog: the optimizer’s rationale, the live v1 system message, and beside it the proposed one, which says billing issues always have priority P1 and feature requests always have priority P2, whatever the customer’s tone. Cancel and Promote buttons sit at the bottom.',
      ...SIZE,
    },
  },
  {
    id: 'audit',
    label: 'Audit trail',
    caption: 'The audit trail records who moved the alias, from which version to which, and when.',
    shot: {
      src: '/img/platform/round-trip-audit.png',
      darkSrc: '/img/platform/round-trip-audit-dark.png',
      alt: 'The audit trail, newest first: Alias promoted, production from v1 to v2; Version committed, v2; Dataset created, misrouted-tickets; then the virtual key, version 1 and the ticket-router prompt being created. Each row names the member who made the change.',
      ...SIZE,
    },
  },
];

/**
 * The seven parts as slides: each part's own feature-page screenshot and summary, with
 * a link to its page. Built from `PLATFORM_PARTS`, so a renamed part or a new
 * screenshot changes here too.
 */
export const PART_SLIDES: ShotSlide[] = PLATFORM_PARTS.map((part) => ({
  id: part.slug,
  label: part.name,
  caption: part.summary,
  shot: part.shot,
  // Lower-case the first letter only, and not in an acronym: "MCP server" stays as it is.
  link: { label: `Explore ${part.name.replace(/^[A-Z](?![A-Z])/, (c) => c.toLowerCase())}`, to: `/features/${part.slug}` },
}));

const kw = (s: string): string => `<span style="color:var(--varhi);">${s}</span>`;
const st = (s: string): string => `<span style="color:var(--str);">${s}</span>`;
const fn = (s: string): string => `<span style="color:var(--accent);">${s}</span>`;
const cm = (s: string): string => `<span style="color:var(--faint);">${s}</span>`;

const CODE_TS = `${kw('import')} AcruxCore ${kw('from')} ${st("'@acruxcoreai/sdk'")};

${kw('const')} hub = ${kw('new')} ${fn('AcruxCore')}();

${cm('// the version the production alias points to')}
${kw('const')} { messages } = ${kw('await')} hub.prompts.${fn('render')}(
  ${st("'ticket-router'")}, ${st("'production'")}, { ticket },
);

${cm('// routed, priced and recorded as a trace')}
${kw('const')} { content } = ${kw('await')} hub.gateway.${fn('chat')}({
  model: ${st("'gpt-4.1-mini'")}, messages,
});`;

const CODE_PY = `${kw('from')} acruxcore ${kw('import')} ${fn('AcruxCore')}

${kw('async with')} ${fn('AcruxCore')}() ${kw('as')} hub:
    ${cm('# the version the production alias points to')}
    rendered = ${kw('await')} hub.prompts.${fn('render')}(
        ${st('"ticket-router"')}, ${st('"production"')}, {${st('"ticket"')}: ticket},
    )

    ${cm('# routed, priced and recorded as a trace')}
    reply = ${kw('await')} hub.gateway.${fn('chat')}(
        ${st('"gpt-4.1-mini"')}, rendered.messages,
    )`;

const CODE_CURL = `${cm('# the gateway renders the prompt on the server')}
${fn('curl')} -X POST ${API_BASE_URL}/gateway/chat/completions \\
  -H ${st('"Authorization: Bearer $ACRUXCORE_API_KEY"')} \\
  -H ${st('"Content-Type: application/json"')} \\
  -d ${st(`'{
    "model": "gpt-4.1-mini",
    "prompt": {
      "name": "ticket-router",
      "alias": "production",
      "variables": { "ticket": "I was charged twice." }
    }
  }'`)}`;

/** The demo app's one call, in the three forms the quickstart teaches. */
export const PLATFORM_CODE: CodeVariant[] = [
  { id: 'ts', filename: 'sort-ticket.ts', label: 'TS', lang: 'TypeScript', html: CODE_TS },
  { id: 'py', filename: 'sort_ticket.py', label: 'PY', lang: 'Python', html: CODE_PY },
  { id: 'curl', filename: 'sort-ticket.sh', label: 'CURL', lang: 'curl', html: CODE_CURL },
];
