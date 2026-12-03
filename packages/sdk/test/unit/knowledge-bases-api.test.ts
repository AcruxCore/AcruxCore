import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { acruxcore } from '../../src/client';
import { acruxcoreError } from '../../src/error';

/**
 * Unit tests for `hub.knowledgeBases` and the agent CRUD methods on `hub.agents`: the
 * request each method sends and what it returns. The endpoints themselves are tested
 * against a real database in `apps/api/src/knowledge/` and `apps/api/src/agents/`.
 */

const KB = { id: 'kb-1', name: 'Trip itineraries', description: '', embeddingModelId: 'm-1', embeddingModel: 'embed', dimensions: 1536 };
const DOC = { id: 'doc-1', knowledgeBaseId: 'kb-1', filename: 'lapland.md', mimeType: 'text/markdown', status: 'pending', chunkCount: 0 };
const AGENT = { id: 'ag-1', name: 'Trip planner', knowledgeBases: [{ id: 'kb-1', name: 'Trip itineraries', toolName: 'search_trip_itineraries', topK: 3 }] };

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const noContent = () => new Response(null, { status: 204 });

describe('knowledgeBases', () => {
  let hub: acruxcore;
  const call = (i = 0) => {
    const [url, init] = vi.mocked(fetch).mock.calls[i] as [string, RequestInit];
    return { url: String(url), method: init.method, body: init.body, headers: init.headers as Record<string, string> };
  };

  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
    hub = new acruxcore({ apiKey: 'test-key', baseUrl: 'http://localhost:3000/api/v1', maxRetries: 0, retryInterval: 1 });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('create, list, get, update and delete call the knowledge-base routes', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(KB, 201))
      .mockResolvedValueOnce(json({ data: [KB] }))
      .mockResolvedValueOnce(json(KB))
      .mockResolvedValueOnce(json({ ...KB, description: 'Trips' }))
      .mockResolvedValueOnce(noContent());

    expect(await hub.knowledgeBases.create({ name: 'Trip itineraries', embeddingModelId: 'm-1', chunkSize: 400 })).toEqual(KB);
    expect(call(0)).toMatchObject({ url: 'http://localhost:3000/api/v1/knowledge-bases', method: 'POST' });
    expect(JSON.parse(call(0).body as string)).toEqual({ name: 'Trip itineraries', embeddingModelId: 'm-1', chunkSize: 400 });

    expect(await hub.knowledgeBases.list()).toEqual([KB]);
    expect(call(1)).toMatchObject({ url: 'http://localhost:3000/api/v1/knowledge-bases', method: 'GET' });

    expect(await hub.knowledgeBases.get('kb-1')).toEqual(KB);
    expect(call(2).url).toBe('http://localhost:3000/api/v1/knowledge-bases/kb-1');

    expect((await hub.knowledgeBases.update('kb-1', { description: 'Trips' })).description).toBe('Trips');
    expect(call(3)).toMatchObject({ url: 'http://localhost:3000/api/v1/knowledge-bases/kb-1', method: 'PATCH' });

    await hub.knowledgeBases.delete('kb-1');
    expect(call(4)).toMatchObject({ url: 'http://localhost:3000/api/v1/knowledge-bases/kb-1', method: 'DELETE' });
  });

  it('addText sends JSON and returns the stored documents', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(json({ data: [DOC] }, 201));
    expect(await hub.knowledgeBases.addText('kb-1', { filename: 'lapland.md', text: '# Lapland' })).toEqual([DOC]);
    expect(call()).toMatchObject({ url: 'http://localhost:3000/api/v1/knowledge-bases/kb-1/documents', method: 'POST' });
    expect(JSON.parse(call().body as string)).toEqual({ filename: 'lapland.md', text: '# Lapland' });
  });

  it('uploadFiles sends each file as multipart field "files", without a JSON content type', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(json({ data: [DOC, { ...DOC, id: 'doc-2', filename: 'guide.pdf' }] }, 201));

    const docs = await hub.knowledgeBases.uploadFiles('kb-1', [
      { filename: 'lapland.md', data: '# Lapland' },
      { filename: 'guide.pdf', data: new Uint8Array([37, 80, 68, 70]), contentType: 'application/pdf' },
    ]);

    expect(docs.map((d) => d.id)).toEqual(['doc-1', 'doc-2']);
    const sent = call();
    expect(sent).toMatchObject({ url: 'http://localhost:3000/api/v1/knowledge-bases/kb-1/documents', method: 'POST' });
    expect(sent.headers['Content-Type']).toBeUndefined();
    expect(sent.headers.Authorization).toBe('Bearer test-key');
    const form = sent.body as FormData;
    const files = form.getAll('files') as File[];
    expect(files.map((f) => f.name)).toEqual(['lapland.md', 'guide.pdf']);
    expect(await files[0]!.text()).toBe('# Lapland');
    expect(files[1]!.type).toBe('application/pdf');
    expect(new Uint8Array(await files[1]!.arrayBuffer())).toEqual(new Uint8Array([37, 80, 68, 70]));
  });

  it('lists, deletes and reprocesses documents', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(json({ data: [DOC] })).mockResolvedValueOnce(noContent()).mockResolvedValueOnce(json({ ...DOC, status: 'pending' }));
    expect(await hub.knowledgeBases.listDocuments('kb-1')).toEqual([DOC]);
    expect(call(0).url).toBe('http://localhost:3000/api/v1/knowledge-bases/kb-1/documents');
    await hub.knowledgeBases.deleteDocument('kb-1', 'doc-1');
    expect(call(1)).toMatchObject({ url: 'http://localhost:3000/api/v1/knowledge-bases/kb-1/documents/doc-1', method: 'DELETE' });
    expect((await hub.knowledgeBases.reprocessDocument('kb-1', 'doc-1')).status).toBe('pending');
    expect(call(2)).toMatchObject({ url: 'http://localhost:3000/api/v1/knowledge-bases/kb-1/documents/doc-1/reprocess', method: 'POST' });
  });

  it('search returns the scored chunks', async () => {
    const hit = { chunkId: 'c-1', documentId: 'doc-1', filename: 'lapland.md', content: 'Season: winter', score: 0.61 };
    vi.mocked(fetch).mockResolvedValueOnce(json({ data: [hit] }));
    expect(await hub.knowledgeBases.search('kb-1', 'winter trip', { topK: 3 })).toEqual([hit]);
    expect(call()).toMatchObject({ url: 'http://localhost:3000/api/v1/knowledge-bases/kb-1/search', method: 'POST' });
    expect(JSON.parse(call().body as string)).toEqual({ query: 'winter trip', topK: 3 });
  });

  it('create takes kind and chunkStrategy; a tables base sends no model', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(json(KB, 201)).mockResolvedValueOnce(json({ ...KB, kind: 'tables', embeddingModelId: null }, 201));
    await hub.knowledgeBases.create({ name: 'Docs', embeddingModelId: 'm-1', chunkStrategy: 'markdown' });
    expect(JSON.parse(call(0).body as string)).toEqual({ name: 'Docs', embeddingModelId: 'm-1', chunkStrategy: 'markdown' });
    const tables = await hub.knowledgeBases.create({ kind: 'tables', name: 'Cities' });
    expect(JSON.parse(call(1).body as string)).toEqual({ kind: 'tables', name: 'Cities' });
    expect(tables.embeddingModelId).toBeNull();
  });

  it('update returns reingesting and accepts chunkStrategy', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(json({ ...KB, chunkStrategy: 'fixed', reingesting: 2 }));
    const kb = await hub.knowledgeBases.update('kb-1', { chunkStrategy: 'fixed' });
    expect(kb.reingesting).toBe(2);
    expect(JSON.parse(call().body as string)).toEqual({ chunkStrategy: 'fixed' });
  });

  it('getDocument, updateDocument and listChunks call the document routes', async () => {
    const chunk = { id: 'c-1', position: 0, content: 'hi', tokenCount: 1, edited: false };
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ ...DOC, text: 'hello' }))
      .mockResolvedValueOnce(json({ ...DOC, searchUsesPreviousVersion: true }))
      .mockResolvedValueOnce(json({ data: [chunk] }));
    expect((await hub.knowledgeBases.getDocument('kb-1', 'doc-1')).text).toBe('hello');
    expect(call(0)).toMatchObject({ url: 'http://localhost:3000/api/v1/knowledge-bases/kb-1/documents/doc-1', method: 'GET' });
    const updated = await hub.knowledgeBases.updateDocument('kb-1', 'doc-1', { text: 'new' });
    expect(updated.searchUsesPreviousVersion).toBe(true);
    expect(call(1)).toMatchObject({ url: 'http://localhost:3000/api/v1/knowledge-bases/kb-1/documents/doc-1', method: 'PATCH' });
    expect(JSON.parse(call(1).body as string)).toEqual({ text: 'new' });
    expect(await hub.knowledgeBases.listChunks('kb-1', 'doc-1')).toEqual([chunk]);
    expect(call(2).url).toBe('http://localhost:3000/api/v1/knowledge-bases/kb-1/documents/doc-1/chunks');
  });

  it('updateChunk and deleteChunk call the chunk route', async () => {
    const chunk = { id: 'c-1', position: 0, content: 'fixed', tokenCount: 1, edited: true };
    vi.mocked(fetch).mockResolvedValueOnce(json(chunk)).mockResolvedValueOnce(noContent());
    expect(await hub.knowledgeBases.updateChunk('kb-1', 'doc-1', 'c-1', 'fixed')).toEqual(chunk);
    expect(call(0)).toMatchObject({ url: 'http://localhost:3000/api/v1/knowledge-bases/kb-1/documents/doc-1/chunks/c-1', method: 'PATCH' });
    expect(JSON.parse(call(0).body as string)).toEqual({ content: 'fixed' });
    await hub.knowledgeBases.deleteChunk('kb-1', 'doc-1', 'c-1');
    expect(call(1)).toMatchObject({ url: 'http://localhost:3000/api/v1/knowledge-bases/kb-1/documents/doc-1/chunks/c-1', method: 'DELETE' });
  });

  it('row methods send expectedHash (query string on delete) and listRows pages', async () => {
    const page = { columns: [{ name: 'city', type: 'VARCHAR' }], rows: [['Oulu']], rowCount: 1, truncated: false, contentHash: 'h1' };
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(page))
      .mockResolvedValueOnce(json({ ...DOC, contentHash: 'h2' }, 201))
      .mockResolvedValueOnce(json({ ...DOC, contentHash: 'h3' }))
      .mockResolvedValueOnce(json({ ...DOC, contentHash: 'h4' }));
    const base = 'http://localhost:3000/api/v1/knowledge-bases/kb-1/documents/doc-1/rows';
    expect(await hub.knowledgeBases.listRows('kb-1', 'doc-1', { limit: 10, offset: 20 })).toEqual(page);
    expect(call(0)).toMatchObject({ url: `${base}?limit=10&offset=20`, method: 'GET' });
    await hub.knowledgeBases.addRow('kb-1', 'doc-1', { city: 'Rovaniemi' }, 'h1');
    expect(call(1)).toMatchObject({ url: base, method: 'POST' });
    expect(JSON.parse(call(1).body as string)).toEqual({ values: { city: 'Rovaniemi' }, expectedHash: 'h1' });
    await hub.knowledgeBases.updateRow('kb-1', 'doc-1', 3, { city: 'Espoo' }, 'h2');
    expect(call(2)).toMatchObject({ url: `${base}/3`, method: 'PATCH' });
    expect(JSON.parse(call(2).body as string)).toEqual({ values: { city: 'Espoo' }, expectedHash: 'h2' });
    expect((await hub.knowledgeBases.deleteRow('kb-1', 'doc-1', 3, 'h3 /x')).contentHash).toBe('h4');
    expect(call(3)).toMatchObject({ url: `${base}/3?expectedHash=h3%20%2Fx`, method: 'DELETE' });
  });

  it('listRows builds its query string without URLSearchParams.size (absent before Node 18.16)', async () => {
    vi.spyOn(URLSearchParams.prototype, 'size', 'get').mockReturnValue(undefined as unknown as number);
    vi.mocked(fetch).mockResolvedValueOnce(json({ columns: [], rows: [], rowCount: 0, truncated: false, contentHash: 'h' }));
    await hub.knowledgeBases.listRows('kb-1', 'doc-1', { limit: 5, offset: 10 });
    expect(call().url).toBe('http://localhost:3000/api/v1/knowledge-bases/kb-1/documents/doc-1/rows?limit=5&offset=10');
    vi.restoreAllMocks();
  });

  it('listRows without options sends no query string', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(json({ columns: [], rows: [], rowCount: 0, truncated: false, contentHash: 'h' }));
    await hub.knowledgeBases.listRows('kb-1', 'doc-1');
    expect(call().url).toBe('http://localhost:3000/api/v1/knowledge-bases/kb-1/documents/doc-1/rows');
  });

  it('query posts the SQL and returns the result', async () => {
    const result = { columns: [{ name: 'n', type: 'BIGINT' }], rows: [[3]], rowCount: 1, truncated: false };
    vi.mocked(fetch).mockResolvedValueOnce(json(result));
    expect(await hub.knowledgeBases.query('kb-1', 'SELECT 3 AS n')).toEqual(result);
    expect(call()).toMatchObject({ url: 'http://localhost:3000/api/v1/knowledge-bases/kb-1/query', method: 'POST' });
    expect(JSON.parse(call().body as string)).toEqual({ sql: 'SELECT 3 AS n' });
  });

  it('search sends rerank and decider settings; searchDetailed also returns dropped and stages', async () => {
    const hit = { chunkId: 'c-1', documentId: 'doc-1', filename: 'a.md', content: 'x', score: 0.5, rerankScore: 0.9, decision: 0.8 };
    const dropped = { ...hit, chunkId: 'c-2', decision: 0.1 };
    const body = { data: [hit], dropped: [dropped], stages: { rerank: { ok: true }, decide: { ok: false, error: 'down' } } };
    vi.mocked(fetch).mockResolvedValueOnce(json(body)).mockResolvedValueOnce(json(body));
    const opts = { topK: 4, rerankModelId: 'm-rr', deciderModelId: 'm-9', deciderThreshold: 0.6 };
    expect(await hub.knowledgeBases.search('kb-1', 'q', opts)).toEqual([hit]);
    expect(JSON.parse(call(0).body as string)).toEqual({ query: 'q', topK: 4, rerankModelId: 'm-rr', deciderModelId: 'm-9', deciderThreshold: 0.6 });
    expect(await hub.knowledgeBases.searchDetailed('kb-1', 'q', opts)).toEqual({ hits: [hit], dropped: [dropped], stages: body.stages });
  });

  it('searchDetailed tolerates a response without dropped or stages', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(json({ data: [] }));
    expect(await hub.knowledgeBases.searchDetailed('kb-1', 'q')).toEqual({ hits: [], dropped: [], stages: {} });
  });

  it('uploadFiles sends a .docx, .csv and .xlsx under the filename and content type it was given', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(json({ data: [DOC] }, 201));
    const docx = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    const xlsx = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    await hub.knowledgeBases.uploadFiles('kb-1', [
      { filename: 'a.docx', data: new Uint8Array([80, 75]), contentType: docx },
      { filename: 'b.csv', data: 'x\n1', contentType: 'text/csv' },
      { filename: 'c.xlsx', data: new Uint8Array([80, 75]), contentType: xlsx },
    ]);
    const files = (call().body as FormData).getAll('files') as File[];
    expect(files.map((f) => [f.name, f.type])).toEqual([['a.docx', docx], ['b.csv', 'text/csv'], ['c.xlsx', xlsx]]);
  });

  it('throws the API error with its status and code', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(json({ error: { code: 'EMBEDDING_PROBE_FAILED', message: 'Could not embed with this model' } }, 400));
    const err = await hub.knowledgeBases.create({ name: 'x', embeddingModelId: 'chat-model' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(acruxcoreError);
    expect(err).toMatchObject({ statusCode: 400, body: { error: { code: 'EMBEDDING_PROBE_FAILED' } } });
  });
});

