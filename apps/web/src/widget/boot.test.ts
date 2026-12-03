// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { boot } from './boot';

function script(): HTMLScriptElement {
  const s = document.createElement('script');
  s.src = 'https://app.example/widget.js';
  s.dataset.agent = 'emb_test';
  document.body.appendChild(s);
  return s;
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe('boot', () => {
  it('draws the widget when the config loads', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ title: 'T', greeting: '', color: '#123456' }), { status: 200 }));
    await boot(script());
    expect(document.querySelectorAll('[data-acruxcore-widget]')).toHaveLength(1);
  });

  it('draws nothing when its script was removed while the config loaded', async () => {
    let release: (r: Response) => void = () => {};
    vi.stubGlobal('fetch', () => new Promise<Response>((r) => (release = r)));
    const s = script();
    const pending = boot(s);
    s.remove();
    release(new Response(JSON.stringify({ title: 'T', greeting: '', color: '#123456' }), { status: 200 }));
    await pending;
    expect(document.querySelectorAll('[data-acruxcore-widget]')).toHaveLength(0);
  });

  it('draws nothing and warns when the config is refused', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: { code: 'ORIGIN_NOT_ALLOWED', message: 'x' } }), { status: 403 }));
    await boot(script());
    expect(document.querySelectorAll('[data-acruxcore-widget]')).toHaveLength(0);
    expect(warn).toHaveBeenCalledOnce();
  });
});
