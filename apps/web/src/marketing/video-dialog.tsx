import { useRef, type CSSProperties, type MouseEvent, type ReactNode } from 'react';
import type { DemoVideo } from './demo-video';
import { cssToStyle } from './marketing-chrome';

/**
 * A link that plays a video in a dialog over the page, so the page spends no space
 * on a player most visitors scroll past.
 *
 * It is a real link to the MP4: before the page's JavaScript runs, or in a browser
 * without `<dialog>`, a click opens the file itself. With JavaScript, the click
 * opens a modal `<dialog>`, which gives Escape-to-close and keeps focus inside it;
 * a click on the dimmed backdrop also closes it, and closing pauses the video.
 *
 * Google lists a video in its video results only when it plays visibly on the page,
 * so a page that plays its video only from here carries no VideoObject for it.
 *
 * @param props.video - The video to play. Must have a URL.
 * @param props.children - The link's content.
 * @param props.className - Class of the link.
 * @param props.style - Style of the link.
 * @returns The link and its dialog.
 */
export function VideoDialogLink({
  video,
  children,
  className,
  style,
}: {
  video: DemoVideo;
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
}): ReactNode {
  const dialog = useRef<HTMLDialogElement>(null);
  const player = useRef<HTMLVideoElement>(null);

  const open = (event: MouseEvent<HTMLAnchorElement>): void => {
    const d = dialog.current;
    if (!d || typeof d.showModal !== 'function') return;
    event.preventDefault();
    d.showModal();
    // A browser that refuses to autoplay leaves the player's own play button.
    player.current?.play()?.catch(() => {});
  };
  const close = (): void => dialog.current?.close();

  return (
    <>
      <a href={video.url} onClick={open} className={className} style={style}>
        {children}
      </a>
      <dialog
        ref={dialog}
        aria-label={video.name}
        className="acx-video-dialog"
        onClose={() => player.current?.pause()}
        onClick={(event) => {
          // The dialog element itself is hit only on the backdrop around the player.
          if (event.target === event.currentTarget) close();
        }}
        style={cssToStyle('width:min(1120px,94vw);max-width:none;max-height:none;margin:auto;padding:0;border:0;background:transparent;overflow:visible;')}
      >
        <div style={cssToStyle('display:flex;justify-content:flex-end;margin-bottom:10px;')}>
          <button
            type="button"
            onClick={close}
            aria-label="Close video"
            style={cssToStyle(
              'display:inline-flex;align-items:center;justify-content:center;width:44px;height:44px;border-radius:999px;border:1px solid rgba(255,255,255,.35);background:rgba(0,0,0,.5);color:#fff;font-size:22px;line-height:1;cursor:pointer;',
            )}
          >
            ×
          </button>
        </div>
        <video
          ref={player}
          controls
          preload="none"
          playsInline
          poster={video.poster}
          style={cssToStyle('display:block;width:100%;aspect-ratio:16/9;background:#000;border-radius:12px;')}
        >
          <source src={video.url} type="video/mp4" />
          <track kind="captions" src={video.captions} srcLang="en" label="English" default />
        </video>
        <p style={cssToStyle('margin:10px 0 0;font-size:14px;color:#e5e7eb;')}>
          {video.name} {video.durationSeconds} s, captions on.
        </p>
      </dialog>
    </>
  );
}
