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
