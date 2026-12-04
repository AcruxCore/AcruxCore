import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { acruxcore } from '../../src/client';

/**
 * Unit tests for `hub.models`: the team's gateway models, so code can find a model's id
 * by the name the dashboard shows. The endpoint is tested in `apps/api/src/gateway/`.
 */

const MODEL = {
  id: '07ef544a-7f17-435f-b2e7-a4c944646508', publicName: 'text-embedding-3-small', upstreamModel: 'text-embedding-3-small',
  credentialId: 'c-1', credentialLabel: 'OpenAI', provider: 'openai', inputPricePerM: 0.02, outputPricePerM: 0,
  cachedInputPricePerM: null, searchPricePerK: null, kind: 'embedding', fallbacks: [], createdAt: '2026-11-24T14:14:43.178Z', updatedAt: '2026-11-24T14:14:43.178Z',
};

describe('models', () => {
  beforeEach(() => vi.stubGlobal('fetch', vi.fn()));
  afterEach(() => vi.unstubAllGlobals());

  it('list returns the team gateway models from GET /gateway/models', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify([MODEL]), { status: 200, headers: { 'content-type': 'application/json' } }));
    const hub = new acruxcore({ apiKey: 'test-key', baseUrl: 'http://localhost:3000/api/v1', maxRetries: 0, retryInterval: 1 });

    const models = await hub.models.list();

    expect(models).toEqual([MODEL]);
    const [url, init] = vi.mocked(fetch).mock.calls[0] as [string, RequestInit];
    expect(String(url)).toBe('http://localhost:3000/api/v1/gateway/models');
    expect(init.method).toBe('GET');
  });

  it('list({ kind }) asks the API for that kind only', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify([MODEL]), { status: 200, headers: { 'content-type': 'application/json' } }));
    const hub = new acruxcore({ apiKey: 'test-key', baseUrl: 'http://localhost:3000/api/v1', maxRetries: 0, retryInterval: 1 });

    const models = await hub.models.list({ kind: 'embedding' });

    expect(models[0]!.kind).toBe('embedding');
    const [url] = vi.mocked(fetch).mock.calls[0] as [string, RequestInit];
    expect(String(url)).toBe('http://localhost:3000/api/v1/gateway/models?kind=embedding');
  });
});
