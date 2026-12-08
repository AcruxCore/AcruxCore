import { type ReactNode, useEffect, useState } from 'react';
import { cssToStyle } from './marketing-chrome';
import { ThemedImage } from './ThemedImage';
import { type ProductShot } from './website-assistant';

/** One tab of the agent page in the dashboard, as a slide. */
export interface AgentTabSlide {
  /** Stable id, used in element ids. */
  id: string;
  /** The tab's own label in the dashboard. */
  label: string;
  /** One sentence under the image: what the tab is for. */
  caption: string;
  shot: ProductShot;
}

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
 * The agent page's tabs as a slider: one screenshot at a time, with the dashboard's
 * own tab names as the controls.
 *
 * The slides advance by themselves every `intervalMs` until a visitor picks one,
 * which stops the rotation for good. Pointer or focus inside pauses it, and reduced
 * motion turns it off. All slides sit in one grid cell, so the frame keeps its
 * height and every image loads as the section nears the screen, before its turn.
 * The prerender shows the first slide.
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
  const [index, setIndex] = useState(0);
  const [pinned, setPinned] = useState(false);
  const [held, setHeld] = useState(false);

  useEffect(() => {
    if (pinned || held || slides.length < 2) return undefined;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return undefined;
    const timer = window.setInterval(() => setIndex((i) => (i + 1) % slides.length), intervalMs);
    return () => window.clearInterval(timer);
  }, [pinned, held, intervalMs, slides.length]);

  const active = slides[index] ?? slides[0];

  return (
    <div
      style={cssToStyle('min-width:0;')}
      onMouseEnter={() => setHeld(true)}
      onMouseLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      <div role="tablist" aria-label="Agent page tabs" style={cssToStyle('display:flex;flex-wrap:wrap;gap:6px;margin-bottom:12px;')}>
        {slides.map((s, i) => (
          <button
            key={s.id}
            role="tab"
            type="button"
            id={`acx-agent-tab-${s.id}`}
            aria-selected={i === index}
            aria-controls={`acx-agent-panel-${s.id}`}
            onClick={() => {
              setPinned(true);
              setIndex(i);
            }}
            className="acx-hover-border"
            style={cssToStyle(
              'display:inline-flex;align-items:center;min-height:32px;padding:0 13px;border-radius:999px;font-size:13.5px;font-weight:600;cursor:pointer;transition:color .15s,border-color .15s,background .15s;' +
                (i === index
                  ? 'color:var(--accent);border:1px solid var(--accent);background:var(--surface);'
                  : 'color:var(--muted);border:1px solid var(--line);background:transparent;'),
            )}
          >
            {s.label}
          </button>
        ))}
      </div>
      <div
        style={cssToStyle(
          'display:grid;border:1px solid var(--line);border-radius:12px;overflow:hidden;background:var(--surface);box-shadow:0 18px 40px -24px rgba(0,0,0,.35);',
        )}
      >
        {slides.map((s, i) => (
          <div
            key={s.id}
            role="tabpanel"
            id={`acx-agent-panel-${s.id}`}
            aria-labelledby={`acx-agent-tab-${s.id}`}
            aria-hidden={i !== index}
            style={cssToStyle(
              'grid-area:1/1;transition:opacity .35s ease;' + (i === index ? 'opacity:1;' : 'opacity:0;visibility:hidden;'),
            )}
          >
            <ThemedImage shot={s.shot} />
          </div>
        ))}
      </div>
      <p aria-live="polite" style={cssToStyle('font-size:14px;line-height:1.55;color:var(--faint);margin:12px 0 0;min-height:3.1em;text-wrap:pretty;')}>
        {active.caption}
      </p>
    </div>
  );
}
