import { type ReactNode } from 'react';
import { cssToStyle } from './marketing-chrome';

/** What {@link ThemedImage} needs to know about a screenshot. */
export interface ThemedImageSource {
  /** The light-theme file, and the only file when there is no dark one. */
  src: string;
  /** The same screen in the dark theme. Must have the same pixel size as `src`. */
  darkSrc?: string;
  /** What the image shows, for a reader who cannot see it. */
  alt: string;
  width: number;
  height: number;
}

/**
 * A screenshot that follows the site theme.
 *
 * With a `darkSrc`, both files are in the HTML and the scoped CSS shows the one
 * that matches `data-theme` on the root (`.acx-shot-light` / `.acx-shot-dark`
 * in `MARKETING_CSS`). The choice is made in CSS, not in React state, for two
 * reasons: the prerendered page is right before any script runs, and switching
 * the theme needs no re-render. The hidden file costs nothing: it is always
 * `loading="lazy"`, and a browser does not fetch a lazy image that has no box.
 *
 * Do not put `display` in `css`. An inline `display` would beat the two classes
 * and show both files at once.
 *
 * @param props.shot - The screenshot, with or without a dark file.
 * @param props.eager - Load the visible file at once. For an image on the first screen only.
 * @param props.css - Extra inline CSS for the image, without a `display` declaration.
 * @returns One `<img>`, or two when the screenshot has a dark file.
 */
export function ThemedImage({
  shot,
  eager = false,
  css = '',
}: {
  shot: ThemedImageSource;
  eager?: boolean;
  css?: string;
}): ReactNode {
  const style = cssToStyle(`width:100%;height:auto;${css}`);
  const size = { width: shot.width, height: shot.height };

  if (!shot.darkSrc) {
    return (
      <img className="acx-shot" src={shot.src} alt={shot.alt} {...size} loading={eager ? 'eager' : 'lazy'} decoding="async" style={style} />
    );
  }
  return (
    <>
      {/* Light is the default theme, so only the light file may load eagerly. */}
      <img className="acx-shot-light" src={shot.src} alt={shot.alt} {...size} loading={eager ? 'eager' : 'lazy'} decoding="async" style={style} />
      <img className="acx-shot-dark" src={shot.darkSrc} alt={shot.alt} {...size} loading="lazy" decoding="async" style={style} />
    </>
  );
}
