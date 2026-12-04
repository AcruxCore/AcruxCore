import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type request from 'supertest';
import { randomUUID } from 'node:crypto';
import { allowLoopbackForTests, resetSsrfAllowlist } from '../tools/execute/safe-fetch';

/** One chat-completions request body the fake received (OpenAI shape). */
export interface FakeChatRequest {
  model: string;
  messages: Array<{ role: string; content: unknown; tool_calls?: unknown[]; tool_call_id?: string }>;
  tools?: Array<{ type: 'function'; function: { name: string } }>;
  /** OpenRouter's provider routing preferences; the free plan's managed calls send `{ data_collection: 'deny' }`. */
  provider?: unknown;
  /** The output cap as sent; an `openai_compatible` connection sends `max_tokens`. */
  max_tokens?: number;
}

/** One embeddings request body the fake received (OpenAI shape). */
export interface FakeEmbedRequest {
  model: string;
  input: string[];
  /** OpenRouter's provider routing preferences, as on {@link FakeChatRequest}. */
  provider?: unknown;
}

/** What a scripted embeddings handler returns for one text: its vector, null (HTTP 500) or an HTTP failure. */
export type FakeEmbedVector = number[] | null | { status: number; body: unknown };

/** What a scripted chat handler returns: assistant text, tool calls, or an HTTP failure. */
export type FakeChatReply =
  | { content: string; toolCalls?: undefined }
  | { content?: string | null; toolCalls: Array<{ name: string; arguments: Record<string, unknown> }> }
  | { status: number; body: unknown };

/**
 * The paid-provider fake every phase-6 test shares: a local OpenAI-compatible server for
 * `/chat/completions` and `/embeddings`. The only thing the project's testing rules let a
 * test fake.
 *
 * Embeddings default to a 32-dimension hashed bag of words, so texts sharing words score
 * close and the vector search can be asserted without a real model.
 *
 * It also answers `POST /v1/rerank` (the shape Jina and OpenRouter share) and
 * `POST /alpha/decisions` (OpenRouter Decisions shape).
 * - Rerank default: each document's score is the number of distinct words (3+ letters,
 *   case-insensitive) it shares with the query; results are best first (ties keep input
 *   order), cut to `top_n`.
 * - Decide default: question `c<n>` is about passage `[n]` in `state` (passages start with
 *   `[n] `). It answers `noul = 0.9` when that passage shares a word (3+ letters,
 *   case-insensitive) with the `Search query:` line or the `User's message:` line of
 *   `state`, else `0.1`.
 */
export interface FakeProvider {
  /** `http://localhost:<port>/v1`, ready to be a connection's `base_url`. */
  baseUrl: string;
  /** Every chat request received, oldest first. */
  chatRequests: FakeChatRequest[];
  /** Every embeddings request received, oldest first. */
  embedRequests: FakeEmbedRequest[];
  /**
   * The Authorization header of each chat request, index for index with `chatRequests`: which
   * key a call was sent with (ours for a managed model, the team's for its own). Recorded before
   * the chat script runs, so a script can echo it.
   */
  chatAuthorizations: string[];
  /** The Authorization header of each embeddings request, index for index with `embedRequests`. */
  embedAuthorizations: string[];
  /** Replace the chat script. Default answers `"ok"`. */
  onChat(fn: (req: FakeChatRequest) => FakeChatReply | Promise<FakeChatReply>): void;
  /**
   * Replace the answer to `GET /models`. Default lists `fake-chat`, `fake-embed` and `fake-decide`
   * with 200; return `{ status, body }` to fail it, for example 401 for a key the provider rejects.
   */
  onModels(fn: (() => { status: number; body: unknown }) | null): void;
  /**
   * Replace the answer to `GET /key` (OpenRouter's "does this key exist" route). Default 200;
   * return `{ status, body }` to fail it, for example 401 for a made-up key.
   */
  onKey(fn: (() => { status: number; body: unknown }) | null): void;
  /**
   * Replace the embeddings script; return null to answer with an HTTP 500, or `{ status, body }`
   * to fail with that status (for example 402 for a key out of credit). May be async: the fake
   * awaits it before answering.
   */
  onEmbed(fn: ((text: string) => FakeEmbedVector | Promise<FakeEmbedVector>) | null): void;
  /**
   * Every rerank request received, oldest first. `auth` is the Authorization header;
   * `headers` holds every request header, lower-cased, for a connection's own headers.
   */
  rerankRequests: Array<{
    model: string;
    query: string;
    documents: string[];
    top_n?: number;
    auth: string;
    headers: http.IncomingHttpHeaders;
  }>;
  /** Every decisions request received, oldest first. */
  decisionRequests: Array<{
    model: string;
    state: string;
    questions: Record<string, { type: string; instructions: string }>;
    auth: string;
  }>;
  /** Replace the rerank script; return null to answer with an HTTP 500. */
  onRerank(fn: ((query: string, documents: string[]) => number[] | null) | null): void;
  /**
   * Replace every field of the rerank answer except `results`. Default (or null) is Jina's
   * `{ model, object: 'list', usage: { total_tokens: <document count> } }`. OpenRouter's has
   * `usage: { search_units, cost }` or `usage: { total_tokens, cost }`; Cohere's has
   * `meta: { billed_units: { search_units } }` or `meta: { billed_units: { input_tokens } }`.
   */
  onRerankEnvelope(fn: ((documents: string[]) => Record<string, unknown>) | null): void;
  /** Replace the decide script (probability per question id); return null to answer with an HTTP 500. */
  onDecide(fn: ((state: string, questions: Record<string, string>) => Record<string, number> | null) | null): void;
  /** Forget recorded requests and restore all default scripts. */
  reset(): void;
  close(): Promise<void>;
}

