import { type ReactNode } from 'react';

/** The icons a {@link Point} can carry, one per thing a point is about. */
export type PointIconName =
  | 'switch'
  | 'no-cost'
  | 'inbox'
  | 'conversation'
  | 'fields'
  | 'mail'
  | 'list'
  | 'shield'
  | 'page'
  | 'thumb'
  | 'trace'
  | 'timer';

/** Each icon's strokes, drawn on a 24 x 24 grid. */
const PATHS: Record<PointIconName, ReactNode> = {
  switch: (
    <>
      <rect x="2.5" y="7" width="19" height="10" rx="5" />
      <circle cx="16.5" cy="12" r="2.6" />
    </>
  ),
  'no-cost': (
    <>
      <ellipse cx="12" cy="6.5" rx="7" ry="3" />
      <path d="M5 6.5v5c0 1.66 3.13 3 7 3s7-1.34 7-3v-5" />
      <path d="M5 11.5v5c0 1.66 3.13 3 7 3s7-1.34 7-3v-5" />
      <path d="M3 3l18 18" />
    </>
  ),
  inbox: (
    <>
      <path d="M3 13h5l1.5 2.5h5L16 13h5" />
      <path d="M5.6 5h12.8L21 13v5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18v-5z" />
    </>
  ),
  conversation: (
    <>
      <path d="M4 4h10.5A1.5 1.5 0 0 1 16 5.5v6a1.5 1.5 0 0 1-1.5 1.5H9l-4 3v-3H4a1.5 1.5 0 0 1-1.5-1.5v-6A1.5 1.5 0 0 1 4 4z" />
      <path d="M19 9h.5A1.5 1.5 0 0 1 21 10.5v6a1.5 1.5 0 0 1-1.5 1.5H19v3l-4-3h-3.5" />
    </>
  ),
  fields: (
    <>
      <rect x="3" y="4" width="18" height="6" rx="1.5" />
      <rect x="3" y="14" width="18" height="6" rx="1.5" />
      <path d="M6.5 7h5M6.5 17h3" />
    </>
  ),
  mail: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="m3.5 6.5 8.5 6.5 8.5-6.5" />
    </>
  ),
  list: (
    <>
      <path d="M9 6h11M9 12h11M9 18h11" />
      <circle cx="4.5" cy="6" r="1" />
      <circle cx="4.5" cy="12" r="1" />
      <circle cx="4.5" cy="18" r="1" />
    </>
  ),
  shield: (
    <>
      <path d="M12 3 4.5 6v5.5c0 4.6 3.2 8.2 7.5 9.5 4.3-1.3 7.5-4.9 7.5-9.5V6z" />
      <path d="m9 12 2.2 2.2L15.5 10" />
    </>
  ),
  page: (
    <>
      <path d="M14 3H6.5A1.5 1.5 0 0 0 5 4.5v15A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V8z" />
      <path d="M14 3v5h5M8.5 13h7M8.5 17h5" />
    </>
  ),
  thumb: (
    <>
      <path d="M7 10v10.5H4.5A1.5 1.5 0 0 1 3 19v-7.5A1.5 1.5 0 0 1 4.5 10z" />
      <path d="M7 10l3.6-6.4A2.4 2.4 0 0 1 14 5.7V9h4.9a2 2 0 0 1 2 2.3l-1.2 7.5a2 2 0 0 1-2 1.7H7" />
    </>
  ),
  trace: <path d="M3 12h4l3-8 4 16 3-8h4" />,
  timer: (
    <>
      <circle cx="12" cy="13.5" r="7.5" />
      <path d="M12 9.5v4l2.5 2.5M9.5 2.5h5" />
    </>
  ),
};

/**
 * A point's icon, as a line drawing in the current text colour. It is decorative:
 * the point's title says the same thing, so screen readers skip it.
 *
 * @param props.name - Which icon to draw.
 * @param props.size - Its width and height, in px.
 * @returns The icon.
 */
export function PointIcon({ name, size = 20 }: { name: PointIconName; size?: number }): ReactNode {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {PATHS[name]}
    </svg>
  );
}
