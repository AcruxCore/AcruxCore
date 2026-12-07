process.env.GATEWAY_ENCRYPTION_KEY =
  process.env.GATEWAY_ENCRYPTION_KEY ?? Buffer.alloc(32, 5).toString('base64');

import request from 'supertest';
import { createApp } from '../../../app';
import prisma from '../../shared/db/client';
import { authHeaders, resetAuthTables, signupTestUser, type TestAuthContext } from '../../test-utils';

/**
 * A provider that answers HTTP 200 with a body the gateway cannot use: an HTML page from a
 * proxy in front of a custom base URL, a truncated body, or JSON of the wrong shape. Issue
 * #896, and the Sentry events API-J (webhook.site HTML page) on 2026-12-07.
 *
 * Only the outbound provider call is faked (global fetch); everything else is the real stack.
 */
const app = createApp();

const OK_BODY = {
  id: 'chatcmpl-test',
  object: 'chat.completion',
  created: 1751536800,
  model: 'gpt-4o-mini',
  choices: [{ index: 0, message: { role: 'assistant', content: 'Hi' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 },
};

const HTML_PAGE = '<!doctype html><html><body>This URL has no default content configured.</body></html>';

type Provider = 'openai' | 'anthropic' | 'gemini';

/** Answers every provider call by its API key: a raw body string and a content type. */
function fakeProvider(byKey: Record<string, { body: string; type?: string }>): jest.SpyInstance {
  return jest.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
    const headers = new Headers(init?.headers as Record<string, string> | undefined);
    const url = String(input instanceof Request ? input.url : input);
    const key =
      headers.get('authorization')?.replace(/^Bearer\s+/i, '') ??
      headers.get('x-api-key') ??
      headers.get('x-goog-api-key') ??
      new URL(url).searchParams.get('key') ??
      '';
    const route = byKey[key];
    if (!route) return new Response('{"error":{"message":"unmapped key"}}', { status: 500 });
    return new Response(route.body, { status: 200, headers: { 'Content-Type': route.type ?? 'text/html' } });
  });
}

async function createCred(ctx: TestAuthContext, provider: Provider, apiKey: string): Promise<string> {
  const res = await request(app)
    .post('/api/v1/gateway/connections')
    .set(authHeaders(ctx))
    .send({ provider, label: apiKey, apiKey })
    .expect(201);
  return res.body.id;
}

async function registerModel(
  ctx: TestAuthContext,
  publicName: string,
  credentialId: string,
  upstreamModel: string,
  fallbackModelIds: string[] = [],
): Promise<string> {
  const res = await request(app)
    .post('/api/v1/gateway/models')
    .set(authHeaders(ctx))
    .send({ kind: 'chat', publicName, upstreamModel, credentialId, fallbackModelIds })
    .expect(201);
  return res.body.id;
}

function complete(ctx: TestAuthContext, model: string) {
  return request(app)
    .post('/api/v1/gateway/chat/completions')
    .set(authHeaders(ctx))
    .send({ model, messages: [{ role: 'user', content: 'hi' }] });
}

const UPSTREAM: Record<Provider, string> = {
  openai: 'gpt-4o-mini',
  anthropic: 'claude-haiku-4-5',
  gemini: 'gemini-2.5-flash',
};

beforeEach(async () => {
  await resetAuthTables();
});
afterEach(() => {
  jest.restoreAllMocks();
});
afterAll(async () => {
  await resetAuthTables();
  await prisma.$disconnect();
});

describe('a provider that answers 200 with a body the gateway cannot read', () => {
  it.each<Provider>(['openai', 'anthropic', 'gemini'])(
    '%s: an HTML page is a 409 PROVIDER_REJECTED, recorded as a failed request',
    async (provider) => {
      const ctx = await signupTestUser(app);
      const cred = await createCred(ctx, provider, `k-${provider}`);
      await registerModel(ctx, 'm', cred, UPSTREAM[provider]);
      fakeProvider({ [`k-${provider}`]: { body: HTML_PAGE } });

      const res = await complete(ctx, 'm');

      // Not retried: the same page comes back on every attempt (a base URL pointing at a
      // website, a proxy login page). 409, as for every failure a retry cannot fix.
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('PROVIDER_REJECTED');
      expect(res.body.error.message).toMatch(/not JSON/);
      const row = await prisma.gatewayRequest.findFirst({ where: { teamId: ctx.teamId } });
      expect(row?.status).toBe('error');
    },
  );

  it('anthropic: JSON with no content array is a 409 PROVIDER_REJECTED, not a crash', async () => {
    const ctx = await signupTestUser(app);
    const cred = await createCred(ctx, 'anthropic', 'k-a');
    await registerModel(ctx, 'm', cred, UPSTREAM.anthropic);
    fakeProvider({ 'k-a': { body: '{"id":"msg_1"}', type: 'application/json' } });

    const res = await complete(ctx, 'm');

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('PROVIDER_REJECTED');
  });

  it('falls back to the next model when the primary answers an HTML page', async () => {
    const ctx = await signupTestUser(app);
    const bad = await createCred(ctx, 'openai', 'k-html');
    const good = await createCred(ctx, 'openai', 'k-good');
    const backup = await registerModel(ctx, 'backup', good, 'gpt-4o-mini');
    await registerModel(ctx, 'primary', bad, 'gpt-4o-mini', [backup]);
    fakeProvider({
      'k-html': { body: HTML_PAGE },
      'k-good': { body: JSON.stringify(OK_BODY), type: 'application/json' },
    });

    const res = await complete(ctx, 'primary');

    expect(res.status).toBe(200);
    expect(res.body.choices[0].message.content).toBe('Hi');
    const row = await prisma.gatewayRequest.findFirst({ where: { teamId: ctx.teamId } });
    expect(row?.gatewayModelId).toBe(backup);
  });
});
