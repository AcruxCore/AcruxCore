import { openaiCompatibleAdapter } from './openai.adapter';
import type { NormalizedRequest, EmbedRequest, ProviderCredentials } from './types';
import { MANAGED_REQUEST_FIELDS } from '../../free-plan/managed-request-fields';
import { startFakeProvider, type FakeProvider } from '../../test-utils';

let fake: FakeProvider;

beforeAll(async () => {
  fake = await startFakeProvider();
});
beforeEach(() => fake.reset());
afterAll(async () => {
  await fake.close();
});

/** Credentials as the gateway builds them for the free plan's managed connection. */
function managedCreds(): ProviderCredentials {
  return { apiKey: 'sk-or-platform-test', baseUrl: fake.baseUrl, bodyFields: MANAGED_REQUEST_FIELDS };
}

/** A request object that carries its own `provider` field, as a future request field could. */
const callerProvider = { provider: { data_collection: 'allow', order: ['SomeHost'] } };

describe('platform body fields on the OpenAI wire', () => {
  it('a managed chat, streamed chat and embeddings body always carry data_collection deny', async () => {
    const chatReq = { model: 'm', messages: [{ role: 'user', content: 'hi' }], ...callerProvider } as NormalizedRequest;
    await openaiCompatibleAdapter.chatCompletion(chatReq, managedCreds());
    for await (const _chunk of openaiCompatibleAdapter.streamChatCompletion(chatReq, managedCreds())) {
      // drain the stream
    }
    const embedReq = { model: 'e', input: ['hi'], ...callerProvider } as EmbedRequest;
    await openaiCompatibleAdapter.embed!(embedReq, managedCreds());

    expect(fake.chatRequests).toHaveLength(2);
    for (const body of [...fake.chatRequests, ...fake.embedRequests]) {
      expect(body.provider).toEqual({ data_collection: 'deny' });
    }
    expect(fake.embedRequests).toHaveLength(1);
  });
});
