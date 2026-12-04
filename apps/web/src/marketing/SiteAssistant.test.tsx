// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SiteAssistant } from './SiteAssistant';

declare global {
  // React's act() warns unless the environment says it supports it.
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

/** Mounts a component in its own root, the way the router mounts one page. */
function mount(): Root {
  const root = createRoot(document.createElement('div'));
  act(() => root.render(<SiteAssistant />));
  return root;
}

function widgetScripts(): HTMLScriptElement[] {
  return Array.from(document.querySelectorAll<HTMLScriptElement>('script[src="/widget.js"]'));
}

describe('SiteAssistant', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    window.__ACRUXCORE_CONFIG__ = { siteAssistantEmbedId: 'emb_site123' };
  });

  afterEach(() => {
    vi.runAllTimers();
    vi.useRealTimers();
    document.body.innerHTML = '';
    delete window.__ACRUXCORE_CONFIG__;
  });

  it('loads /widget.js once with the configured embed id', () => {
    const root = mount();
    const scripts = widgetScripts();
    expect(scripts).toHaveLength(1);
    expect(scripts[0]!.dataset.agent).toBe('emb_site123');
    expect(scripts[0]!.async).toBe(true);
    act(() => root.unmount());
  });

  it('loads nothing when the install sets no site assistant', () => {
    window.__ACRUXCORE_CONFIG__ = { siteAssistantEmbedId: '' };
    const root = mount();
    expect(widgetScripts()).toHaveLength(0);
    act(() => root.unmount());
  });

  it('keeps the same widget when one marketing page replaces another', () => {
    const first = mount();
    const script = widgetScripts()[0];
    const chat = document.createElement('div');
    chat.setAttribute('data-acruxcore-widget', 'emb_site123');
    document.body.appendChild(chat);

    // The router unmounts the old page and mounts the new one in the same commit.
    act(() => first.unmount());
    const second = mount();
    vi.runAllTimers();

    expect(widgetScripts()).toEqual([script]);
    expect(chat.isConnected).toBe(true);
    act(() => second.unmount());
  });

  it('removes the script and the chat when the visitor leaves the marketing pages', () => {
    const root = mount();
    const chat = document.createElement('div');
    chat.setAttribute('data-acruxcore-widget', 'emb_site123');
    document.body.appendChild(chat);

    act(() => root.unmount());
    vi.runAllTimers();

    expect(widgetScripts()).toHaveLength(0);
    expect(chat.isConnected).toBe(false);
  });
});
