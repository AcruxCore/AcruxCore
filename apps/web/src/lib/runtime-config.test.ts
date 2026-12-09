import { afterEach, describe, expect, it, vi } from 'vitest';
import { readRuntimeConfig } from './runtime-config';

describe('readRuntimeConfig', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reads the values the container wrote into window.__ACRUXCORE_CONFIG__', () => {
    vi.stubGlobal('window', {
      __ACRUXCORE_CONFIG__: {
        sentryWebDsn: 'https://abc@o1.ingest.sentry.io/2',
        ga4MeasurementId: 'G-TEST123',
        siteAssistantEmbedId: 'emb_abc123',
        metaPixelId: '1480260373531336',
      },
    } as unknown as Window);

    expect(readRuntimeConfig()).toEqual({
      sentryWebDsn: 'https://abc@o1.ingest.sentry.io/2',
      ga4MeasurementId: 'G-TEST123',
      siteAssistantEmbedId: 'emb_abc123',
      metaPixelId: '1480260373531336',
    });
  });

  it('returns empty strings when /runtime-config.js never ran', () => {
    vi.stubGlobal('window', {} as Window);
    expect(readRuntimeConfig()).toEqual({ sentryWebDsn: '', ga4MeasurementId: '', siteAssistantEmbedId: '', metaPixelId: '' });
  });

  it('ignores a value that is not a string, so a bad config cannot reach Sentry or gtag', () => {
    vi.stubGlobal('window', {
      __ACRUXCORE_CONFIG__: { sentryWebDsn: 42, ga4MeasurementId: { id: 'G-X' }, siteAssistantEmbedId: ['emb_x'], metaPixelId: 1480260373531336 },
    } as unknown as Window);
    expect(readRuntimeConfig()).toEqual({ sentryWebDsn: '', ga4MeasurementId: '', siteAssistantEmbedId: '', metaPixelId: '' });
  });

  it('returns empty strings outside a browser (the prerender runs in Node)', () => {
    expect(readRuntimeConfig()).toEqual({ sentryWebDsn: '', ga4MeasurementId: '', siteAssistantEmbedId: '', metaPixelId: '' });
  });
});
