import { describe, expect, it } from 'vitest';
import { FEATURE_LIST } from './features';
import { NAV_MENUS } from './marketing-chrome';
import { PLATFORM_PARTS, PLATFORM_PATH } from './platform-parts';

/**
 * The nav writes its links out by hand, because `features.tsx` imports
 * `marketing-chrome.tsx` and the nav cannot import it back. These tests are
 * what keeps the hand-written list on the real pages.
 */
describe('nav product menus', () => {
  const menu = (id: string) => NAV_MENUS.find((m) => m.id === id)!;
  const targets = (id: string): string[] => menu(id).items.map((item) => item.to);

  it('lists every part of the platform under "LLMOps platform", in the site order', () => {
    const parts = PLATFORM_PARTS.map((part) => `/features/${part.slug}`);
    expect(targets('platform').filter((to) => to.startsWith('/features/'))).toEqual(parts);
  });

  it('leads the platform menu with the overview page', () => {
    expect(menu('platform').lead?.to).toBe(PLATFORM_PATH);
  });

  it('keeps the agent out of the platform menu and in its own', () => {
    expect(targets('platform')).not.toContain('/features/agents');
    expect(targets('agents')).toEqual(['/website-assistant', '/features/agents']);
  });

  it('reaches every feature page from one menu or the other', () => {
    const all = NAV_MENUS.flatMap((m) => m.items.map((item) => item.to));
    for (const feature of FEATURE_LIST) expect(all).toContain(`/features/${feature.slug}`);
  });

  it('puts the LLMOps platform first', () => {
    expect(NAV_MENUS.map((m) => m.id)).toEqual(['platform', 'agents']);
  });
});