/** Dimensions of {@link wordVector}. */
export const FAKE_EMBED_DIMENSIONS = 32;

/**
 * A 32-dimension hashed bag of words, keyed on each word's first three letters so "cat"
 * and "cats" land together. Deterministic, and texts sharing words score close, which is
 * all a retrieval test needs.
 *
 * @param text - Any text.
 * @returns Word-stem counts, with a small constant so an empty text is not a zero vector.
 */
export function wordVector(text: string): number[] {
  const v = new Array<number>(FAKE_EMBED_DIMENSIONS).fill(0.01);
  for (const word of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    const stem = word.slice(0, 3);
    let h = 0;
    for (const ch of stem) h = (h * 31 + ch.charCodeAt(0)) % FAKE_EMBED_DIMENSIONS;
    v[h]! += 1;
  }
  return v;
}

const wordsOf = (text: string): Set<string> => new Set((text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => w.length >= 3));

/** Rerank default: shared-word count with the query, one score per document. */
function defaultRerank(query: string, documents: string[]): number[] {
  const q = wordsOf(query);
  return documents.map((d) => [...wordsOf(d)].filter((w) => q.has(w)).length);
}

/** Decide default: 0.9 when passage `[n]` shares a word with the query/user-message lines, else 0.1. */
function defaultDecide(state: string, questions: Record<string, string>): Record<string, number> {
  const lines = state.split('\n');
  const asked = lines
    .filter((l) => l.startsWith('Search query:') || l.startsWith("User's message:"))
    .join(' ');
  const q = wordsOf(asked);
  const out: Record<string, number> = {};
  for (const id of Object.keys(questions)) {
    const n = /^c(\d+)$/.exec(id)?.[1];
    const start = n ? lines.findIndex((l) => l.startsWith(`[${n}] `)) : -1;
    let passage = '';
    if (start >= 0) {
      passage = lines[start]!.slice(`[${n}] `.length);
      for (let i = start + 1; i < lines.length && !/^\[\d+\] /.test(lines[i]!); i++) passage += ` ${lines[i]}`;
    }
    out[id] = [...wordsOf(passage)].some((w) => q.has(w)) ? 0.9 : 0.1;
  }
  return out;
}

/**
 * Starts the fake on a random port and allows loopback in the SSRF guard.
 *
 * @returns A running {@link FakeProvider}; call `close()` in `afterAll`.
 */
