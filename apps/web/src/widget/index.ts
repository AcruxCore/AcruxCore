import { boot } from './boot';

/**
 * Entry of `/widget.js`. A site adds
 * `<script src="https://acruxcore.com/widget.js" data-agent="emb_…" async></script>`.
 */
function start(): void {
  const current = document.currentScript as HTMLScriptElement | null;
  const scripts = current?.dataset.agent ? [current] : Array.from(document.querySelectorAll<HTMLScriptElement>('script[data-agent][src*="widget.js"]'));
  for (const s of scripts) void boot(s);
}

if (document.readyState === 'loading') {
  const current = document.currentScript;
  document.addEventListener('DOMContentLoaded', () => {
    if (current instanceof HTMLScriptElement && current.dataset.agent) void boot(current);
    else start();
  });
} else {
  start();
}
