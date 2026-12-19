import { type ReactNode } from 'react';
import { cssToStyle } from './marketing-chrome';
import type { CompetitorSlug } from './comparisons';

/** Every platform on `/best-open-source-llmops-platforms`, AcruxCore included. */
export type PlatformSlug = CompetitorSlug | 'acruxcore';

/**
 * One filter chip: a need a reader may have, and the platforms that meet it.
 *
 * Each `matches` entry restates a sentence of the page's decision points (which
 * in turn restate `comparisons.tsx`); a chip must never claim more than they do.
 * The value is a short qualifier shown beside the platform's name when the chip
 * is on (`'Enterprise plan'`), or `''` when the match needs none.
 */
export interface Need {
  id: string;
  label: string;
  matches: Partial<Record<PlatformSlug, string>>;
}

/**
 * The chips above the platform cards. Generally useful needs come first; the two
 * that only AcruxCore meets come last, so the picker does not open as our pitch.
 * Gateways still in beta (Langfuse, Opik) are left out of the gateway chip.
 */
export const NEEDS: Need[] = [
  { id: 'gateway', label: 'Gateway in the request path', matches: { helicone: '', mlflow: '', acruxcore: '' } },
  { id: 'jinja', label: 'Jinja2 if/for in prompts', matches: { mlflow: '', agenta: '', acruxcore: '' } },
  { id: 'org', label: 'Organization above projects', matches: { langfuse: '', laminar: '', agenta: '' } },
  {
    id: 'optimizer',
    label: 'Prompt optimizer',
    matches: { opik: 'SDK only', mlflow: 'SDK only', acruxcore: 'UI and SDK' },
  },
  {
    id: 'apache',
    label: 'Apache 2.0 throughout',
    matches: { opik: '', helicone: '', mlflow: '', laminar: '', acruxcore: '' },
  },
  {
    id: 'audit',
    label: 'Audit log',
    matches: { langfuse: 'Enterprise plan', agenta: 'Enterprise plan', acruxcore: 'no paid plan' },
  },
  { id: 'tools', label: 'Versioned tools the gateway runs', matches: { acruxcore: '' } },
];

/**
 * The platforms that meet every selected need.
 *
 * @param selected - Need ids that are switched on; unknown ids are ignored.
 * @returns `null` when nothing is selected (no filter, every platform shows),
 *   otherwise the slugs that appear in every selected need's `matches`, which
 *   may be empty.
 */
export function matchingPlatforms(selected: readonly string[]): Set<PlatformSlug> | null {
  const needs = NEEDS.filter((need) => selected.includes(need.id));
  if (needs.length === 0) return null;
  const [first, ...rest] = needs;
  const slugs = Object.keys(first.matches) as PlatformSlug[];
  return new Set(slugs.filter((slug) => rest.every((need) => slug in need.matches)));
}

/**
 * The qualifiers of the selected needs for one platform, e.g. `"Enterprise plan"`.
 *
 * @returns The non-empty qualifiers joined with ", ", or `''` when there are none.
 */
function qualifiers(slug: PlatformSlug, selected: readonly string[]): string {
  return NEEDS.filter((need) => selected.includes(need.id))
    .map((need) => need.matches[slug])
    .filter(Boolean)
    .join(', ');
}

const chipStyle = (on: boolean): string =>
  `font:inherit;font-size:13px;font-weight:550;padding:7px 13px;border-radius:999px;cursor:pointer;` +
  `border:1px solid ${on ? 'var(--accent)' : 'var(--line-soft)'};` +
  `background:${on ? 'color-mix(in oklch, var(--accent) 14%, transparent)' : 'transparent'};` +
  `color:${on ? 'var(--accent)' : 'var(--muted)'};`;

/**
 * The chip row and its live status line. Stateless: the page owns `selected`,
 * because the same selection also fades the cards below.
 *
 * Every card stays in the DOM whatever is selected, so the prerendered page a
 * crawler reads is the full comparison; the chips only change emphasis.
 *
 * @param platforms - Every platform, in display order, for the status line.
 * @param onToggle - Called with a need id when its chip is pressed.
 * @param onClear - Called when "Clear" is pressed.
 */
export function NeedPicker({
  platforms,
  selected,
  onToggle,
  onClear,
}: {
  platforms: { slug: PlatformSlug; name: string }[];
  selected: readonly string[];
  onToggle: (id: string) => void;
  onClear: () => void;
}): ReactNode {
  const matches = matchingPlatforms(selected);
  let status: ReactNode;
  if (!matches) {
    status = 'Pick what you need. Platforms that do not have it fade out.';
  } else if (matches.size === 0) {
    status = 'No platform here has all of these. Remove one to see the closest match.';
  } else {
    const names = platforms
      .filter((p) => matches.has(p.slug))
      .map((p) => {
        const note = qualifiers(p.slug, selected);
        return note ? `${p.name} (${note})` : p.name;
      });
    status = `${matches.size} of ${platforms.length} match: ${names.join(', ')}.`;
  }

  return (
    <div style={cssToStyle('margin:0 0 24px;')}>
      <div role="group" aria-label="Filter platforms by what you need" style={cssToStyle('display:flex;flex-wrap:wrap;gap:8px;')}>
        {NEEDS.map((need) => {
          const on = selected.includes(need.id);
          return (
            <button
              key={need.id}
              type="button"
              aria-pressed={on}
              onClick={() => onToggle(need.id)}
              style={cssToStyle(chipStyle(on))}
            >
              {need.label}
            </button>
          );
        })}
        {selected.length > 0 ? (
          <button
            type="button"
            onClick={onClear}
            style={cssToStyle('font:inherit;font-size:13px;padding:7px 10px;border:0;background:none;color:var(--faint);cursor:pointer;text-decoration:underline;')}
          >
            Clear
          </button>
        ) : null}
      </div>
      <p aria-live="polite" style={cssToStyle('margin:12px 0 0;font-size:13.5px;color:var(--muted);')}>
        {status}
      </p>
    </div>
  );
}
