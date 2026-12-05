import { type ReactNode } from 'react';
import { cssToStyle } from './marketing-chrome';
import { type Point, type ProductShot, type SetupStep } from './website-assistant';
import { type DemoVideo } from './demo-video';

/**
 * A product screenshot in a bordered frame.
 *
 * The width and height attributes are the file's own pixels, so the browser
 * reserves the right box before the file arrives. `lazy` is for every image
 * below the first screen; the hero image passes `eager` so it is not delayed.
 *
 * @param props.shot - The screenshot to show.
 * @param props.eager - Load the image at once rather than when it scrolls into view.
 * @returns The framed image.
 */
export function ShotFrame({ shot, eager = false }: { shot: ProductShot; eager?: boolean }): ReactNode {
  return (
    <div
      style={cssToStyle(
        'border:1px solid var(--line);border-radius:12px;overflow:hidden;background:var(--surface);box-shadow:0 18px 40px -24px rgba(0,0,0,.35);',
      )}
    >
      <img
        src={shot.src}
        alt={shot.alt}
        width={shot.width}
        height={shot.height}
        loading={eager ? 'eager' : 'lazy'}
        decoding="async"
        style={cssToStyle('display:block;width:100%;height:auto;')}
      />
    </div>
  );
}

/**
 * The three setup steps as numbered cards, each with its screenshot or the code it
 * produces.
 *
 * @param props.steps - The steps, in order.
 * @returns The step grid.
 */
export function SetupStepsGrid({ steps }: { steps: SetupStep[] }): ReactNode {
  return (
    <ol
      style={cssToStyle(
        'list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fit,minmax(min(300px,100%),1fr));gap:18px;align-items:start;',
      )}
    >
      {steps.map((step) => (
        <li
          key={step.n}
          style={cssToStyle(
            'border:1px solid var(--line);background:var(--surface);border-radius:12px;padding:22px 20px;display:flex;flex-direction:column;gap:12px;min-width:0;',
          )}
        >
          <div style={cssToStyle('display:flex;align-items:center;gap:12px;')}>
            <span
              aria-hidden="true"
              style={cssToStyle(
                'height:30px;width:30px;flex:none;display:inline-flex;align-items:center;justify-content:center;border-radius:8px;background:var(--accent);color:var(--accent-ink);font-family:var(--mono);font-size:14px;font-weight:700;',
              )}
            >
              {step.n}
            </span>
            <h3 style={cssToStyle('font-size:16.5px;font-weight:650;letter-spacing:-.01em;margin:0;')}>{step.title}</h3>
          </div>
          <p style={cssToStyle('font-size:14.5px;line-height:1.6;color:var(--muted);margin:0;text-wrap:pretty;')}>
            {step.body}
          </p>
          {step.shot ? <ShotFrame shot={step.shot} /> : null}
          {step.code ? (
            <code
              style={cssToStyle(
                'display:block;font-family:var(--mono);font-size:12.5px;line-height:1.55;color:var(--accent);background:var(--bg);border:1px solid var(--line-soft);border-radius:8px;padding:12px 14px;white-space:pre-wrap;word-break:break-all;',
              )}
            >
              {step.code}
            </code>
          ) : null}
        </li>
      ))}
    </ol>
  );
}

/**
 * Titled points as a card grid.
 *
 * @param props.points - The cards to show.
 * @param props.min - The narrowest a card may get before the grid wraps, in px.
 * @returns The card grid.
 */
export function PointGrid({ points, min = 240 }: { points: Point[]; min?: number }): ReactNode {
  return (
    <div
      style={cssToStyle(
        `display:grid;grid-template-columns:repeat(auto-fit,minmax(min(${min}px,100%),1fr));gap:14px;`,
      )}
    >
      {points.map((p) => (
        <div
          key={p.title}
          style={cssToStyle(
            'border:1px solid var(--line);background:var(--surface);border-radius:11px;padding:18px 18px 19px;',
          )}
        >
          <h3 style={cssToStyle('font-size:15px;font-weight:650;letter-spacing:-.01em;margin:0 0 7px;')}>{p.title}</h3>
          <p style={cssToStyle('font-size:14px;line-height:1.58;color:var(--muted);margin:0;text-wrap:pretty;')}>
            {p.body}
          </p>
        </div>
      ))}
    </div>
  );
}

/**
 * A click-to-play video with captions on, in the same shape as the landing page's
 * intro video: native `<video>`, `preload="none"`, and the captions as a sidecar file.
 *
 * @param props.video - The video to show.
 * @returns The player, or `null` while the video has no URL yet.
 */
export function VideoFigure({ video }: { video: DemoVideo }): ReactNode {
  if (!video.url) return null;
  return (
    <figure style={cssToStyle('margin:0;')}>
      <div
        style={cssToStyle(
          'border:1px solid var(--line);border-radius:14px;overflow:hidden;background:#000;box-shadow:0 24px 60px rgba(0,0,0,.28);',
        )}
      >
        <video
          controls
          preload="none"
          playsInline
          poster={video.poster}
          style={cssToStyle('display:block;width:100%;aspect-ratio:16/9;background:#000;')}
        >
          <source src={video.url} type="video/mp4" />
          <track kind="captions" src={video.captions} srcLang="en" label="English" default />
          Your browser cannot play this video. <a href={video.url}>Download it instead</a>.
        </video>
      </div>
      <figcaption style={cssToStyle('margin-top:12px;font-size:13.5px;color:var(--muted);')}>
        {video.name} {video.durationSeconds} s, captions on.
      </figcaption>
    </figure>
  );
}
