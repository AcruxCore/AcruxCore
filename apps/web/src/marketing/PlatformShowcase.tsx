import { useState, type KeyboardEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { FeatureSlug } from './features';
import { cssToStyle, Ic } from './marketing-chrome';
import { PLATFORM_PARTS } from './platform-parts';
import { ThemedImage } from './ThemedImage';

/**
 * The seven parts of the platform as tabs, each with its real screenshot.
 *
 * It replaces a grid of text cards: a visitor who is weighing AcruxCore against
 * another LLMOps tool wants to see the product, and a card shows only a name
 * and a sentence. The first part renders on the server, so the prerendered
 * page carries one screenshot and its text without any JavaScript.
 *
 * @returns The tab list and the panel of the selected part.
 */
export function PlatformShowcase(): ReactNode {
  const [active, setActive] = useState<FeatureSlug>(PLATFORM_PARTS[0].slug);
  const part = PLATFORM_PARTS.find((p) => p.slug === active) ?? PLATFORM_PARTS[0];

  /** Arrow keys move between tabs, as the ARIA tabs pattern expects. */
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const step = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const index = PLATFORM_PARTS.findIndex((p) => p.slug === active);
    const next = PLATFORM_PARTS[(index + step + PLATFORM_PARTS.length) % PLATFORM_PARTS.length];
    setActive(next.slug);
    document.getElementById(`acx-part-tab-${next.slug}`)?.focus();
  };

  return (
    <div className="acx-showcase">
      <div role="tablist" aria-label="Parts of the platform" className="acx-showcase-tabs" onKeyDown={onKeyDown}>
        {PLATFORM_PARTS.map((p) => {
          const on = p.slug === active;
          return (
            <button
              key={p.slug}
              type="button"
              role="tab"
              id={`acx-part-tab-${p.slug}`}
              aria-selected={on}
              aria-controls="acx-part-panel"
              tabIndex={on ? 0 : -1}
              onClick={() => setActive(p.slug)}
              className="acx-showcase-tab"
              style={cssToStyle(
                `display:flex;align-items:center;gap:12px;min-height:48px;padding:0 14px;border-radius:8px;font-family:inherit;font-size:15.5px;font-weight:600;cursor:pointer;text-align:left;white-space:nowrap;border:1px solid ${
                  on ? 'var(--line)' : 'transparent'
                };background:${on ? 'var(--surface)' : 'transparent'};color:${on ? 'var(--ink)' : 'var(--muted)'};`,
              )}
            >
              <span aria-hidden="true" style={cssToStyle(`display:inline-flex;color:${on ? 'var(--accent)' : 'var(--faint)'};`)}>
                {p.icon}
              </span>
              {p.name}
            </button>
          );
        })}
      </div>

      <div id="acx-part-panel" role="tabpanel" aria-labelledby={`acx-part-tab-${part.slug}`} style={cssToStyle('min-width:0;')}>
        <figure style={cssToStyle('margin:0;')}>
          <div
            style={cssToStyle(
              'border:1px solid var(--line);border-radius:12px;overflow:hidden;background:var(--surface);box-shadow:0 24px 60px -30px rgba(0,0,0,.45);',
            )}
          >
            <ThemedImage key={part.slug} shot={part.shot} css="aspect-ratio:16/10;object-fit:cover;object-position:top left;" />
          </div>
          <figcaption style={cssToStyle('margin-top:16px;display:flex;flex-wrap:wrap;gap:10px 28px;align-items:flex-start;justify-content:space-between;')}>
            <p style={cssToStyle('margin:0;flex:1 1 380px;font-size:15.5px;line-height:1.6;color:var(--muted);text-wrap:pretty;')}>
              {part.summary}
            </p>
            <Link
              to={`/features/${part.slug}`}
              style={cssToStyle('display:inline-flex;align-items:center;gap:6px;min-height:44px;font-size:15px;font-weight:600;color:var(--accent);white-space:nowrap;')}
            >
              {/* Lower-case the first letter only, and not in an acronym: "MCP server" stays as it is. */}
              More about {part.name.replace(/^[A-Z](?![A-Z])/, (c) => c.toLowerCase())}
              <Ic size={14} sw={2.2}>
                <path d="m9 6 6 6-6 6" />
              </Ic>
            </Link>
          </figcaption>
        </figure>
      </div>
    </div>
  );
}
