import { AGENT_TAB_SLIDES } from './agent-tab-slider';
import { ROUND_TRIP_SLIDES } from './platform-round-trip';
import type { ShotSlide } from './shot-slider';
import type { ProductShot } from './website-assistant';

// Not in home-shots.ts: features.tsx imports that file, and the round-trip slides
// import the feature list, so the hero slides there would close an import cycle.

/** A round-trip screenshot from `/platform`, by its slide id. */
function roundTripShot(id: string): ProductShot {
  const slide = ROUND_TRIP_SLIDES.find((s) => s.id === id);
  if (!slide) throw new Error(`No round-trip slide "${id}"`);
  return slide.shot;
}

/** An agent page tab screenshot from the agents page slider, by its slide id. */
function agentTabShot(id: string): ProductShot {
  const slide = AGENT_TAB_SLIDES.find((s) => s.id === id);
  if (!slide) throw new Error(`No agent tab slide "${id}"`);
  return slide.shot;
}

/**
 * The ticket-router prompt's Diff tab, v1 against v2: production points at v2 and
 * staging at v1, and v2 adds four lines that set the priority from the type of issue.
 * Cut from the same 1008 x 615 window as the other hero slides.
 */
const PROMPT_DIFF_SHOT: ProductShot = {
  src: '/img/home/hero-prompt-diff.png',
  darkSrc: '/img/home/hero-prompt-diff-dark.png',
  alt: 'The ticket-router prompt in AcruxCore, with the production alias on v2 and staging on v1. Its Diff tab compares v1 with v2: v2 adds four lines, which set the category and priority from the type of issue and not the customer’s tone, make feature requests P2 and billing issues P1.',
  width: 2016,
  height: 1230,
};

/**
 * The hero: one part at a time, cycling: prompts, tracing, agents and the audit
 * trail. Every file is 2016 x 1230, so the frame keeps one size while the slides change.
 */
export const HERO_SLIDES: ShotSlide[] = [
  {
    id: 'prompts',
    label: 'Prompts',
    caption: 'Every prompt change is a version. An alias such as production names the live one, and moving it changes your app with no deploy.',
    shot: PROMPT_DIFF_SHOT,
  },
  {
    id: 'trace',
    label: 'Tracing',
    caption: 'One agent answer as one trace: two model calls, a SQL query, an HTTP tool, and a document search with its rerank and decision steps.',
    shot: roundTripShot('trace'),
  },
  {
    id: 'agents',
    label: 'Agents',
    caption: 'An agent is a prompt at an alias, a model, a step limit and the tools it may call: HTTP tools, lead capture, document search and SQL.',
    shot: agentTabShot('settings'),
  },
  {
    id: 'audit',
    label: 'Audit trail',
    caption: 'Every change your team makes is recorded with who made it and when, such as a prompt version committed and an alias promoted.',
    shot: roundTripShot('audit'),
  },
];
