import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { loadTurnstile, type TurnstileApi } from './load-turnstile';

/** What a parent can do to the widget once it is on screen. */
export interface TurnstileHandle {
  /**
   * Asks Cloudflare for a fresh token. Call after every submit that used one:
   * a token is accepted once, so a retry with the old one always fails.
   */
  reset(): void;
}

interface Props {
  /** The public site key, from `GET /auth/capabilities`. */
  siteKey: string;
  /** Shown in Cloudflare's analytics, so sign-up and reset challenges read apart. */
  action: 'signup' | 'password-reset';
  /** Called with a token once the check passes, and with null when it expires or fails. */
  onToken(token: string | null): void;
}

/**
 * Cloudflare Turnstile's challenge. Usually it passes on its own, with no puzzle;
 * the parent holds the token and sends it as `x-captcha-response`.
 */
export const TurnstileWidget = forwardRef<TurnstileHandle, Props>(function TurnstileWidget(
  { siteKey, action, onToken },
  ref,
) {
  const container = useRef<HTMLDivElement>(null);
  const widget = useRef<{ api: TurnstileApi; id: string } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Read through a ref, so a parent passing a new arrow function each render
  // does not tear down and re-render the challenge.
  const onTokenRef = useRef(onToken);
  onTokenRef.current = onToken;

  useImperativeHandle(ref, () => ({
    reset() {
      onTokenRef.current(null);
      if (widget.current) widget.current.api.reset(widget.current.id);
    },
  }));

  useEffect(() => {
    let cancelled = false;
    loadTurnstile()
      .then((api) => {
        if (cancelled || !container.current) return;
        const id = api.render(container.current, {
          sitekey: siteKey,
          action,
          theme: 'auto',
          size: 'flexible',
          callback: (token) => onTokenRef.current(token),
          'expired-callback': () => onTokenRef.current(null),
          'error-callback': () => onTokenRef.current(null),
        });
        widget.current = { api, id };
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : 'Could not load the security check.');
      });
    return () => {
      cancelled = true;
      if (widget.current) widget.current.api.remove(widget.current.id);
      widget.current = null;
    };
  }, [siteKey, action]);

  return (
    <div>
      <div ref={container} data-testid="turnstile" />
      {loadError && (
        <p className="text-[12.5px] text-danger">
          {loadError} Disable any blocker for challenges.cloudflare.com and reload the page.
        </p>
      )}
    </div>
  );
});
