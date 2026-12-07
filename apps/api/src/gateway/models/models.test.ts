// Must be set BEFORE anything that may read the env at import time.
process.env.GATEWAY_ENCRYPTION_KEY =
  process.env.GATEWAY_ENCRYPTION_KEY ?? Buffer.alloc(32, 5).toString('base64');

import request from 'supertest';
import { createApp } from '../../../app';
import prisma from '../../shared/db/client';
import { authHeaders, resetAuthTables, signupTestUser, type TestAuthContext } from '../../test-utils';

const app = createApp();

/** Canned OpenAI-shaped success body for the mocked provider fetch (Test endpoint). */
const OK_BODY = {
  id: 'chatcmpl-test',
  object: 'chat.completion',
  created: 1751536800,
  model: 'gpt-4o-mini',
  choices: [{ index: 0, message: { role: 'assistant', content: 'pong' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
};

async function truncate(): Promise<void> {
  // Delegates to the shared reset rather than keeping a local delete chain: every
  // such chain omitted a table that references `users` or `teams` (`audit_log`,
  // `tools`, ...), which passed alone and FK-violated in a full run the moment an
  // earlier suite left a row behind. `TRUNCATE ... CASCADE` reaches the
  // dependants automatically, so it needs no edit when a new domain lands.
  await resetAuthTables();
}

async function setRole(userId: string, teamId: string, role: 'owner' | 'admin' | 'editor' | 'viewer') {
  await prisma.teamMember.update({ where: { userId_teamId: { userId, teamId } }, data: { role } });
}

/** Creates an openai credential and returns its id. */
async function createCredential(ctx: TestAuthContext, label = 'OpenAI Prod'): Promise<string> {
  const res = await request(app)
    .post('/api/v1/gateway/connections')
    .set(authHeaders(ctx))
    .send({ provider: 'openai', label, apiKey: 'sk-abcdefghijklmnopqrstuvwxyzAB12' })
    .expect(201);
  return res.body.id as string;
}

beforeEach(async () => {
  await truncate();
});

afterEach(() => {
  jest.restoreAllMocks();
});

afterAll(async () => {
  await truncate();
  await prisma.$disconnect();
});

describe('POST /api/v1/gateway/models', () => {
  it('registers a model and leaves omitted prices null, even for a model the price registry knows', async () => {
    const ctx = await signupTestUser(app);
    const credentialId = await createCredential(ctx);

    const res = await request(app)
      .post('/api/v1/gateway/models')
      .set(authHeaders(ctx))
      .send({ kind: 'chat', publicName: 'fast', upstreamModel: 'gpt-4o-mini', credentialId })
      .expect(201);

    expect(res.body.publicName).toBe('fast');
    expect(res.body.upstreamModel).toBe('gpt-4o-mini');
    expect(res.body.provider).toBe('openai');
    expect(res.body.credentialLabel).toBe('OpenAI Prod');
    // gpt-4o-mini is in the static registry, and its prices are still not filled in:
    // a blank price means "no price" for every model (owner decision, FAQ Q160).
    expect(res.body.inputPricePerM).toBeNull();
    expect(res.body.outputPricePerM).toBeNull();
    const row = await prisma.gatewayModel.findUniqueOrThrow({ where: { id: res.body.id } });
    expect(row.inputPricePerM).toBeNull();
    expect(row.outputPricePerM).toBeNull();
    expect(res.body.fallbacks).toEqual([]);
  });

  it('leaves pricing null for an unknown (e.g. OpenRouter) upstream model, honoring manual override', async () => {
    const ctx = await signupTestUser(app);
    const credentialId = await createCredential(ctx);

    const unpriced = await request(app)
      .post('/api/v1/gateway/models')
      .set(authHeaders(ctx))
      .send({ kind: 'chat', publicName: 'or-claude', upstreamModel: 'anthropic/claude-3.5-sonnet', credentialId })
      .expect(201);
    expect(unpriced.body.inputPricePerM).toBeNull();
    expect(unpriced.body.outputPricePerM).toBeNull();

    const manual = await request(app)
      .post('/api/v1/gateway/models')
      .set(authHeaders(ctx))
      .send({ kind: 'chat',
        publicName: 'or-llama',
        upstreamModel: 'meta-llama/llama-3.1-70b',
        credentialId,
        inputPricePerM: 0.9,
        outputPricePerM: 0.9,
      })
      .expect(201);
    expect(manual.body.inputPricePerM).toBe(0.9);
  });

  it('registers a model with an ordered fallback chain', async () => {
    const ctx = await signupTestUser(app);
    const credentialId = await createCredential(ctx);

    const backup = await request(app)
      .post('/api/v1/gateway/models')
      .set(authHeaders(ctx))
      .send({ kind: 'chat', publicName: 'backup', upstreamModel: 'gpt-4o', credentialId })
      .expect(201);

    const primary = await request(app)
      .post('/api/v1/gateway/models')
      .set(authHeaders(ctx))
      .send({ kind: 'chat',
        publicName: 'primary',
        upstreamModel: 'gpt-4o-mini',
        credentialId,
        fallbackModelIds: [backup.body.id],
      })
      .expect(201);

    expect(primary.body.fallbacks).toEqual([{ id: backup.body.id, publicName: 'backup' }]);
  });

  it('rejects an unknown fallback model id (400 INVALID_FALLBACK)', async () => {
    const ctx = await signupTestUser(app);
    const credentialId = await createCredential(ctx);

    const res = await request(app)
      .post('/api/v1/gateway/models')
      .set(authHeaders(ctx))
      .send({ kind: 'chat',
        publicName: 'primary',
        upstreamModel: 'gpt-4o-mini',
        credentialId,
        fallbackModelIds: ['00000000-0000-0000-0000-000000000000'],
      })
      .expect(400);
    expect(res.body.error.code).toBe('INVALID_FALLBACK');
  });

  it('forbids create for a non-owner/admin (editor → 403)', async () => {
    const ctx = await signupTestUser(app);
    const credentialId = await createCredential(ctx);
    await setRole(ctx.userId, ctx.teamId, 'editor');

    await request(app)
      .post('/api/v1/gateway/models')
      .set(authHeaders(ctx))
      .send({ kind: 'chat', publicName: 'x', upstreamModel: 'gpt-4o-mini', credentialId })
      .expect(403);
  });
});

describe('PATCH /api/v1/gateway/models/:id', () => {
  it('updates the upstream model while keeping the public name', async () => {
    const ctx = await signupTestUser(app);
    const credentialId = await createCredential(ctx);
    const created = await request(app)
      .post('/api/v1/gateway/models')
      .set(authHeaders(ctx))
      .send({ kind: 'chat', publicName: 'fast', upstreamModel: 'gpt-4o-mini', credentialId })
      .expect(201);

    const patched = await request(app)
      .patch(`/api/v1/gateway/models/${created.body.id}`)
      .set(authHeaders(ctx))
      .send({ upstreamModel: 'gpt-4o' })
      .expect(200);

    expect(patched.body.publicName).toBe('fast');
    expect(patched.body.upstreamModel).toBe('gpt-4o');
  });
});

describe('model names are unique within a team', () => {
  function createModel(ctx: TestAuthContext, credentialId: string, publicName: string) {
    return request(app)
      .post('/api/v1/gateway/models')
      .set(authHeaders(ctx))
      .send({ kind: 'chat', publicName, upstreamModel: 'gpt-4o-mini', credentialId });
  }

  it('creating a second model with a taken name is 409 MODEL_NAME_TAKEN, and writes nothing', async () => {
    const ctx = await signupTestUser(app);
    const credentialId = await createCredential(ctx);
    await createModel(ctx, credentialId, 'collector-test').expect(201);

    const res = await createModel(ctx, credentialId, 'collector-test');

    expect(res.status).toBe(409);
    expect(res.body.error).toEqual({
      code: 'MODEL_NAME_TAKEN',
      message: 'A model named "collector-test" already exists.',
    });
    expect(await prisma.gatewayModel.count({ where: { teamId: ctx.teamId } })).toBe(1);
  });

  it('renaming a model to a taken name is 409 MODEL_NAME_TAKEN, and leaves both models unchanged', async () => {
    const ctx = await signupTestUser(app);
    const credentialId = await createCredential(ctx);
    await createModel(ctx, credentialId, 'fast').expect(201);
    const other = await createModel(ctx, credentialId, 'slow').expect(201);

    const res = await request(app)
      .patch(`/api/v1/gateway/models/${other.body.id}`)
      .set(authHeaders(ctx))
      .send({ publicName: 'fast' });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('MODEL_NAME_TAKEN');
    const names = await prisma.gatewayModel.findMany({ where: { teamId: ctx.teamId }, select: { publicName: true } });
    expect(names.map((n) => n.publicName).sort()).toEqual(['fast', 'slow']);
  });

  it('another team may use the same name', async () => {
    const a = await signupTestUser(app);
    const b = await signupTestUser(app);
    await createModel(a, await createCredential(a), 'shared').expect(201);
    await createModel(b, await createCredential(b), 'shared').expect(201);
  });
});

describe('reserved model names', () => {
  const RESERVED = { code: 'VALIDATION_ERROR', message: 'This name is reserved for the free models.' };
  let savedKey: string | undefined;
  beforeEach(() => {
    savedKey = process.env.PLATFORM_OPENROUTER_API_KEY;
  });
  afterEach(() => {
    if (savedKey === undefined) delete process.env.PLATFORM_OPENROUTER_API_KEY;
    else process.env.PLATFORM_OPENROUTER_API_KEY = savedKey;
  });

  it.each([
    ['unset', undefined],
    ['set', 'sk-or-platform-test-KEY9'],
  ])('free-chat and free-embedding cannot be created or renamed to, with the platform key %s', async (_label, key) => {
    if (key === undefined) delete process.env.PLATFORM_OPENROUTER_API_KEY;
    else process.env.PLATFORM_OPENROUTER_API_KEY = key;
    const ctx = await signupTestUser(app);
    const credentialId = await createCredential(ctx);
    const own = await request(app)
      .post('/api/v1/gateway/models')
      .set(authHeaders(ctx))
      .send({ kind: 'chat', publicName: 'fast', upstreamModel: 'gpt-4o-mini', credentialId })
      .expect(201);

    const refused = [
      await request(app).post('/api/v1/gateway/models').set(authHeaders(ctx)).send({ kind: 'chat', publicName: 'free-chat', upstreamModel: 'gpt-4o-mini', credentialId }),
      await request(app).post('/api/v1/gateway/models').set(authHeaders(ctx)).send({ kind: 'embedding', publicName: 'free-embedding', upstreamModel: 'text-embedding-3-small', credentialId }),
      await request(app).patch(`/api/v1/gateway/models/${own.body.id}`).set(authHeaders(ctx)).send({ publicName: 'free-chat' }),
      await request(app).patch(`/api/v1/gateway/models/${own.body.id}`).set(authHeaders(ctx)).send({ publicName: 'free-embedding' }),
    ];

    expect(refused.map((r) => [r.status, r.body.error])).toEqual(refused.map(() => [400, RESERVED]));
    const names = (await prisma.gatewayModel.findMany({ where: { teamId: ctx.teamId, managed: false } })).map((m) => m.publicName);
    expect(names).toEqual(['fast']);
  });
});

describe('DELETE /api/v1/gateway/models/:id', () => {
  it('blocks deleting a model that is used as another model’s fallback (409)', async () => {
    const ctx = await signupTestUser(app);
    const credentialId = await createCredential(ctx);
    const backup = await request(app)
      .post('/api/v1/gateway/models')
      .set(authHeaders(ctx))
      .send({ kind: 'chat', publicName: 'backup', upstreamModel: 'gpt-4o', credentialId })
      .expect(201);
    await request(app)
      .post('/api/v1/gateway/models')
      .set(authHeaders(ctx))
      .send({ kind: 'chat', publicName: 'primary', upstreamModel: 'gpt-4o-mini', credentialId, fallbackModelIds: [backup.body.id] })
      .expect(201);

    const res = await request(app)
      .delete(`/api/v1/gateway/models/${backup.body.id}`)
      .set(authHeaders(ctx))
      .expect(409);
    expect(res.body.error.code).toBe('MODEL_IS_FALLBACK');
  });
});

describe('DELETE /api/v1/gateway/connections/:id (credential in use)', () => {
  it('blocks deleting a credential still bound to a model (409 CREDENTIAL_IN_USE)', async () => {
    const ctx = await signupTestUser(app);
    const credentialId = await createCredential(ctx);
    await request(app)
      .post('/api/v1/gateway/models')
      .set(authHeaders(ctx))
      .send({ kind: 'chat', publicName: 'fast', upstreamModel: 'gpt-4o-mini', credentialId })
      .expect(201);

    const res = await request(app)
      .delete(`/api/v1/gateway/connections/${credentialId}`)
      .set(authHeaders(ctx))
      .expect(409);
    expect(res.body.error.code).toBe('CREDENTIAL_IN_USE');
  });
});

describe('POST /api/v1/gateway/models/:id/test', () => {
  it('returns ok:true when the provider responds', async () => {
    // A fresh Response per call: saving the credential tests its key through this fetch too.
    jest.spyOn(global, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify(OK_BODY), { status: 200, headers: { 'Content-Type': 'application/json' } }),
    );
    const ctx = await signupTestUser(app);
    const credentialId = await createCredential(ctx);
    const model = await request(app)
      .post('/api/v1/gateway/models')
      .set(authHeaders(ctx))
      .send({ kind: 'chat', publicName: 'fast', upstreamModel: 'gpt-4o-mini', credentialId })
      .expect(201);

    const res = await request(app)
      .post(`/api/v1/gateway/models/${model.body.id}/test`)
      .set(authHeaders(ctx))
      .expect(200);
    expect(res.body.ok).toBe(true);
    expect(typeof res.body.latencyMs).toBe('number');
  });

  it('returns ok:false with an error when the provider rejects the key', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ error: { message: 'invalid api key' } }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const ctx = await signupTestUser(app);
    const credentialId = await createCredential(ctx);
    const model = await request(app)
      .post('/api/v1/gateway/models')
      .set(authHeaders(ctx))
      .send({ kind: 'chat', publicName: 'fast', upstreamModel: 'gpt-4o-mini', credentialId })
      .expect(201);

    const res = await request(app)
      .post(`/api/v1/gateway/models/${model.body.id}/test`)
      .set(authHeaders(ctx))
      .expect(200);
    expect(res.body.ok).toBe(false);
    expect(typeof res.body.error).toBe('string');
  });

  it('says what to do when the base URL is an address the gateway will not call', async () => {
    // This screen is where an operator goes to check a connection, so it is the
    // one place a refused address most needs to say so. The completion path
    // already answers PROVIDER_ADDRESS_BLOCKED with a sentence naming the cause;
    // here the same refusal arrived as a bare adapter message with nothing to act
    // on. No fetch mock: the guard rejects before a connection is opened.
    const ctx = await signupTestUser(app);
    const connection = await request(app)
      .post('/api/v1/gateway/connections')
      .set(authHeaders(ctx))
      .send({
        provider: 'openai_compatible',
        label: 'internal',
        apiKey: 'sk-abcdefghijklmnopqrstuvwxyzAB12',
        config: { base_url: 'http://localhost:9/v1' },
      })
      .expect(201);
    const model = await request(app)
      .post('/api/v1/gateway/models')
      .set(authHeaders(ctx))
      .send({ kind: 'chat', publicName: 'internal', upstreamModel: 'gpt-4o-mini', credentialId: connection.body.id })
      .expect(201);

    const res = await request(app)
      .post(`/api/v1/gateway/models/${model.body.id}/test`)
      .set(authHeaders(ctx))
      .expect(200);
    expect(res.body.ok).toBe(false);
    expect(res.body.error).toContain('must be a public address');
  });
});
