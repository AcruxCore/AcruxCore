import prisma from '../../../../apps/api/src/shared/db/client';
import { resetAuthTables } from '../../../../apps/api/src/test-utils/reset-db';
import {
  startFakeProvider,
  type FakeChatRequest,
  type FakeProvider,
} from '../../../../apps/api/src/test-utils/fake-provider';
import { processKbIngest } from '../../../../apps/api/src/knowledge/ingest/ingest.processor';
import {
  callTool,
  callToolExpectingError,
  payloadOf,
  rest,
  startHarness,
  type Harness,
} from './harness';

/** The paid providers (chat and embeddings) are the one thing tests may fake. */
let fake: FakeProvider;
let harness: Harness;
let chatModel: string;
let embedModel: string;

beforeAll(async () => {
  fake = await startFakeProvider();
});

beforeEach(async () => {
  fake.reset();
  await resetAuthTables();
  harness = await startHarness();
  const connection = await rest<{ id: string }>(harness, 'POST', '/gateway/connections', {
    provider: 'openai_compatible',
    label: 'fake',
    apiKey: 'sk-fake-00000000000AB12',
    config: { base_url: fake.baseUrl },
  });
  chatModel = 'fake-chat';
  embedModel = 'fake-embed';
  await rest(harness, 'POST', '/gateway/models', {
    kind: 'chat',
    publicName: chatModel,
    upstreamModel: 'fake-chat',
    credentialId: connection.id,
    inputPricePerM: 1,
    outputPricePerM: 2,
  });
  await rest(harness, 'POST', '/gateway/models', {
    kind: 'embedding',
    publicName: embedModel,
    upstreamModel: 'fake-embed',
    credentialId: connection.id,
    inputPricePerM: 0.02,
    outputPricePerM: 0,
  });
});

afterEach(async () => {
  await harness?.close();
});

afterAll(async () => {
  await fake.close();
  await prisma.$disconnect();
});

/** The first line of a tool result: what a client reads before it parses any JSON. */
function summaryOf(text: string): string {
  return text.split('\n\n')[0];
}

/** Runs the ingest job the worker would run for every document of a base still pending. */
async function ingestPending(knowledgeBaseId: string): Promise<void> {
  const pending = await prisma.knowledgeDocument.findMany({
    where: { knowledgeBaseId, status: 'pending' },
    select: { id: true },
  });
  for (const doc of pending) {
    await processKbIngest({ teamId: harness.teamId, documentId: doc.id });
  }
}

/** Creates a documents base through MCP, adds one text document, and ingests it. */
async function arrangeBase(): Promise<{ kbId: string }> {
  const created = payloadOf<{ id: string }>(
    await callTool(harness.client, 'create_knowledge_base', {
      name: 'Product docs',
      description: 'Refund and shipping policy',
      embedding_model: embedModel,
    }),
  );
  await callTool(harness.client, 'add_knowledge_document', {
    knowledge_base: 'Product docs',
    filename: 'refunds.md',
    text: 'Refunds are accepted within 30 days of delivery.',
  });
  await ingestPending(created.id);
  return { kbId: created.id };
}

/** Commits a system prompt through MCP; the first commit points "production" at v1. */
async function arrangePrompt(): Promise<void> {
  await callTool(harness.client, 'create_prompt', { name: 'support' });
  await callTool(harness.client, 'commit_prompt_version', {
    prompt: 'support',
    model: chatModel,
    messages: [{ role: 'system', content: 'You answer support questions using the docs.' }],
  });
}

const last = (req: FakeChatRequest) => req.messages[req.messages.length - 1]!;