export async function startFakeProvider(): Promise<FakeProvider> {
  allowLoopbackForTests();
  const defaultChat = (): FakeChatReply => ({ content: 'ok' });
  let chat: (req: FakeChatRequest) => FakeChatReply | Promise<FakeChatReply> = defaultChat;
  let models: (() => { status: number; body: unknown }) | null = null;
  let keyRoute: (() => { status: number; body: unknown }) | null = null;
  let embed: ((text: string) => FakeEmbedVector | Promise<FakeEmbedVector>) | null = wordVector;
  let rerank: ((query: string, documents: string[]) => number[] | null) | null = defaultRerank;
  let rerankEnvelope: ((documents: string[]) => Record<string, unknown>) | null = null;
  let decide: ((state: string, questions: Record<string, string>) => Record<string, number> | null) | null = defaultDecide;
  const rerankRequests: FakeProvider['rerankRequests'] = [];
  const decisionRequests: FakeProvider['decisionRequests'] = [];
  const chatRequests: FakeChatRequest[] = [];
  const embedRequests: FakeEmbedRequest[] = [];
  const chatAuthorizations: string[] = [];
  const embedAuthorizations: string[] = [];

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      void (async () => {
        const body = JSON.parse(raw || '{}');
        const send = (status: number, payload: unknown): void => {
          res.writeHead(status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(payload));
        };
        const auth = String(req.headers.authorization ?? '');
        if (req.method === 'GET' && req.url?.split('?')[0].endsWith('/models')) {
          const reply = models
            ? models()
            : { status: 200, body: { object: 'list', data: ['fake-chat', 'fake-embed', 'fake-decide'].map((id) => ({ id })) } };
          return send(reply.status, reply.body);
        }
        if (req.method === 'GET' && req.url?.split('?')[0].endsWith('/key')) {
          const reply = keyRoute ? keyRoute() : { status: 200, body: { data: { label: 'fake' } } };
          return send(reply.status, reply.body);
        }
        if (req.url?.endsWith('/rerank')) {
          rerankRequests.push({ ...body, auth, headers: req.headers });
          const scores = rerank ? rerank(body.query, body.documents) : null;
          if (!scores) return send(500, { detail: 'rerank backend down' });
          const ranked = scores
            .map((relevance_score, index) => ({ index, relevance_score, document: { text: body.documents[index] } }))
            .sort((a, b) => b.relevance_score - a.relevance_score || a.index - b.index)
            .slice(0, body.top_n ?? scores.length);
          const envelope = rerankEnvelope
            ? rerankEnvelope(body.documents)
            : { model: body.model, object: 'list', usage: { total_tokens: body.documents.length } };
          return send(200, { ...envelope, results: ranked });
        }
        if (req.url?.endsWith('/alpha/decisions')) {
          decisionRequests.push({ ...body, auth });
          const instructions = Object.fromEntries(
            Object.entries(body.questions as Record<string, { instructions: string }>).map(([id, q]) => [id, q.instructions]),
          );
          const probs = decide ? decide(body.state, instructions) : null;
          if (!probs) return send(500, { error: { message: 'decisions backend down', code: 500 } });
          return send(200, {
            model: `${body.model}-20261014`,
            answers: Object.fromEntries(Object.entries(probs).map(([id, noul]) => [id, { type: 'noul', noul }])),
            usage: { input_tokens: 336, output_tokens: 38, cost: 0.000014112 },
            id: `gen-dec-${randomUUID()}`,
            provider: 'FakeProvider',
          });
        }
        if (req.url?.endsWith('/embeddings')) {
          embedRequests.push(body);
          embedAuthorizations.push(auth);
          const vectors = await Promise.all((body.input as string[]).map(async (t) => (embed ? embed(t) : null)));
          const failure = vectors.find((v): v is { status: number; body: unknown } => v !== null && !Array.isArray(v));
          if (failure) return send(failure.status, failure.body);
          if (vectors.some((v) => v === null)) return send(500, { error: { message: 'embedding backend down' } });
          return send(200, {
            object: 'list',
            model: body.model,
            data: vectors.map((embedding, index) => ({ object: 'embedding', index, embedding })),
            usage: { prompt_tokens: (body.input as string[]).length, total_tokens: (body.input as string[]).length },
          });
        }
        chatRequests.push(body);
        chatAuthorizations.push(auth);
        const reply = await chat(body);
        if ('status' in reply) return send(reply.status, reply.body);
        const toolCalls = reply.toolCalls?.map((c) => ({
          id: `call_${randomUUID().slice(0, 8)}`,
          type: 'function',
          function: { name: c.name, arguments: JSON.stringify(c.arguments) },
        }));
        return send(200, {
          id: `gen-${randomUUID()}`,
          object: 'chat.completion',
          model: body.model,
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: reply.content ?? null, ...(toolCalls ? { tool_calls: toolCalls } : {}) },
              finish_reason: toolCalls ? 'tool_calls' : 'stop',
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        });
      })();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const baseUrl = `http://localhost:${(server.address() as AddressInfo).port}/v1`;

  return {
    baseUrl,
    chatRequests,
    embedRequests,
    chatAuthorizations,
    embedAuthorizations,
    rerankRequests,
    decisionRequests,
    onRerank: (fn) => {
      rerank = fn;
    },
    onRerankEnvelope: (fn) => {
      rerankEnvelope = fn;
    },
    onDecide: (fn) => {
      decide = fn;
    },
    onChat: (fn) => {
      chat = fn;
    },
    onKey: (fn) => {
      keyRoute = fn;
    },
    onModels: (fn) => {
      models = fn;
    },
    onEmbed: (fn) => {
      embed = fn;
    },
    reset: () => {
      chatRequests.length = 0;
      embedRequests.length = 0;
      chatAuthorizations.length = 0;
      embedAuthorizations.length = 0;
      rerankRequests.length = 0;
      decisionRequests.length = 0;
      rerank = defaultRerank;
      rerankEnvelope = null;
      decide = defaultDecide;
      chat = defaultChat;
      models = null;
      keyRoute = null;
      embed = wordVector;
    },
    close: async () => {
      resetSsrfAllowlist();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/**
 * Registers an OpenAI-compatible connection to the fake plus a chat model, an
 * embedding model and a decision model on it, each with its matching `kind`. The connection
 * is left unverified (see the comment in the body), so the team stays on the free plan.
 *
 * @param agent - An authenticated supertest agent.
 * @param fake - The running fake.
 * @returns The three models' ids and public names.
 */
export async function registerFakeModels(
  agent: ReturnType<typeof request.agent>,
  fake: FakeProvider,
): Promise<{
  chatModel: string;
  chatModelId: string;
  embedModel: string;
  embedModelId: string;
  decideModel: string;
  decideModelId: string;
}> {
  // The key is left untested: saving a connection tests it with GET /models, and a tested own key
  // would end the team's free plan, which these helper callers do not mean to do.
  fake.onModels(() => ({ status: 401, body: { error: { message: 'key not tested in this helper' } } }));
  const conn = await agent
    .post('/api/v1/gateway/connections')
    .send({ provider: 'openai_compatible', label: 'fake', apiKey: 'sk-fake-00000000000AB12', config: { base_url: fake.baseUrl } })
    .expect(201);
  fake.onModels(null);
  const chat = await agent
    .post('/api/v1/gateway/models')
    .send({ kind: 'chat', publicName: `chat-${randomUUID().slice(0, 8)}`, upstreamModel: 'fake-chat', credentialId: conn.body.id, inputPricePerM: 1, outputPricePerM: 2 })
    .expect(201);
  const emb = await agent
    .post('/api/v1/gateway/models')
    .send({ publicName: `emb-${randomUUID().slice(0, 8)}`, upstreamModel: 'fake-embed', credentialId: conn.body.id, inputPricePerM: 0.02, outputPricePerM: 0, kind: 'embedding' })
    .expect(201);
  const dec = await agent
    .post('/api/v1/gateway/models')
    .send({ publicName: `dec-${randomUUID().slice(0, 8)}`, upstreamModel: 'fake-decide', credentialId: conn.body.id, kind: 'decision' })
    .expect(201);
  return {
    chatModel: chat.body.publicName,
    chatModelId: chat.body.id,
    embedModel: emb.body.publicName,
    embedModelId: emb.body.id,
    decideModel: dec.body.publicName,
    decideModelId: dec.body.id,
  };
}

/** The team key {@link registerFakeReranker} stores on its Jina connection. */
export const FAKE_JINA_KEY = 'jina-team-key-0000AB12';

/**
 * Registers a Jina connection pointed at the fake (its `/v1/rerank`) and a rerank model on it,
 * priced at $0.02 per 1M input tokens. Rerank runs on the team's own connection (phase-6 FAQ Q8).
 *
 * @param agent - An authenticated supertest agent.
 * @param fake - The running fake.
 * @param upstreamModel - The Jina model id sent upstream.
 * @returns The rerank model's id and public name, and the connection's id.
 */
export async function registerFakeReranker(
  agent: ReturnType<typeof request.agent>,
  fake: FakeProvider,
  upstreamModel = 'jina-reranker-v3',
): Promise<{ rerankModel: string; rerankModelId: string; jinaConnectionId: string }> {
  const conn = await agent
    .post('/api/v1/gateway/connections')
    .send({ provider: 'jina', label: 'jina', apiKey: FAKE_JINA_KEY, config: { base_url: fake.baseUrl } })
    .expect(201);
  const model = await agent
    .post('/api/v1/gateway/models')
    .send({ publicName: `rerank-${randomUUID().slice(0, 8)}`, upstreamModel, credentialId: conn.body.id, inputPricePerM: 0.02, kind: 'rerank' })
    .expect(201);
  return { rerankModel: model.body.publicName, rerankModelId: model.body.id, jinaConnectionId: conn.body.id };
}

/** The key {@link registerFakeOpenRouterReranker} stores on its OpenAI-compatible connection. */
export const FAKE_OPENROUTER_KEY = 'sk-or-v1-fake-0000000000CD34';

/**
 * Registers an OpenAI-compatible connection pointed at the fake, as an OpenRouter connection is,
 * with one header of its own (`X-Title`), and a rerank model on it. Unpriced by default, since an
 * OpenRouter reranker's answer reports what the call cost.
 *
 * @param agent - An authenticated supertest agent.
 * @param fake - The running fake.
 * @param opts - `upstreamModel` (default `cohere/rerank-v3.5`) and an optional input price per 1M tokens.
 * @returns The rerank model's id and public name, and the connection's id.
 */
export async function registerFakeOpenRouterReranker(
  agent: ReturnType<typeof request.agent>,
  fake: FakeProvider,
  opts: { upstreamModel?: string; inputPricePerM?: number } = {},
): Promise<{ rerankModel: string; rerankModelId: string; connectionId: string }> {
  const conn = await agent
    .post('/api/v1/gateway/connections')
    .send({
      provider: 'openai_compatible',
      label: 'OpenRouter',
      apiKey: FAKE_OPENROUTER_KEY,
      config: { base_url: fake.baseUrl, headers: { 'X-Title': 'AcruxCore tests' } },
    })
    .expect(201);
  const model = await agent
    .post('/api/v1/gateway/models')
    .send({
      publicName: `or-rerank-${randomUUID().slice(0, 8)}`,
      upstreamModel: opts.upstreamModel ?? 'cohere/rerank-v3.5',
      credentialId: conn.body.id,
      ...(opts.inputPricePerM === undefined ? {} : { inputPricePerM: opts.inputPricePerM }),
      kind: 'rerank',
    })
    .expect(201);
  return { rerankModel: model.body.publicName, rerankModelId: model.body.id, connectionId: conn.body.id };
}

/** The team key {@link registerFakeCohereReranker} stores on its Cohere connection. */
export const FAKE_COHERE_KEY = 'cohere-team-key-0000EF56';

/**
 * Registers a Cohere connection pointed at the fake (its `/v1/rerank`) and a rerank model on
 * it. Cohere's answer states billed search units or input tokens but no cost, so the model's
 * own prices are what price a call.
 *
 * @param agent - An authenticated supertest agent.
 * @param fake - The running fake.
 * @param opts - `upstreamModel` (default `rerank-v3.5`), and the optional prices: USD per 1,000
 *   searches and USD per 1M input tokens.
 * @returns The rerank model's id and public name, and the connection's id.
 */
export async function registerFakeCohereReranker(
  agent: ReturnType<typeof request.agent>,
  fake: FakeProvider,
  opts: { upstreamModel?: string; searchPricePerK?: number; inputPricePerM?: number } = {},
): Promise<{ rerankModel: string; rerankModelId: string; connectionId: string }> {
  const conn = await agent
    .post('/api/v1/gateway/connections')
    .send({ provider: 'cohere', label: 'Cohere', apiKey: FAKE_COHERE_KEY, config: { base_url: fake.baseUrl } })
    .expect(201);
  const model = await agent
    .post('/api/v1/gateway/models')
    .send({
      publicName: `co-rerank-${randomUUID().slice(0, 8)}`,
      upstreamModel: opts.upstreamModel ?? 'rerank-v3.5',
      credentialId: conn.body.id,
      ...(opts.searchPricePerK === undefined ? {} : { searchPricePerK: opts.searchPricePerK }),
      ...(opts.inputPricePerM === undefined ? {} : { inputPricePerM: opts.inputPricePerM }),
      kind: 'rerank',
    })
    .expect(201);
  return { rerankModel: model.body.publicName, rerankModelId: model.body.id, connectionId: conn.body.id };
}
