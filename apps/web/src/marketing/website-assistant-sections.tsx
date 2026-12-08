import { type ReactNode } from 'react';
import { cssToStyle } from './marketing-chrome';
import { type HandoverStep, type Point, type ProductShot, type SetupStep } from './website-assistant';
import { type DemoVideo } from './demo-video';
import { ThemedImage } from './ThemedImage';
import { PointIcon } from './point-icons';

/**
 * A product screenshot in a bordered frame. A screenshot with a dark file
 * follows the site theme (see {@link ThemedImage}).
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
      <ThemedImage shot={shot} eager={eager} />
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
        'list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fit,minmax(min(300px,100%),1fr));gap:18px;align-items:stretch;',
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

/** Where each side of a handover happens, as the frame's label says it. */
const SIDE_LABEL: Record<HandoverStep['side'], string> = {
  visitor: 'On your website',
  team: 'In your dashboard',
};

/**
 * One live chat handover as a row of real screens, in the order it happened.
 *
 * Each step is labelled with the screen it happens on, because the point of the
 * feature is that one conversation crosses from the visitor's widget to the team's
 * dashboard and back. On wide screens a rule joins the step numbers, so the row
 * reads left to right as one sequence; on phones the steps stack and the rule goes.
 * The dashboard step sits on a tinted panel, centred against the two taller widget
 * frames, so the moment a teammate clicks Take is the middle of the row.
 *
 * @param props.steps - The steps, in order. Each needs a screenshot.
 * @returns The ordered sequence.
 */
export function HandoverSequence({ steps }: { steps: HandoverStep[] }): ReactNode {
  return (
    <ol className="acx-handover" style={cssToStyle('list-style:none;margin:0;padding:0;')}>
      {steps.map((step, i) => {
        const team = step.side === 'team';
        return (
          <li key={step.n} className="acx-handover-step" style={cssToStyle('display:flex;flex-direction:column;min-width:0;')}>
            <div style={cssToStyle('display:flex;align-items:center;gap:10px;margin-bottom:14px;')}>
              <span
                aria-hidden="true"
                style={cssToStyle(
                  'height:30px;width:30px;flex:none;display:inline-flex;align-items:center;justify-content:center;border-radius:999px;background:var(--accent);color:var(--accent-ink);font-family:var(--mono);font-size:14px;font-weight:700;',
                )}
              >
                {step.n}
              </span>
              <span style={cssToStyle('font-size:13.5px;font-weight:600;color:var(--muted);white-space:nowrap;')}>
                {SIDE_LABEL[step.side]}
              </span>
              {i < steps.length - 1 ? <span aria-hidden="true" className="acx-handover-rule" /> : null}
            </div>
            <h3 style={cssToStyle('font-size:16.5px;font-weight:650;letter-spacing:-.01em;margin:0 0 6px;')}>{step.title}</h3>
            <p style={cssToStyle('font-size:14.5px;line-height:1.6;color:var(--muted);margin:0 0 18px;text-wrap:pretty;max-width:46ch;')}>
              {step.body}
            </p>
            {/* The two widget frames line up on their bottom edge, whatever the length
                of the text above them; the dashboard card is centred between them. */}
            <div style={cssToStyle(`flex:1;display:flex;align-items:${team ? 'center' : 'flex-end'};`)}>
              {team ? (
                <div
                  style={cssToStyle(
                    'width:100%;padding:clamp(18px,3vw,28px);border-radius:14px;background:color-mix(in oklch, var(--accent) 8%, var(--bg));border:1px solid color-mix(in oklch, var(--accent) 28%, var(--line));',
                  )}
                >
                  <div style={cssToStyle('max-width:360px;margin:0 auto;')}>
                    <ShotFrame shot={step.shot} />
                  </div>
                </div>
              ) : (
                <div style={cssToStyle('width:100%;max-width:330px;')}>
                  <ShotFrame shot={step.shot} />
                </div>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * Titled points as one panel split into cells, each with an icon. The icon sits
 * above the title from 640px and beside the text on phones. Hairlines between the
 * cells come from the panel's background showing through a 1px grid gap, so they
 * stay right at every column count (see `.acx-points`).
 *
 * @param props.points - The points to show; four fill a row on wide screens.
 * @returns The panel.
 */
export function PointGrid({ points }: { points: Point[] }): ReactNode {
  return (
    <ul className="acx-points">
      {points.map((p) => (
        <li key={p.title} className="acx-point">
          <span className="acx-point-icon">
            <PointIcon name={p.icon} size={23} />
          </span>
          <div style={cssToStyle('min-width:0;')}>
            <h3 style={cssToStyle('font-size:16.5px;line-height:1.3;font-weight:650;letter-spacing:-.012em;margin:0 0 8px;')}>
              {p.title}
            </h3>
            <p style={cssToStyle('font-size:14.5px;line-height:1.6;color:var(--muted);margin:0;text-wrap:pretty;')}>
              {p.body}
            </p>
          </div>
        </li>
      ))}
    </ul>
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
