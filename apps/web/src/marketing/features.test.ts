import { describe, expect, it } from 'vitest';
import { FEATURES } from './features';

const text = (html: string): string => html.replace(/<[^>]+>/g, '').replace(/&gt;/g, '>').replace(/&lt;/g, '<');

describe('the agents feature page samples', () => {
  // A run may take up to 300 s, and a non-streamed run sends nothing until it ends. Proxies
  // (Cloudflare in front of acruxcore.com at 100 s, the shipped nginx at 120 s) cut such a
  // silent request, so the sample a reader copies first must stream. The SDKs' `agents.run`
  // always uses the streaming form of the endpoint, so an SDK sample streams by itself.
  it('leads with a run that streams', () => {
    const first = text(FEATURES.agents.code[0]!.html);
    expect(first).toMatch(/hub\.agents\.run\(/);
  });

  it('streams the curl run sample', () => {
    const curl = FEATURES.agents.code.map((s) => text(s.html)).find((t) => t.includes('curl -N'));
    expect(curl).toBeDefined();
    expect(curl).toMatch(/\/agents\/[^ ]+\/runs/);
    expect(curl).toContain('"stream": true');
  });

  it('says why when a sample runs an agent without streaming', () => {
    for (const sample of FEATURES.agents.code) {
      const body = text(sample.html);
      if (!/\/agents\/[^ ]+\/runs/.test(body) || body.includes('"stream": true')) continue;
      expect(body).toMatch(/100 s/);
    }
  });
});

/**
 * Feature pages are for deciding, and the guides are for configuring. These caps keep
 * settings, defaults and repeated points from growing the pages back to 1,700 words.
 */
describe('feature page length', () => {
  it.each(Object.values(FEATURES).map((f) => [f.slug, f] as const))('%s has at most three deep-dive sections', (_slug, feature) => {
    expect(feature.sections.length).toBeLessThanOrEqual(3);
  });

  it.each(Object.values(FEATURES).map((f) => [f.slug, f] as const))('%s has at most five dashboard bullets', (_slug, feature) => {
    expect(feature.dashboard.length).toBeLessThanOrEqual(5);
  });

  it.each(Object.values(FEATURES).map((f) => [f.slug, f] as const))(
    '%s does not repeat a section link in its docs list',
    (_slug, feature) => {
      const inSections = new Set(feature.sections.flatMap((s) => (s.links ?? []).map((l) => l.href)));
      expect(feature.docs.filter((d) => inSections.has(d.href)).map((d) => d.label)).toEqual([]);
    },
  );
});
