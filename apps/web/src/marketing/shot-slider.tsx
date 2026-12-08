import { type ReactNode, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { cssToStyle } from './marketing-chrome';
import { ThemedImage } from './ThemedImage';
import { type ProductShot } from './website-assistant';

/** One screenshot of a {@link ShotSlider}, with the tab that picks it. */
export interface ShotSlide {
  /** Stable id, used in element ids. */
  id: string;
  /** The tab's label. */
  label: string;
  /** One or two sentences under the image: what the screen is for. */
  caption: string;
  shot: ProductShot;
  /** A page that says more about this slide, linked after the caption. */
  link?: { label: string; to: string };
}

/**
 * Screenshots as a slider: one image at a time, with a row of tabs as the controls.
 *
 * The slides advance by themselves every `intervalMs` until a visitor picks one,
 * which stops the rotation for good. Pointer or focus inside pauses it, and reduced
 * motion turns it off. All slides sit in one grid cell, so the frame keeps the
 * height of the tallest image and every image loads as the slider nears the
 * screen, before its turn. The prerender shows the first slide.
 *
 * @param props.slides - The slides, in order. At least one.
 * @param props.label - Accessible name of the tab list, e.g. "Agent page tabs".
 * @param props.idPrefix - Makes the tab and panel ids unique on the page:
 *   `acx-<idPrefix>-tab-<slide id>` and `acx-<idPrefix>-panel-<slide id>`.
 * @param props.intervalMs - Milliseconds each slide is shown. Defaults to 6000.
 * @param props.eagerFirst - Load the first slide's image at once. For a slider on the first screen only.
 * @returns The slider.
 */
export function ShotSlider({
  slides,
  label,
  idPrefix,
  intervalMs = 6000,
  eagerFirst = false,
}: {
  slides: ShotSlide[];
  label: string;
  idPrefix: string;
  intervalMs?: number;
  eagerFirst?: boolean;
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
      <div role="tablist" aria-label={label} style={cssToStyle('display:flex;flex-wrap:wrap;gap:6px;margin-bottom:12px;')}>
        {slides.map((s, i) => (
          <button
            key={s.id}
            role="tab"
            type="button"
            id={`acx-${idPrefix}-tab-${s.id}`}
            aria-selected={i === index}
            aria-controls={`acx-${idPrefix}-panel-${s.id}`}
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
            id={`acx-${idPrefix}-panel-${s.id}`}
            aria-labelledby={`acx-${idPrefix}-tab-${s.id}`}
            aria-hidden={i !== index}
            style={cssToStyle(
              'grid-area:1/1;transition:opacity .35s ease;' + (i === index ? 'opacity:1;' : 'opacity:0;visibility:hidden;'),
            )}
          >
            <ThemedImage shot={s.shot} eager={eagerFirst && i === 0} />
          </div>
        ))}
      </div>
      <p aria-live="polite" style={cssToStyle('font-size:14px;line-height:1.55;color:var(--faint);margin:12px 0 0;min-height:3.1em;text-wrap:pretty;')}>
        {active.caption}
        {active.link ? (
          <>
            {' '}
            <Link to={active.link.to} style={cssToStyle('color:var(--accent);font-weight:600;')}>
              {active.link.label}
            </Link>
          </>
        ) : null}
      </p>
    </div>
  );
}
