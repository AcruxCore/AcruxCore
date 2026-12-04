import { useEffect } from 'react';
import { readRuntimeConfig } from '@/lib/runtime-config';

/** Marks the one `<script>` this component adds, so it is never added twice. */
const SCRIPT_MARKER = 'data-site-assistant';

/** How many mounted marketing pages currently want the widget. */
let mountedPages = 0;
/** The pending removal after the last page unmounted; a page that mounts cancels it. */
let removalTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Removes the widget's script and the chat it drew.
 *
 * @param publicId - The embed id the script was loaded for.
 */
function removeWidget(publicId: string): void {
  document.querySelectorAll(`script[${SCRIPT_MARKER}]`).forEach((el) => el.remove());
  document.querySelectorAll('[data-acruxcore-widget]').forEach((el) => {
    if (el.getAttribute('data-acruxcore-widget') === publicId) el.remove();
  });
}

/**
 * Shows the install's site assistant, an agent chat widget, on a public marketing page.
 *
 * The widget's public id comes from `/runtime-config.js` (`SITE_ASSISTANT_EMBED_ID` on the
 * web container); with none set, as on a self-hosted install, this renders and loads
 * nothing. It loads the install's own `/widget.js`, the same file a customer's site uses.
 *
 * Every marketing page renders this, and the widget lives outside React on `document.body`.
 * Moving from one marketing page to another unmounts the old page before the new one
 * mounts, so the removal waits one task: the new page cancels it and the open chat stays
 * as it was. Leaving the marketing pages (to sign in, or into the dashboard) removes it.
 *
 * @returns Nothing; the widget draws itself.
 */
export function SiteAssistant(): null {
  useEffect(() => {
    const publicId = readRuntimeConfig().siteAssistantEmbedId;
    if (!publicId) return;

    mountedPages += 1;
    clearTimeout(removalTimer);
    if (!document.querySelector(`script[${SCRIPT_MARKER}]`)) {
      const script = document.createElement('script');
      script.src = '/widget.js';
      script.async = true;
      script.dataset.agent = publicId;
      script.setAttribute(SCRIPT_MARKER, '');
      document.body.appendChild(script);
    }

    return () => {
      mountedPages -= 1;
      clearTimeout(removalTimer);
      removalTimer = setTimeout(() => {
        if (mountedPages === 0) removeWidget(publicId);
      }, 0);
    };
  }, []);
  return null;
}