describe('agents CRUD', () => {
  let hub: acruxcore;
  const call = (i = 0) => {
    const [url, init] = vi.mocked(fetch).mock.calls[i] as [string, RequestInit];
    return { url: String(url), method: init.method, body: init.body };
  };

  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
    hub = new acruxcore({ apiKey: 'test-key', baseUrl: 'http://localhost:3000/api/v1', maxRetries: 0, retryInterval: 1 });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('create, list, get, update and delete call the agent routes', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json(AGENT, 201))
      .mockResolvedValueOnce(json({ data: [AGENT] }))
      .mockResolvedValueOnce(json(AGENT))
      .mockResolvedValueOnce(json({ ...AGENT, maxSteps: 4 }))
      .mockResolvedValueOnce(noContent());

    const input = { name: 'Trip planner', promptId: 'p-1', modelId: 'm-1', knowledgeBases: [{ knowledgeBaseId: 'kb-1', topK: 3 }] };
    expect(await hub.agents.create(input)).toEqual(AGENT);
    expect(call(0)).toMatchObject({ url: 'http://localhost:3000/api/v1/agents', method: 'POST' });
    expect(JSON.parse(call(0).body as string)).toEqual(input);

    expect(await hub.agents.list()).toEqual([AGENT]);
    expect(await hub.agents.get('ag-1')).toEqual(AGENT);
    expect(call(2).url).toBe('http://localhost:3000/api/v1/agents/ag-1');

    expect((await hub.agents.update('ag-1', { maxSteps: 4 })).maxSteps).toBe(4);
    expect(call(3)).toMatchObject({ url: 'http://localhost:3000/api/v1/agents/ag-1', method: 'PATCH' });
    expect(JSON.parse(call(3).body as string)).toEqual({ maxSteps: 4 });

    await hub.agents.delete('ag-1');
    expect(call(4)).toMatchObject({ url: 'http://localhost:3000/api/v1/agents/ag-1', method: 'DELETE' });
  });

  it('agent knowledge bases carry rerank and decider settings both ways', async () => {
    const kb = {
      id: 'kb-1', name: 'T', toolName: 'search_t', topK: 3, rerankModelId: 'm-rr', rerankModel: 'jina-v3',
      deciderModelId: 'm-9', deciderModel: 'judge', deciderThreshold: 0.7,
    };
    vi.mocked(fetch).mockResolvedValueOnce(json({ ...AGENT, knowledgeBases: [kb] }, 201));
    const ref = { knowledgeBaseId: 'kb-1', topK: 3, rerankModelId: 'm-rr', deciderModelId: 'm-9', deciderThreshold: 0.7 };
    const agent = await hub.agents.create({ name: 'a', promptId: 'p-1', knowledgeBases: [ref] });
    expect(JSON.parse(call(0).body as string).knowledgeBases).toEqual([ref]);
    expect(agent.knowledgeBases[0]).toMatchObject({ rerankModelId: 'm-rr', rerankModel: 'jina-v3', deciderModel: 'judge', deciderThreshold: 0.7 });
  });

  it('agents.update sends per-base rerank and decider settings, null turning a stage off', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(json(AGENT));
    const ref = { knowledgeBaseId: 'kb-1', rerankModelId: null, deciderModelId: 'm-9', deciderThreshold: 0.4 };
    await hub.agents.update('ag-1', { knowledgeBases: [ref] });
    expect(call(0)).toMatchObject({ url: 'http://localhost:3000/api/v1/agents/ag-1', method: 'PATCH' });
    expect(JSON.parse(call(0).body as string)).toEqual({ knowledgeBases: [ref] });
  });

  it('listRuns pages through runs and getRun fetches one', async () => {
    const run = { id: 'run-1', agentId: 'ag-1', status: 'succeeded' };
    vi.mocked(fetch).mockResolvedValueOnce(json({ data: [run], total: 1, page: 2, limit: 10 })).mockResolvedValueOnce(json(run));
    expect(await hub.agents.listRuns('ag-1', { page: 2, limit: 10 })).toEqual({ data: [run], total: 1, page: 2, limit: 10 });
    expect(call(0).url).toBe('http://localhost:3000/api/v1/agents/ag-1/runs?page=2&limit=10');
    expect(await hub.agents.getRun('ag-1', 'run-1')).toEqual(run);
    expect(call(1).url).toBe('http://localhost:3000/api/v1/agents/ag-1/runs/run-1');
  });
});
