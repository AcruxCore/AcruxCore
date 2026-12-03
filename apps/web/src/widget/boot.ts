import { WidgetApi } from './widget-api';
import { ChatWidget } from './widget-ui';
import { loadState } from './widget-storage';

/**
 * Mounts the widget for one `<script data-agent="emb_…">` tag. The API is called on the
 * origin the script came from, so a self-hosted install works unchanged. A widget that is
 * turned off, unknown, or not allowed on this site draws nothing and logs one warning.
 *
 * @param script - The widget's script element.
 * @returns When the widget is drawn, or when it was decided not to draw it.
 */
export async function boot(script: HTMLScriptElement): Promise<void> {
  const publicId = script.dataset.agent;
  if (!publicId || script.dataset.acxMounted) return;
  script.dataset.acxMounted = '1';
  const origin = new URL(script.src, window.location.href).origin;
  const state = loadState(publicId);
  const api = new WidgetApi(origin, publicId, state.visitor);
  let config;
  try {
    config = await api.config();
  } catch {
    console.warn(`AcruxCore widget ${publicId}: not shown. It is turned off, or this site is not in its allowed domains.`);
    return;
  }
  // The page removed the script while the config loaded (the dashboard preview closing, or
  // React mounting it twice in development): drawing now would leave an orphan widget.
  if (!script.isConnected) return;
  const host = document.createElement('div');
  host.setAttribute('data-acruxcore-widget', publicId);
  document.body.appendChild(host);
  new ChatWidget(host, api, config, publicId, state);
}
