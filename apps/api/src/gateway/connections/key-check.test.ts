import prisma from '../../shared/db/client';
import { startFakeProvider, type FakeProvider } from '../../test-utils';
import { keyCheckKind, probeKeyEndpoint } from './key-check';
import { failedKeyCheck, KEY_TEST_UNFINISHED } from './key-check-outcome';

let fake: FakeProvider;
beforeAll(async () => {
  fake = await startFakeProvider();
});
afterEach(() => fake.reset());
afterAll(async () => {
  await fake.close();
  await prisma.$disconnect();
});

describe('keyCheckKind', () => {
  it('uses the key endpoint on OpenRouter, whose model list is public', () => {
    expect(keyCheckKind('openai_compatible', 'https://openrouter.ai/api/v1')).toBe('key-endpoint');
    expect(keyCheckKind('openai', 'https://openrouter.ai/api/v1')).toBe('key-endpoint');
  });
  it('trusts the list only where the provider refuses a bad key', () => {
    expect(keyCheckKind('openai', undefined)).toBe('list');
    expect(keyCheckKind('anthropic', undefined)).toBe('list');
    expect(keyCheckKind('gemini', undefined)).toBe('list');
    expect(keyCheckKind('runware', undefined)).toBe('list');
  });
  it('calls a model on any other host', () => {
    expect(keyCheckKind('openai_compatible', 'https://api.example.com/v1')).toBe('completion');
    expect(keyCheckKind('openai', 'https://proxy.example.com/v1')).toBe('completion');
    expect(keyCheckKind('jina', undefined)).toBe('completion');
  });
});

describe('probeKeyEndpoint', () => {
  it('resolves on 200 and throws on 401, whatever the model list says', async () => {
    await expect(probeKeyEndpoint(fake.baseUrl, { apiKey: 'sk-real' })).resolves.toBeUndefined();
    fake.onKey(() => ({ status: 401, body: { error: { message: 'User not found.', code: 401 } } }));
    await expect(probeKeyEndpoint(fake.baseUrl, { apiKey: 'sk-bogus' })).rejects.toThrow(/401/);
  });

  it('a 429 or 5xx from the key endpoint is an unfinished test; 401 and 403 reject the key, without echoing it', async () => {
    const outcomeFor = async (status: number) => {
      fake.onKey(() => ({ status, body: { error: { message: 'Key sk-secret-AB12 refused or busy', code: status } } }));
      const err = await probeKeyEndpoint(fake.baseUrl, { apiKey: 'sk-secret-AB12' }).then(() => null, (e: unknown) => e);
      return failedKeyCheck(err, 'sk-secret-AB12');
    };
    for (const status of [429, 500, 503]) {
      expect(await outcomeFor(status)).toEqual({ verified: false, error: null, note: KEY_TEST_UNFINISHED });
    }
    for (const status of [401, 403]) {
      const outcome = await outcomeFor(status);
      expect(outcome.verified).toBe(false);
      expect(outcome.error).toContain(`HTTP ${status}`);
      expect(outcome.error).toContain('[redacted]');
      expect(outcome.error).not.toContain('sk-secret-AB12');
    }
  });
});