describe('knowledge tools', () => {
  it('points a base at several sitemaps, or at one', async () => {
    await arrangeBase();
    const urls = ['https://shop.example/sitemap-pages.xml', 'https://shop.example/sitemap-jobs.xml'];
    const set = await callTool(harness.client, 'set_knowledge_sitemap', { knowledge_base: 'Product docs', urls, max_pages: 50 });
    expect(summaryOf(set)).toBe(`Sitemap set to ${urls.join(', ')}; crawl queued.`);
    expect(payloadOf(set)).toMatchObject({ urls, url: urls[0], maxPages: 50 });

    const one = await callTool(harness.client, 'set_knowledge_sitemap', { knowledge_base: 'Product docs', url: urls[1] });
    expect(payloadOf(one)).toMatchObject({ urls: [urls[1]], maxPages: 50 });

    const both = await callToolExpectingError(harness.client, 'set_knowledge_sitemap', { knowledge_base: 'Product docs', url: urls[0], urls });
    expect(both).toMatch(/either url or urls/);
  });

  it('stores a document, shows it ready, and finds it by meaning', async () => {
    const created = await callTool(harness.client, 'create_knowledge_base', {
      name: 'Product docs',
      description: 'Refund and shipping policy',
      embedding_model: embedModel,
    });
    const kb = payloadOf<{ id: string; kind: string; embeddingModel: string }>(created);
    expect(kb).toMatchObject({ kind: 'documents', embeddingModel: embedModel });

    const added = await callTool(harness.client, 'add_knowledge_document', {
      knowledge_base: 'Product docs',
      filename: 'refunds.md',
      text: 'Refunds are accepted within 30 days of delivery.',
    });
    expect(summaryOf(added)).toBe('Added to "Product docs": "refunds.md" is pending.');

    await ingestPending(kb.id);

    const detail = await callTool(harness.client, 'get_knowledge_base', { knowledge_base: 'Product docs' });
    expect(summaryOf(detail)).toBe('Knowledge base "Product docs" (documents) — 1 document(s) [ready 1].');
    const { documents, sitemap } = payloadOf<{ documents: Array<{ id: string }>; sitemap: unknown }>(detail);
    expect(sitemap).toBeNull();

    const doc = payloadOf<{ text: string; status: string }>(
      await callTool(harness.client, 'get_knowledge_document', {
        knowledge_base: kb.id,
        document_id: documents[0].id,
      }),
    );
    expect(doc).toMatchObject({ status: 'ready', text: 'Refunds are accepted within 30 days of delivery.' });

    const found = await callTool(harness.client, 'search_knowledge_base', {
      knowledge_base: 'Product docs',
      query: 'refund window',
      top_k: 3,
    });
    expect(summaryOf(found)).toBe('1 hit(s).');
    const hits = payloadOf<{ data: Array<{ filename: string; content: string; score: number }> }>(found).data;
    expect(hits[0]).toMatchObject({ filename: 'refunds.md', content: 'Refunds are accepted within 30 days of delivery.' });
    expect(hits[0].score).toBeGreaterThan(0);

    const listed = payloadOf<{ data: Array<{ name: string; documentCount: number }> }>(
      await callTool(harness.client, 'list_knowledge_bases'),
    );
    expect(listed.data).toEqual([expect.objectContaining({ name: 'Product docs', documentCount: 1 })]);
  });

  it('uploads a file sent as base64 through the multipart path', async () => {
    const { kbId } = await arrangeBase();
    const text = '# Shipping\n\nShipping is free on orders over 50 EUR.';
    await callTool(harness.client, 'add_knowledge_document', {
      knowledge_base: 'Product docs',
      filename: 'shipping.md',
      content_base64: Buffer.from(text).toString('base64'),
    });

    const row = await prisma.knowledgeDocument.findFirstOrThrow({
      where: { knowledgeBaseId: kbId, filename: 'shipping.md' },
    });
    expect(row.text).toContain('Shipping is free on orders over 50 EUR.');
  });

  it('loads CSV text into a tables base and answers SQL over it', async () => {
    await callTool(harness.client, 'create_knowledge_base', { name: 'Prices', kind: 'tables' });
    const added = await callTool(harness.client, 'add_knowledge_document', {
      knowledge_base: 'Prices',
      filename: 'prices.csv',
      text: 'product,price\nkayak,40\ncanoe,55\n',
    });
    expect(summaryOf(added)).toBe('Added to "Prices": "prices.csv" is ready.');

    const detail = payloadOf<{ documents: Array<{ tableName: string }> }>(
      await callTool(harness.client, 'get_knowledge_base', { knowledge_base: 'Prices' }),
    );
    const table = detail.documents[0].tableName;

    const result = await callTool(harness.client, 'query_knowledge_table', {
      knowledge_base: 'Prices',
      sql: `SELECT product FROM "${table}" WHERE price > 50`,
    });
    expect(summaryOf(result)).toBe('1 row(s).');
    expect(payloadOf<{ rows: unknown[][] }>(result).rows).toEqual([['canoe']]);
  });

  it('refuses a chat model as the embedding model and names the ones that work', async () => {
    const error = await callToolExpectingError(harness.client, 'create_knowledge_base', {
      name: 'Wrong model',
      embedding_model: chatModel,
    });
    expect(error).toContain(`No embedding model named "${chatModel}"`);
    expect(error).toContain(`embedding models in this team: ${embedModel}`);
    expect(await prisma.knowledgeBase.count({ where: { teamId: harness.teamId } })).toBe(0);
  });

  it('list_models keeps one kind when asked', async () => {
    const text = await callTool(harness.client, 'list_models', { kind: 'embedding' });
    expect(summaryOf(text)).toBe('1 registered embedding model(s).');
    expect(payloadOf<Array<{ publicName: string }>>(text).map((m) => m.publicName)).toEqual([embedModel]);
  });
});

