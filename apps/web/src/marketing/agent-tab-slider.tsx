import { type ReactNode } from 'react';
import { ShotSlider, type ShotSlide } from './shot-slider';

/** One tab of the agent page in the dashboard, as a slide. Its label is the tab's own name. */
export type AgentTabSlide = ShotSlide;

/** Every slide's files are 2016 x 1230: a 1240px window at double density, cut to the agent page. */
const SIZE = { width: 2016, height: 1230 };

/**
 * The four tabs of the Help desk agent's page, captured on a local stack from the
 * team the docs tutorial sets up. The runs and leads came from real runs: three
 * through the dashboard and three website chats that left contact details.
 */
export const AGENT_TAB_SLIDES: AgentTabSlide[] = [
  {
    id: 'settings',
    label: 'Settings',
    caption: 'The prompt and its alias, the model, the step limit, and the tools the agent can call.',
    shot: {
      src: '/img/features/agent-tab-settings.png',
      darkSrc: '/img/features/agent-tab-settings-dark.png',
      alt: 'The Settings tab of an agent named Help desk: the help-desk prompt at the production alias, the gpt-4.1 model and a limit of 8 steps. Its Tools list has two HTTP tools, the built-in capture_lead, a search over the policy documents and a SQL query over the orders table.',
      ...SIZE,
    },
  },
  {
    id: 'runs',
    label: 'Runs',
    caption: 'Every run, from the dashboard, the API or the website widget, with its steps, tokens, cost and trace.',
    shot: {
      src: '/img/features/agent-tab-runs.png',
      darkSrc: '/img/features/agent-tab-runs-dark.png',
      alt: 'The Runs tab of the Help desk agent: a table of runs with the message, the source (dashboard or widget), the number of steps, tokens, cost and a link to each trace.',
      ...SIZE,
    },
  },
  {
    id: 'leads',
    label: 'Leads',
    caption: 'The contact details a website visitor left, with what they need and the order they asked about.',
    shot: {
      src: '/img/features/agent-tab-leads.png',
      darkSrc: '/img/features/agent-tab-leads-dark.png',
      alt: 'The Leads tab of the Help desk agent: three leads from the website, each with an email address, a name, what the visitor needs, an order number and the status New.',
      ...SIZE,
    },
  },
  {
    id: 'embed',
    label: 'Embed on website',
    caption: 'The script tag for your pages, the domains the chat may load on, and a daily spending cap.',
    shot: {
      src: '/img/features/agent-tab-embed.png',
      darkSrc: '/img/features/agent-tab-embed-dark.png',
      alt: 'The Embed on website tab of the Help desk agent: the widget is on for shop.example.com, with a title and a greeting, and the script tag to paste before the closing body tag. Spent today is $0.02 of a $5.00 daily cap.',
      ...SIZE,
    },
  },
];

/**
 * The agent page's tabs as a slider, with the dashboard's own tab names as the
 * controls. See {@link ShotSlider} for how it rotates and pauses.
 *
 * @param props.slides - The slides, in the dashboard's tab order. At least one.
 * @param props.intervalMs - Milliseconds each slide is shown. Defaults to 6000.
 * @returns The slider.
 */
export function AgentTabSlider({
  slides = AGENT_TAB_SLIDES,
  intervalMs = 6000,
}: {
  slides?: AgentTabSlide[];
  intervalMs?: number;
}): ReactNode {
  return <ShotSlider slides={slides} label="Agent page tabs" idPrefix="agent" intervalMs={intervalMs} />;
}
