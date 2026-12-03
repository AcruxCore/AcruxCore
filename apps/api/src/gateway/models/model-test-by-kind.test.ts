import { createApp } from '../../../app';
import prisma from '../../shared/db/client';
import { authedAgent, registerFakeModels, startFakeProvider, type FakeProvider } from '../../test-utils';

const app = createApp();
let fake: FakeProvider;

beforeAll(async () => {
  fake = await startFakeProvider();
});
beforeEach(() => fake.reset());
afterAll(async () => {
  await fake.close();
  await prisma.$disconnect();
});

// The Test button sent a chat completion to every model but a reranker. OpenAI answers a chat
// call to text-embedding-3-small with 403, so a working embedding model showed as broken.
describe('POST /gateway/models/:id/test calls the API that matches the model kind', () => {
  it('tests an embedding model with one embeddings call, not a chat call', async () => {
    const { agent } = await authedAgent(app);
    const models = await registerFakeModels(agent, fake);
    const res = await agent.post(`/api/v1/gateway/models/${models.embedModelId}/test`).expect(200);
    expect(res.body).toMatchObject({ ok: true });
    expect(fake.chatRequests).toHaveLength(0);
    expect(fake.embedRequests).toHaveLength(1);
  });

  it('tests a decision model with one Decisions call, not a chat call', async () => {
    const { agent } = await authedAgent(app);
    const models = await registerFakeModels(agent, fake);
    const res = await agent.post(`/api/v1/gateway/models/${models.decideModelId}/test`).expect(200);
    expect(res.body).toMatchObject({ ok: true });
    expect(fake.chatRequests).toHaveLength(0);
    expect(fake.decisionRequests).toHaveLength(1);
  });

  it('still tests a chat model with a chat call, and writes no usage row for any kind', async () => {
    const { agent, teamId } = await authedAgent(app);
    const models = await registerFakeModels(agent, fake);
    const res = await agent.post(`/api/v1/gateway/models/${models.chatModelId}/test`).expect(200);
    expect(res.body).toMatchObject({ ok: true });
    expect(fake.chatRequests).toHaveLength(1);
    await agent.post(`/api/v1/gateway/models/${models.embedModelId}/test`).expect(200);
    expect(await prisma.gatewayRequest.count({ where: { teamId } })).toBe(0);
  });
});