describe('agent tools', () => {
  it('builds an agent on a knowledge base by name, runs it, and continues the conversation', async () => {
    await arrangeBase();
    await arrangePrompt();

    const created = await callTool(harness.client, 'create_agent', {
      name: 'Support bot',
      prompt: 'support',
      model: chatModel,
      knowledge_bases: [{ knowledge_base: 'Product docs', top_k: 3 }],
    });
    expect(summaryOf(created)).toMatch(/^Created agent "Support bot" \([0-9a-f-]{36}\) — tools: search_product_docs\.$/);

    fake.onChat((req) =>
      last(req).role === 'tool'
        ? { content: 'You can return it within 30 days.' }
        : { toolCalls: [{ name: 'search_product_docs', arguments: { query: 'refund window' } }] },
    );
    const first = await callTool(harness.client, 'run_agent', {
      agent: 'Support bot',
      message: 'How long do I have to return something?',
      new_conversation: true,
    });
    const run = payloadOf<{ id: string; status: string; output: string; conversationId: string; traceId: string }>(first);
    expect(run).toMatchObject({ status: 'succeeded', output: 'You can return it within 30 days.' });
    expect(summaryOf(first)).toBe(
      `Run succeeded after 2 step(s) (run_id ${run.id}, trace_id ${run.traceId}, conversation_id ${run.conversationId}).`,
    );
    // The model was handed the stored chunk as the search result.
    const toolMsg = fake.chatRequests[1]!.messages.find((m) => m.role === 'tool')!;
    expect(String(toolMsg.content)).toContain('Refunds are accepted within 30 days of delivery.');

    fake.onChat(() => ({ content: 'Yes, unopened items too.' }));
    const second = payloadOf<{ conversationId: string; output: string }>(
      await callTool(harness.client, 'run_agent', {
        agent: 'Support bot',
        message: 'Even unopened items?',
        conversation_id: run.conversationId,
      }),
    );
    expect(second).toMatchObject({ conversationId: run.conversationId, output: 'Yes, unopened items too.' });
    // The second turn saw the first one.
    const replayed = fake.chatRequests[fake.chatRequests.length - 1]!.messages.map((m) => m.content);
    expect(replayed).toContain('How long do I have to return something?');

    const runs = await callTool(harness.client, 'list_agent_runs', { agent: 'Support bot' });
    expect(summaryOf(runs)).toBe('Showing 2 of 2 runs (page 1).');

    const detail = payloadOf<{ steps: Array<{ kind: string; name?: string }> }>(
      await callTool(harness.client, 'get_agent_run', { agent: 'Support bot', run_id: run.id }),
    );
    expect(detail.steps.map((s) => `${s.kind}:${s.name ?? ''}`)).toEqual(['llm:', 'tool:search_product_docs', 'llm:']);

    const trace = await callTool(harness.client, 'get_trace', { trace_id: run.traceId });
    expect(trace).toContain(run.traceId);
  });

  it('replaces the knowledge-base list and the model on update', async () => {
    await arrangeBase();
    await arrangePrompt();
    await callTool(harness.client, 'create_agent', {
      name: 'Support bot',
      prompt: 'support',
      knowledge_bases: [{ knowledge_base: 'Product docs' }],
    });

    const updated = await callTool(harness.client, 'update_agent', {
      agent: 'Support bot',
      max_steps: 3,
      model: chatModel,
      knowledge_bases: [],
    });
    expect(summaryOf(updated)).toMatch(/— no tools\.$/);
    expect(payloadOf<{ maxSteps: number; model: string }>(updated)).toMatchObject({ maxSteps: 3, model: chatModel });

    const listed = await callTool(harness.client, 'list_agents');
    expect(summaryOf(listed)).toBe('1 agent(s).');
    expect(payloadOf<{ data: Array<{ knowledgeBases: unknown[] }> }>(listed).data[0].knowledgeBases).toEqual([]);
  });

  it('reports a run refused before it starts as a tool error with the API code', async () => {
    const error = await callToolExpectingError(harness.client, 'run_agent', {
      agent: 'No such agent',
      message: 'hi',
    });
    expect(error).toContain('Status: 404');
  });
});

describe('read-only mode', () => {
  it('lists and reads knowledge and agents, but hides every tool that writes, runs or searches', async () => {
    const readOnly = await startHarness({ readOnly: true });
    try {
      const names = (await readOnly.client.listTools()).tools.map((t) => t.name);
      expect(names).toEqual(
        expect.arrayContaining([
          'list_knowledge_bases',
          'get_knowledge_base',
          'get_knowledge_document',
          'query_knowledge_table',
          'list_agents',
          'get_agent',
          'list_agent_runs',
          'get_agent_run',
        ]),
      );
      for (const hidden of [
        'create_knowledge_base',
        'add_knowledge_document',
        'search_knowledge_base',
        'create_agent',
        'run_agent',
      ]) {
        expect(names).not.toContain(hidden);
      }
    } finally {
      await readOnly.close();
    }
  });
});
