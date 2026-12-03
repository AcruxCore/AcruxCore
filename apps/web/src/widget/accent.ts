/**
 * Picks the text colour that reads on the embed's accent colour.
 *
 * @param hex - A `#rrggbb` colour.
 * @returns `#ffffff` on a dark colour and `#111111` on a light one (WCAG relative luminance
 *   above 0.5 counts as light). An unparseable value gets white.
 */
export function textOn(hex: string): string {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return '#ffffff';
  const [r, g, b] = [m[1], m[2], m[3]].map((h) => {
    const c = parseInt(h!, 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! > 0.5 ? '#111111' : '#ffffff';
}
