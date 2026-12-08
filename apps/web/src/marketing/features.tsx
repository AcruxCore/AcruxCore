import { type ReactNode } from 'react';
import { Ic, DOCS, API_BASE_URL, type CodeVariant } from './marketing-chrome';
import { AGENT_BUILDER_SHOT, HERO_SHOT } from './home-shots';
import type { ProductShot } from './website-assistant';

/**
 * The eight platform pillars, each with its own public page at
 * `/features/<slug>`. The landing page's pillar grid, the footer Product column,
 * the router, and the prerender manifest are all driven from this one list, so a
 * new pillar cannot appear in one place and be missing from another.
 */
export type FeatureSlug =
  | 'prompts'
  | 'gateway'
  | 'tracing'
  | 'tools'
  | 'agents'
  | 'evaluation'
  | 'audit'
  | 'mcp';

/** One capability card on a feature page. */
interface Capability {
  title: string;
  body: string;
}

/** An outbound documentation link shown in the "Go deeper" strip. */
interface DocLink {
  label: string;
  href: string;
}

/** One card inside a {@link FeatureSection}. */
interface SectionCard {
  title: string;
  body: string;
}

/** A two-column table inside a {@link FeatureSection}. */
interface SectionTable {
  head: [string, string];
  rows: Array<[string, string]>;
}

/**
 * A per-pillar deep-dive section, rendered between the capability cards and the
 * dashboard list.
 *
 * Capability cards are two sentences each — enough to name a capability, not
 * enough to explain one. These sections carry the explanations a reader needs
 * before they can decide anything: how fallbacks behave per failure class, that
 * tracing does not require the gateway, which tool version a prompt alias
 * actually gets, what a judge run costs. `note` is deliberately part of the
 * shape: every one of those explanations has a limit or a prerequisite, and a
 * capability described without its limit is the overclaim we keep fixing.
 *
 * Keep a section to what a visitor needs in order to decide: what the feature
 * does, and the limits that would change that decision. Settings, defaults and
 * size caps belong in the guide the section links to, not here. A page has at
 * most three sections, and a fact the capability cards already state is not
 * repeated in one.
 */
export interface FeatureSection {
  eyebrow: string;
  title: string;
  lead: string;
  cards?: SectionCard[];
  table?: SectionTable;
  /**
   * A screenshot of what the section describes, shown under its cards or table.
   * It must have a dark file of the same size; `themed-shots.test.ts` checks.
   */
  shot?: ProductShot;
  /** The closing qualification — the limit, the prerequisite, or the cost. */
  note?: string;
  /** Contextual documentation links for this section alone. */
  links?: DocLink[];
}

/**
 * The one picture each page carries: a real product screenshot, never a mockup.
 * The MCP page is the exception, because the dashboard has no page that lists
 * the MCP tools; its picture is drawn from the server's source by
 * `scripts/mcp-tools-image.mjs`. Width/height are the file's true pixel
 * dimensions, so the browser reserves the right box and the page does not shift
 * on load.
 */
interface FeatureShot {
  src: string;
  /** The same screen in the dark theme, when one was captured. Same pixel size as `src`. */
  darkSrc?: string;
  /** What the screenshot shows, written for a reader who cannot see it. */
  alt: string;
  caption: string;
  width: number;
  height: number;
}

/** Everything needed to render one feature page and its cross-links. */
export interface Feature {
  slug: FeatureSlug;
  /** Short label used in the footer, nav, and cross-link cards. */
  name: string;
  /**
   * The single search query this commercial page is written to answer.
   *
   * Recorded here rather than left implicit because it is a decision, not a
   * description: `seo-meta.test.ts` asserts it appears in {@link metaTitle},
   * {@link title} (the `<h1>`) and {@link metaDescription}, so a later copy edit
   * cannot quietly drop the term the page ranks for. One query per page — two
   * pages chasing one query split it, which is the cannibalisation the
   * comparison posts already guard against by intent.
   *
   * Matched case-insensitively, so casing here is for readability only.
   */
  primaryQuery: string;
  /**
   * One-sentence summary used on the landing pillar card and cross-link cards.
   *
   * It renders *inside* those links, so it is also the anchor text every other
   * page points at this one with — hence it leads with {@link primaryQuery}
   * rather than repeating the short {@link name}, which is all the nav and
   * footer can carry.
   */
  summary: string;
  /** Uppercase accent label above the page `<h1>`. */
  eyebrow: string;
  /** The page `<h1>`. */
  title: string;
  /** Hero paragraph under the title. */
  lead: string;
  /** `<title>` for the prerendered page. */
  metaTitle: string;
  /** `<meta name="description">` for the prerendered page. */
  metaDescription: string;
  icon: ReactNode;
  /** Heading for the capability grid — names the contents, per pillar. */
  capabilitiesTitle: string;
  capabilities: Capability[];
  /** The hero code panel — one or more language variants. */
  code: CodeVariant[];
  /** Deep-dive sections, in reading order. */
  sections: FeatureSection[];
  shot: FeatureShot;
  /** Concrete things the dashboard does for this pillar. */
  dashboard: string[];
  docs: DocLink[];
  /** The closing call to action — the first concrete action for this pillar. */
  cta: { title: string; body: string };
}

// ── syntax-highlight helpers ────────────────────────────────────────────────
// The code panels ship pre-highlighted HTML rather than running a highlighter in
// the browser, so they cost nothing at render time and prerender to static
// markup. Every string below is authored here — never user input — so the
// `dangerouslySetInnerHTML` in CodeCard has no untrusted path into it.
//
// One consequence worth knowing: a literal `<` in a sample is parsed as a tag
// and swallowed, in the browser and in the prerendered HTML alike. Write shell
// variables (`$RUN_ID`) or escape it as `&lt;` — never a bare `<id>`.

/** Wrap `s` in the keyword color. */
const kw = (s: string): string => `<span style="color:var(--varhi);">${s}</span>`;
/** Wrap `s` in the string-literal color. */
const st = (s: string): string => `<span style="color:var(--str);">${s}</span>`;
/** Wrap `s` in the function/identifier accent color. */
const fn = (s: string): string => `<span style="color:var(--accent);">${s}</span>`;
/** Wrap `s` in the comment color. */
const cm = (s: string): string => `<span style="color:var(--faint);">${s}</span>`;

// Keep every line under ~48 characters: the hero code panel is roughly 430px wide
// at desktop, and longer lines get clipped behind a scrollbar on first paint.
const PROMPTS_CODE = `${cm('// ask for the alias, not a version number')}
${kw('const')} { messages, tools } = ${kw('await')} hub.prompts.${fn('render')}(
  ${st("'support-agent'")},
  ${st("'production'")},
  { ticket },
);`;

const PROMPTS_CODE_PY = `${cm('# ask for the alias, not a version number')}
messages, tools = ${kw('await')} hub.prompts.${fn('render')}(
    ${st('"support-agent"')},
    ${st('"production"')},
    {${st('"ticket"')}: ticket},
)`;

const PROMPTS_CODE_CURL = `${cm('# ask for the alias, not a version number')}
${fn('curl')} $ACRUX/prompts/support-agent/production/render \\
  -H ${st('"Authorization: Bearer $API_KEY"')} \\
  -H ${st('"Content-Type: application/json"')} \\
  -d ${st(`'{
    "variables": { "ticket": "…" }
  }'`)}

${cm('# response: rendered messages + attached tools')}`;

const GATEWAY_CODE = `${cm('# ACRUX=' + API_BASE_URL)}
${cm('# OpenAI-compatible — point any client here')}
${fn('curl')} $ACRUX/gateway/chat/completions \\
  -H ${st('"Authorization: Bearer $GATEWAY_KEY"')} \\
  -H ${st('"Content-Type: application/json"')} \\
  -d ${st(`'{
    "model": "gpt-4o",
    "messages": [{"role":"user","content":"Hi"}]
  }'`)}

${cm('# response headers carry the accounting:')}
${cm('# request-id · provider · cost · cache hit')}`;

const GATEWAY_CODE_TS = `${cm('// routes, prices & traces the call')}
${kw('const')} result = ${kw('await')} hub.gateway.${fn('chat')}({
  model: ${st("'gpt-4o'")},
  messages: [{ role: ${st("'user'")}, content: ${st("'Hi'")} }],
});

console.${fn('log')}(result.content);
console.${fn('log')}(result.gateway.cost);`;

const GATEWAY_CODE_PY = `${cm('# routes, prices & traces the call')}
result = ${kw('await')} hub.gateway.${fn('chat')}(
    ${st("'gpt-4o'")},
    [{${st('"role"')}: ${st('"user"')}, ${st('"content"')}: ${st('"Hi"')}}],
)

${fn('print')}(result.content)
${fn('print')}(result.gateway.cost)`;

const TRACING_CODE_TS = `${cm('// a gateway call is traced on the way through')}
${kw('const')} result = ${kw('await')} hub.gateway.${fn('chat')}({
  model: ${st("'gpt-4o'")}, messages,
  trace: { sessionId: ${st("'support-1234'")} },
});

${cm('// read traces back by session')}
${kw('const')} { data } = ${kw('await')} hub.traces.${fn('list')}({
  sessionId: ${st("'support-1234'")},
});

console.${fn('log')}(data.length + ${st("' traces'")});`;

const TRACING_CODE_PY = `${cm('# not using the gateway? export over OTel')}
${cm("# pip install 'acruxcore[otel]'")}
${kw('from')} acruxcore.otel ${kw('import')} register

${fn('register')}(
    service_name=${st('"support-api"')},
    instrument=[${st('"openai"')}, ${st('"langchain"')}],
)

${cm('# your own provider calls now land as traces')}`;

const TRACING_CODE_CURL = `${cm('# read traces back by session')}
${fn('curl')} ${st('"$ACRUX/traces?sessionId=support-1234"')} \\
  -H ${st('"Authorization: Bearer $API_KEY"')}

${cm('# response: trace list with spans, cost')}
${cm('# and latency per call')}`;

const TOOLS_CODE = `${cm('# the function IS the tool definition')}
@acrux.${fn('tool')}
${kw('async def')} ${fn('query_database')}(sql: str) -> str:
    ${st('"""Run a read-only SQL query."""')}
    ${kw('return')} json.${fn('dumps')}(db.${fn('run')}(sql))

${cm('# the first run registers it in the catalog')}
result = ${kw('await')} hub.gateway.${fn('run_tool_loop')}(
    model=${st('"gpt-4o"')}, messages=messages,
    tools=[query_database],
)

${cm('# name, description and argument schema all')}
${cm('# came from the function — nothing to sync')}`;

const TOOLS_CODE_TS = `${cm('// define the tool with acrux.tool')}
${kw('const')} queryDatabase = ${fn('acrux')}.${fn('tool')}(
  { name: ${st("'query_database'")} },
  ${kw('async')} ({ sql }) => {
    ${kw('return')} JSON.${fn('stringify')}(db.${fn('run')}(sql));
  },
);

${cm('// first call registers it in the catalog')}
${kw('const')} result = ${kw('await')} hub.gateway.${fn('runToolLoop')}({
  model: ${st("'gpt-4o'")}, messages,
  tools: [queryDatabase],
});

${cm('// name, description and argument schema')}
${cm('// came from the function — nothing to sync')}`;

// `hub.agents.run` is in the published SDKs (0.26.0 on npm and PyPI), so the agent
// page shows it in TypeScript and Python next to the raw requests. Each curl request
// and its response fields are the ones recorded in docs/api/_internal/agents.md and
// knowledge-bases.md.
// The run sample streams because a run can take up to 300 s and a non-streamed one sends
// nothing until it ends: Cloudflare in front of acruxcore.com closes a silent request after
// 100 s, and the shipped nginx after 120 s. The SDKs always stream for the same reason.
const AGENTS_CODE_RUN = `${cm('# run an agent by its name or its id')}
${fn('curl')} -N -X POST $ACRUX/agents/Help%20desk/runs \\
  -H ${st('"Authorization: Bearer $API_KEY"')} \\
  -H ${st('"Content-Type: application/json"')} \\
  -d ${st(`'{
    "message": "How fast is express shipping?",
    "newConversation": true,
    "stream": true
  }'`)}

${cm('# event: run.started    the conversationId to send')}
${cm('#                       with the next message')}
${cm('# event: step.llm       the model asks to search')}
${cm('# event: step.tool      the passages it got back')}
${cm('# event: run.completed  output, steps, costUsd, traceId')}`;

const AGENTS_CODE_TS = `${cm('// run an agent by its name or its id')}
${kw('const')} run = ${kw('await')} hub.agents.${fn('run')}(${st("'Help desk'")}, {
  message: ${st("'How fast is express shipping?'")},
  newConversation: ${kw('true')},
});

${cm('// run.output, run.steps, run.costUsd, run.traceId')}
${cm('// next turn: pass run.conversationId')}`;

const AGENTS_CODE_PY = `${cm('# run an agent by its name or its id')}
run = ${kw('await')} hub.agents.${fn('run')}(
    ${st('"Help desk"')},
    message=${st('"How fast is express shipping?"')},
    new_conversation=${kw('True')},
)

${cm('# run.output, run.steps, run.cost_usd, run.trace_id')}
${cm('# next turn: pass conversation_id=run.conversation_id')}`;

const AGENTS_CODE_JSON = `${cm('# or wait for the whole run as one JSON reply')}
${fn('curl')} -X POST $ACRUX/agents/Help%20desk/runs \\
  -H ${st('"Authorization: Bearer $API_KEY"')} \\
  -H ${st('"Content-Type: application/json"')} \\
  -d ${st(`'{ "message": "Can I return swimwear?" }'`)}

${cm('# → output, steps, costUsd and traceId')}
${cm('# nothing arrives until the run ends, and proxies')}
${cm('# often close a silent request after 100 s, so')}
${cm('# stream any run that may take longer')}`;

const AGENTS_CODE_SQL = `${cm("# run a SELECT as the agent's query tool does")}
${fn('curl')} -X POST $ACRUX/knowledge-bases/$KB/query \\
  -H ${st('"Authorization: Bearer $API_KEY"')} \\
  -H ${st('"Content-Type: application/json"')} \\
  -d ${st(`'{
    "sql": "SELECT count(*) FROM orders"
  }'`)}

${cm('# → columns, rows (200 at most) and rowCount')}
${cm('# one SELECT only: a DELETE gets a 400')}`;

// Every id in this sample is a UUID. The shortened literals below say so at a
// glance, and `$EXP_ID` / `$RUN_ID` are read from the previous response — the
// earlier version used `v7`/`v8` (rejected by the API, which validates
// `version_ids` as UUIDs) and bare `<id>` placeholders (swallowed as HTML).
const EVALUATION_CODE = `${cm('# every id here is a UUID, not a version number')}
${fn('curl')} -X POST $ACRUX/experiments \\
  -H ${st('"Authorization: Bearer $API_KEY"')} \\
  -H ${st('"Content-Type: application/json"')} \\
  -d ${st(`'{
    "dataset_id": "b7f1c0e2-…",
    "prompt_id": "4d9a7c18-…",
    "version_ids": ["e21c8a5f-…", "9c3b6d40-…"],
    "models": ["gpt-4o-mini"],
    "judge_model": "gpt-4o"
  }'`)}
${cm('# → 201 { "id": … }  ← that is $EXP_ID')}

${cm('# start a run (async, returns 202 + run_id)')}
${fn('curl')} -X POST $ACRUX/experiments/$EXP_ID/runs \\
  -H ${st('"Authorization: Bearer $API_KEY"')}

${cm('# poll until succeeded, then read the report')}
${fn('curl')} $ACRUX/runs/$RUN_ID/report \\
  -H ${st('"Authorization: Bearer $API_KEY"')}
${cm('# → per-cell avgScore, passRate, deltaVsBaseline')}

${cm('# drill into one cell (label|model, encoded)')}
${fn('curl')} $ACRUX/runs/$RUN_ID/cells/v2%7Cgpt-4o-mini \\
  -H ${st('"Authorization: Bearer $API_KEY"')}
${cm('# → per-example output, score, judge reason')}`;

const EVALUATION_CODE_TS = `${cm('// sweep a dataset across two committed versions')}
${kw('const')} exp = ${kw('await')} hub.experiments.${fn('create')}({
  datasetId: dataset.id,
  promptId: prompt.id,
  versionIds: [v1.id, v2.id],
  models: [${st("'gpt-4o-mini'")}],
});

${cm('// start a run (async, returns queued)')}
${kw('const')} run = ${kw('await')} hub.experiments.${fn('startRun')}(exp.id);

${cm('// poll until succeeded, then read the report')}
${kw('const')} report = ${kw('await')} hub.runs.${fn('getReport')}(run.runId);
console.${fn('log')}(report.winner);

${cm('// drill into one cell')}
${kw('const')} cell = ${kw('await')} hub.runs.${fn('getCell')}(
  run.runId, ${st("'v2|gpt-4o-mini'")},
);
console.${fn('log')}(cell.examples[0].score);`;

const EVALUATION_CODE_PY = `${cm('# sweep a dataset across two committed versions')}
exp = ${kw('await')} hub.experiments.${fn('create')}(
    dataset_id=dataset.id,
    prompt_id=prompt.id,
    version_ids=[v1.id, v2.id],
    models=[${st('"gpt-4o-mini"')}],
)

${cm('# start a run (async, returns queued)')}
run = ${kw('await')} hub.experiments.${fn('start_run')}(exp.id)

${cm('# poll until succeeded, then read the report')}
report = ${kw('await')} hub.runs.${fn('get_report')}(run.run_id)
${fn('print')}(report.winner)

${cm('# drill into one cell')}
cell = ${kw('await')} hub.runs.${fn('get_cell')}(
    run.run_id, ${st('"v2|gpt-4o-mini"')},
)
${fn('print')}(cell.examples[0][${st('"score"')}])`;

// The team-wide trail is the one read in the product that a Bearer key cannot
// make: it is gated on a session cookie plus the owner/admin role. The sample
// says so in a comment rather than showing an `Authorization` header that
// would return 401 for every reader who copied it.
const AUDIT_CODE = `${cm('# a session cookie, not a Bearer key —')}
${cm('# the trail records what people did')}
${fn('curl')} ${st('"$ACRUX/teams/$TEAM/audit?limit=2"')} \\
  -H ${st('"Cookie: $SESSION"')}
${cm('# → data[] plus page, limit and total')}

${cm('# filter by event, and by who did it')}
${fn('curl')} ${st('"$ACRUX/teams/$TEAM/audit?event=member_removed"')} \\
  -H ${st('"Cookie: $SESSION"')}
${cm('# → total follows the filter, not the page')}

${cm('# everyone who appears in the trail')}
${fn('curl')} ${st('"$ACRUX/teams/$TEAM/audit/actors"')} \\
  -H ${st('"Cookie: $SESSION"')}`;

// The three ways in, one per tab: Claude Code's own command (hosted first,
// because it installs nothing), the `mcpServers` JSON that Claude Desktop,
// Cursor and most other clients read, and the raw JSON-RPC call that checks a
// key before any client is set up. The hosted endpoint is stateless, so
// `tools/list` needs no `initialize` call before it.
const MCP_CODE_CLI = `${cm('# hosted: nothing to install')}
${fn('claude')} mcp add --transport http acruxcore \\
  https://api.acruxcore.com/api/v1/mcp \\
  --header ${st('"Authorization: Bearer $API_KEY"')}

${cm('# or local, over stdio (Node 20)')}
${fn('claude')} mcp add acruxcore \\
  -e ACRUXCORE_API_KEY=$API_KEY \\
  -- npx -y @acruxcoreai/mcp-server --read-only

${cm('# --read-only: 27 tools that only read')}`;

const MCP_CODE_JSON = `{
  ${st('"mcpServers"')}: {
    ${st('"acruxcore"')}: {
      ${st('"command"')}: ${st('"npx"')},
      ${st('"args"')}: [${st('"-y"')}, ${st('"@acruxcoreai/mcp-server"')}],
      ${st('"env"')}: {
        ${st('"ACRUXCORE_API_KEY"')}: ${st('"acx_sk_…"')}
      }
    }
  }
}`;

const MCP_CODE_CURL = `${cm('# ACRUX=' + API_BASE_URL)}
${fn('curl')} -X POST $ACRUX/mcp \\
  -H ${st('"Authorization: Bearer $API_KEY"')} \\
  -H ${st('"Content-Type: application/json"')} \\
  -H ${st('"Accept: application/json, text/event-stream"')} \\
  -H ${st('"MCP-Protocol-Version: 2025-06-18"')} \\
  -d ${st(`'{"jsonrpc":"2.0","id":1,
       "method":"tools/list","params":{}}'`)}

${cm('# → 49 tools, each with a description,')}
${cm('# an argument schema and readOnlyHint')}`;

/** The pillar definitions, in the order they appear everywhere on the site. */
export const FEATURES: Record<FeatureSlug, Feature> = {
  prompts: {
    slug: 'prompts',
    name: 'Prompts',
    primaryQuery: 'prompt management platform',
    summary:
      'A prompt management platform for versioned, templated message sets. Move a production alias between versions without redeploying your app.',
    eyebrow: 'Prompt management',
    title: 'A prompt management platform with versions, aliases and diffs.',
    lead: 'Prompts are versioned data, not code. Every save commits an immutable version, and the production alias points at whichever one you promote — so shipping a new prompt is a promotion, not a release.',
    metaTitle: 'Prompt management platform for LLM teams — AcruxCore',
    metaDescription:
      'An open-source prompt management platform: immutable prompt versions, named aliases, Jinja2 templating and diffs. Promote to production with no redeploy.',
    icon: (
      <Ic>
        <path d="M4 6h16" />
        <path d="M4 12h16" />
        <path d="M4 18h10" />
      </Ic>
    ),
    capabilitiesTitle: 'Versions, aliases, templating and an audit trail.',
    capabilities: [
      {
        title: 'Immutable versions',
        body: 'Every save commits a new numbered version. Nothing is overwritten, so you can always read back, compare, or return to exactly what shipped last Tuesday.',
      },
      {
        title: 'Named aliases',
        body: 'production and staging are pointers, not copies. Promote a version and the next render through the API returns it. SDK clients cache a render for 60 seconds by default.',
      },
      {
        title: 'Server-side templating',
        body: 'Message sets render on the server with nunjucks, the Jinja2-style syntax: {{ variables }}, {% if %} branches, {% for %} loops and filters. A variable with no value returns a 400 that names it, not a prompt with an empty gap.',
      },
      {
        title: 'Diff and audit trail',
        body: 'A unified diff between any two versions, and a newest-first record of who committed, promoted or renamed what, and when. It is on every plan, self-hosted included.',
      },
    ],
    code: [
      { id: 'ts', filename: 'render.ts', label: 'TS', lang: 'TypeScript', html: PROMPTS_CODE },
      { id: 'py', filename: 'render.py', label: 'PY', lang: 'Python', html: PROMPTS_CODE_PY },
      { id: 'curl', filename: 'render.sh', label: 'CURL', lang: 'curl', html: PROMPTS_CODE_CURL },
    ],
    sections: [
      {
        eyebrow: 'Prompts + gateway',
        title: 'Send the prompt name, not the messages.',
        lead: 'A gateway completion can carry a stored prompt reference in place of a message array. In one request, the platform renders the version the alias points at, attaches its tools, calls the model and records the version behind the answer.',
        cards: [
          {
            title: 'What you send',
            body: 'A model name, plus prompt: { name, alias, variables }. Which version is live stays out of your code.',
          },
          {
            title: 'What comes back',
            body: 'An ordinary OpenAI-shaped response, with the provider, cost and prompt version on the gateway headers and in the trace.',
          },
          {
            title: 'Or keep the two steps',
            body: 'Render first when your app needs the messages itself, for a client-side tool loop or a provider you call directly. Rendering does not need the gateway.',
          },
        ],
        links: [
          { label: 'Reference: gateway completions', href: DOCS.gatewayApi },
          { label: 'Guide: manage prompts from the SDK', href: DOCS.promptsViaSdk },
        ],
      },
    ],
    shot: {
      src: '/img/features/prompt-editor.png',
      darkSrc: '/img/features/prompt-editor-dark.png',
      alt: 'The AcruxCore prompt editor showing the support-reply prompt, with the production alias on v2 and the staging alias on v1, a system message, and a user message that holds the template variable message.',
      caption: 'The prompt editor: aliases on the left, message set below, and a commit that mints the next version.',
      width: 1280,
      height: 800,
    },
    dashboard: [
      'Edit a prompt, preview it with sample variables, and commit a new version.',
      'Set a default model per prompt so callers never have to pass one.',
      'Attach tools from the catalog — render returns them alongside the messages.',
      'Promote or roll back an alias in one click, written to the audit log.',
      'Export a version as portable JSON, and import it back into another team.',
    ],
    docs: [
      { label: 'Guide: version a prompt', href: DOCS.versionPrompt },
      { label: 'Guide: conditional logic in templates', href: DOCS.conditionalTemplates },
      { label: 'Guide: diff, export and import', href: DOCS.diffExportImport },
      { label: 'API: prompts & versions', href: DOCS.promptsApi },
      { label: 'Core concepts', href: DOCS.coreConcepts },
    ],
    cta: {
      title: 'Create your first prompt.',
      body: 'Commit a version, point the production alias at it, and render it by name from your app. No credit card required, and the gateway is optional.',
    },
  },

  gateway: {
    slug: 'gateway',
    name: 'Gateway',
    primaryQuery: 'LLM gateway',
    summary:
      'An LLM gateway that speaks OpenAI to every provider you connect. Bring your own keys; get routing, fallbacks, cost and caching.',
    eyebrow: 'AI gateway',
    title: 'An open-source LLM gateway that speaks OpenAI to every provider.',
    lead: 'Point your existing OpenAI client at the gateway and keep your code. AcruxCore resolves the model to a provider — OpenAI, Anthropic, Gemini, or any OpenAI-compatible endpoint you register — calls it with your key, prices the result and records the request. Streaming included.',
    metaTitle: 'LLM gateway, OpenAI-compatible and self-hosted — AcruxCore',
    metaDescription:
      'An open-source LLM gateway in front of OpenAI, Anthropic and Gemini. Bring your own keys, then add virtual keys, budgets, fallbacks and caching.',
    icon: (
      <Ic>
        <path d="M3 8h6l3 8h9" />
        <path d="M17 4l3 4-3 4" />
        <path d="M3 16h4" />
      </Ic>
    ),
    capabilitiesTitle: 'Compatibility, your own keys, guardrails and cost.',
    capabilities: [
      {
        title: 'Drop-in compatible',
        body: 'POST /gateway/chat/completions speaks the OpenAI wire format, streaming included. Swap the base URL and your current client, retries, and code paths all stay put.',
      },
      {
        title: 'Bring your own keys',
        body: 'Store an OpenAI, Anthropic, Gemini or OpenAI-compatible credential — base URL included — encrypted at rest. We sit in front of your provider account and never take it over.',
      },
      {
        title: 'Virtual keys with guardrails',
        body: 'Issue scoped keys that never expose a provider credential. Restrict one to named models or providers, cap its requests and tokens per minute, and cap spend by day, week, month or total.',
      },
      {
        title: 'Cost on every response',
        body: 'x-gateway-* headers return the request id, the provider that served it, the priced cost, and whether it was a cache hit. Accounting is not a batch job you run later.',
      },
    ],
    code: [
      { id: 'curl', filename: 'gateway.sh', label: 'CURL', lang: 'curl', html: GATEWAY_CODE },
      { id: 'ts', filename: 'gateway.ts', label: 'TS', lang: 'TypeScript', html: GATEWAY_CODE_TS },
      { id: 'py', filename: 'gateway.py', label: 'PY', lang: 'Python', html: GATEWAY_CODE_PY },
    ],
    sections: [
      {
        eyebrow: 'Reliability',
        title: 'Automatic model fallbacks.',
        lead: 'Each model you register carries an ordered list of backups. When a call cannot be served, the gateway walks that chain and answers from the first model that can — the request shape your app sends never changes.',
        table: {
          head: ['What went wrong', 'What the gateway does'],
          rows: [
            [
              'Rate limit, 5xx or network timeout',
              'Retries the same model first, then works down your chain until one answers.',
            ],
            [
              'Bad or revoked credential (401, 403)',
              'Skips the retry — a wrong key will stay wrong — and moves straight to the next model in the chain.',
            ],
            [
              'Malformed request (400)',
              'Comes back to you immediately. A request the provider rejected as invalid is not worth sending anywhere else.',
            ],
          ],
        },
        note: 'A fallback answer is priced, traced and reported like any other, with the provider that actually served it on the response headers.',
        links: [{ label: 'Guide: automatic model fallbacks', href: DOCS.modelFallbacks }],
      },
      {
        eyebrow: 'Cost control',
        title: 'Cache repeated requests.',
        lead: 'Caching is opt-in per virtual key: give a key a TTL and identical requests inside that window are answered from your own team cache instead of the provider.',
        cards: [
          {
            title: 'What counts as identical',
            body: 'A hash of the request parameters — same model, same messages, same settings. Only non-streaming calls that ask for temperature 0 are eligible, because anything else is a request to vary.',
          },
          {
            title: 'What you see',
            body: 'x-gateway-cache: hit or miss on every response, and $0 for a hit. The call is still traced and still written to the usage ledger, so a cached answer is never an invisible one.',
          },
        ],
        note: 'Caching is per team and per key, and never shared between teams.',
        links: [{ label: 'Benchmark: exact-match gateway caching', href: DOCS.cachingBenchmark }],
      },
    ],
    shot: {
      src: '/img/features/gateway-models.png',
      darkSrc: '/img/features/gateway-models-dark.png',
      alt: 'The Models page of the AcruxCore gateway with nine models on six providers: Gemini, OpenRouter, Jina, Cohere, OpenAI and Anthropic. Each row shows the kind of model (chat, embedding, rerank or decision), the name your code calls, the provider model behind it and its price. Two chat models name a fallback on another provider.',
      caption: 'One list of models across providers. Your code calls the name on the left. The gateway sends the call to the provider model beside it and costs the call at the price on that row.',
      width: 1280,
      height: 800,
    },
    dashboard: [
      'Register a public model name that maps to a credential and an upstream model.',
      'Try any model in the Playground — ad-hoc messages, or a stored prompt by name.',
      'Read request logs with the exact prompt version that produced each call.',
      'Watch spend against a budget, per key or across the whole team.',
      'Rotate a provider credential without touching a line of application code.',
    ],
    docs: [
      { label: 'Guide: route calls through the gateway', href: DOCS.useGateway },
      { label: 'Guide: scope access with virtual keys', href: DOCS.virtualKeys },
      { label: 'Guide: budgets and rate limits', href: DOCS.budgetsAndRateLimits },
      { label: 'API: gateway chat completions', href: DOCS.gatewayApi },
      { label: 'API: connections, keys & budgets', href: DOCS.apiReference },
    ],
    cta: {
      title: 'Connect your first model.',
      body: 'Store a provider credential, map a public model name to it, and route one call through the gateway. Your keys stay yours, and no credit card is required.',
    },
  },

  tracing: {
    slug: 'tracing',
    name: 'Tracing',
    primaryQuery: 'LLM observability',
    summary:
      'LLM observability for every call — spans for model, tokens, latency and cost. Or export your own spans over OpenTelemetry.',
    eyebrow: 'Tracing & observability',
    title: 'An open-source LLM observability platform that traces every call.',
    lead: 'A call becomes a trace with spans for model, tokens, latency and cost. Route through the gateway and tracing is already on, with nothing to instrument. Keep calling providers directly and the same spans arrive over OpenTelemetry instead.',
    metaTitle: 'Open-source LLM observability platform — AcruxCore',
    metaDescription:
      'Open-source LLM observability: every call becomes a trace with spans for model, tokens, latency and cost. Or send your own spans over OpenTelemetry.',
    icon: (
      <Ic>
        <circle cx={11} cy={11} r={7} />
        <path d="m21 21-4.3-4.3" />
      </Ic>
    ),
    capabilitiesTitle: 'Spans, sessions, feedback and payload control.',
    capabilities: [
      {
        title: 'Spans, not log lines',
        body: 'A trace is a tree. A tool-calling loop shows up as the model span, the tool span beneath it, and the follow-up model span — with tokens and cost attributed to each.',
      },
      {
        title: 'Sessions',
        body: 'Group related traces under a shared session id and read a whole conversation or agent run back as one rolled-up view instead of a pile of disconnected requests.',
      },
      {
        title: 'Human feedback',
        body: 'Attach a rating, label, or comment to a trace or to one span inside it. That feedback is what later becomes an evaluation dataset.',
      },
      {
        title: 'Payload capture you control',
        body: 'Metadata is always recorded. Storing full request and response bodies is a per-team switch you own, so sensitive content is only kept when you decide it should be.',
      },
    ],
    code: [
      { id: 'ts', filename: 'trace.ts', label: 'TS', lang: 'TypeScript', html: TRACING_CODE_TS },
      { id: 'py', filename: 'otel.py', label: 'PY', lang: 'Python', html: TRACING_CODE_PY },
      { id: 'curl', filename: 'trace.sh', label: 'CURL', lang: 'curl', html: TRACING_CODE_CURL },
    ],
    sections: [
      {
        eyebrow: 'Integration',
        title: 'Two ways to send traces.',
        lead: 'The gateway is the shortest path to a trace, not the only one. Nothing about tracing requires you to move your model calls behind us.',
        cards: [
          {
            title: 'Through the gateway',
            body: 'Every completion the gateway serves is recorded on the way through — spans, tokens, cost, latency and the prompt version behind the call. There is nothing to instrument and no exporter to run.',
          },
          {
            title: 'Over OpenTelemetry',
            body: 'Keep your current model-calling code and export spans to the OTLP endpoint. Both SDKs ship a one-call register() helper.',
          },
          {
            title: 'Or post spans yourself',
            body: 'POST /traces takes a trace and its spans as plain JSON, so a language with no SDK can still report.',
          },
        ],
        note: 'In Python, the helper instruments CrewAI, LangChain, LlamaIndex and the OpenAI and OpenAI Agents SDKs. In Node, it instruments the OpenAI and OpenAI Agents SDKs, and LangChain.js and LlamaIndex.TS are wired by hand.',
        links: [
          { label: 'Guide: send OTel traces with the SDK helper', href: DOCS.otelHelper },
          { label: 'Tutorial: trace a CrewAI trip planner', href: DOCS.crewaiTracing },
        ],
      },
      {
        eyebrow: 'Reading them back',
        title: 'Filter and chart what you collect.',
        lead: 'Everything you attach at call time becomes something you can search on later.',
        cards: [
          {
            title: 'Filter on what you tagged',
            body: 'Narrow by model, status, cost, latency, prompt version or session — and by the tags and metadata you set on the call yourself.',
          },
          {
            title: 'Watch the aggregate',
            body: 'Time-series analytics over every span ingested — volume, latency, cost, error rate — so a regression shows up before someone reports it.',
          },
        ],
        links: [
          { label: 'Guide: tag and filter traces', href: DOCS.tagAndFilterTraces },
          { label: 'Guide: view trace analytics', href: DOCS.traceAnalytics },
        ],
      },
    ],
    shot: {
      src: '/img/features/trace-detail.png',
      darkSrc: '/img/features/trace-detail-dark.png',
      alt: 'An AcruxCore trace detail page for one answer of an agent named Help desk: 9 spans, 2,751 tokens and $0.00716. Under the first model call are a SQL query over the orders table, a search of the policy documents with its embedding, rerank and decision spans, and a convert_currency tool call. A second model call writes the answer, and a feedback panel sits below.',
      caption: 'One agent answer as one trace: two model calls, a SQL query, an HTTP tool, and a document search with its embedding, rerank and decision steps.',
      width: 1280,
      height: 800,
    },
    dashboard: [
      'Walk a span tree and see the input and output of each step.',
      'Filter traces by model, status, cost, latency, tag or metadata to find the slow tail.',
      'Rate a span that missed, then jump to the prompt version behind it.',
      'Read time-series analytics over every span the gateway or SDK ingested.',
      'Turn payload capture on or off for the whole team in one setting.',
    ],
    docs: [
      { label: 'Guide: trace an LLM call', href: DOCS.traceCall },
      { label: 'Guide: sessions and traces', href: DOCS.sessionsTraces },
      { label: 'Guide: configure payload capture', href: DOCS.payloadCapture },
      { label: 'API: traces & feedback', href: DOCS.tracesApi },
    ],
    cta: {
      title: 'Send your first trace.',
      body: 'Route one call through the gateway, or point an OpenTelemetry exporter at your team and keep the provider calls you already have. No credit card required.',
    },
  },

  tools: {
    slug: 'tools',
    name: 'Tools',
    primaryQuery: 'LLM tool calling',
    summary:
      'LLM tool calling from a versioned catalog: functions bound to a prompt alias and handed to the model.',
    eyebrow: 'Tool catalog',
    title: 'LLM tool calling from a versioned tool catalog.',
    lead: 'Define a callable function once, version it, and bind it to a prompt. Rendering that prompt hands the model its tools — and you choose whether the call runs inside your own process or server-side over HTTP.',
    metaTitle: 'LLM tool calling with a versioned tool catalog — AcruxCore',
    metaDescription:
      'LLM tool calling from a versioned catalog: define tools like prompts, bind them per prompt alias, and run them in-process or server-side over HTTP.',
    icon: (
      <Ic>
        <path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.4 2.4-2-2 2.4-2.4Z" />
      </Ic>
    ),
    capabilitiesTitle: 'Versioning, execution, bindings and analytics.',
    capabilities: [
      {
        title: 'The same versioning model',
        body: 'Tools get immutable numbered versions and named aliases, exactly like prompts. Changing a tool schema is a promotion, not a deploy.',
      },
      {
        title: 'Two ways to execute',
        body: 'Keep the function in your own process and let the SDK dispatch to it, or register an HTTP-backed tool the platform calls server-side and records for you.',
      },
      {
        title: 'Bound per prompt alias',
        body: 'A tool belongs to the prompt that uses it, and the binding is per alias. One render call returns the messages and the tool schemas together, so the two can never drift apart.',
      },
      {
        title: 'Execution analytics',
        body: 'Every tool call is recorded as a span with its input, output, and duration — so a flaky tool is visible instead of hiding inside a model answer.',
      },
    ],
    code: [
      { id: 'py', filename: 'agent.py', label: 'PY', lang: 'Python', html: TOOLS_CODE },
      { id: 'ts', filename: 'agent.ts', label: 'TS', lang: 'TypeScript', html: TOOLS_CODE_TS },
    ],
    sections: [
      {
        eyebrow: 'Staging vs production',
        title: 'Which tool version a prompt actually gets.',
        lead: 'Bindings are set per prompt alias, so staging can try a new tool schema while production keeps the one it trusts.',
        table: {
          head: ['The binding says', 'What that prompt alias gets'],
          rows: [
            [
              'production v3',
              "Follows the tool's own alias. Promote a new tool version to production and the prompt picks it up with no prompt change at all.",
            ],
            ['pinned v2', "That exact version, whatever the tool's aliases do next."],
            [
              'inherits',
              "Whatever the prompt's default binding says — the common case, and the reason a newly created alias works with no setup.",
            ],
            ['none', 'Nothing. The tool is withheld from that one alias on purpose.'],
          ],
        },
        note: 'Bindings save immediately and are not part of a prompt version, so rolling a prompt alias back does not roll its bindings back.',
        links: [
          { label: 'Guide: connect a tool to a prompt', href: DOCS.connectToolToPrompt },
          { label: 'Guide: version and track a tool', href: DOCS.toolVersions },
        ],
      },
      {
        eyebrow: 'Execution',
        title: 'What "no deploy" does and does not cover.',
        lead: 'Schemas and bindings are catalog data, so changing them needs no deploy. Changing the code behind a tool depends on where that code runs.',
        cards: [
          {
            title: 'A tool in your process',
            body: "The SDK dispatches to your function, so the model's arguments reach your own code and your own network. Changing that function body is a change to your application, and it ships when your application ships.",
          },
          {
            title: 'An HTTP-backed tool',
            body: 'The platform calls your endpoint server-side, with credentials held as secrets instead of sitting in the tool definition, and can transform the response before the model sees it.',
          },
        ],
      },
    ],
    shot: {
      src: '/img/features/tool-binding.png',
      darkSrc: '/img/features/tool-binding-dark.png',
      alt: 'The Tools tab of the weather-brief prompt. By default the get_weather tool follows its production alias, v2, and two prompt aliases inherit that. The staging alias has a column of its own, which follows the staging alias of the tool, v1.',
      caption: 'The Tools tab of a prompt: one default binding, and a column only for an alias that needs something different.',
      width: 1280,
      height: 800,
    },
    dashboard: [
      'Define a tool and its JSON-schema parameters without writing boilerplate.',
      'Bind a tool to any prompt and pick which version each alias points at.',
      'Store credentials for HTTP tools as secrets, never in the tool definition.',
      'Transform an HTTP response before the model sees it.',
      'Read per-tool usage analytics to find the calls that fail or run long.',
    ],
    docs: [
      { label: 'Guide: create a tool', href: DOCS.createTool },
      { label: 'Tutorial: a tool-calling agent in Python', href: DOCS.pySdk },
      { label: 'API: tools & execution', href: DOCS.toolsApi },
    ],
    cta: {
      title: 'Connect your first tool.',
      body: 'Define a tool, bind it to a prompt alias, and let the model call it — in your process or over HTTP. No credit card required.',
    },
  },

  agents: {
    slug: 'agents',
    name: 'Agents',
    primaryQuery: 'AI agents with a knowledge base',
    summary:
      'AI agents with a knowledge base: answers from your documents, SQL over your spreadsheets, and every step in one trace.',
    eyebrow: 'Agents & knowledge bases',
    title: 'AI agents with a knowledge base that answer from your data.',
    lead: 'An agent searches your documents and your website’s pages, queries your spreadsheets with SQL, and calls your HTTP tools. AcruxCore runs the whole loop on the server, so your app sends one message and gets the answer back.',
    metaTitle: 'AI agents with a knowledge base, traced — AcruxCore',
    metaDescription:
      'AI agents with a knowledge base that search your documents and website, query spreadsheets with SQL and trace every step. Or use the base as RAG as a service.',
    icon: (
      <Ic>
        <rect x={4} y={8} width={16} height={12} rx={2} />
        <path d="M12 8V4" />
        <path d="M9 13v2" />
        <path d="M15 13v2" />
      </Ic>
    ),
    capabilitiesTitle: 'Server-side runs, HTTP tools, search settings and the free plan.',
    capabilities: [
      {
        title: 'Runs on the server',
        body: 'An agent is a prompt alias, the tools bound to it, up to five knowledge bases and a chat model. AcruxCore calls the model and runs each search and tool call until the model answers or reaches the agent’s step limit.',
      },
      {
        title: 'HTTP tools only',
        body: 'An agent calls HTTP tools from the catalog and its own knowledge-base tools. A prompt with a tool that your own code runs cannot run as an agent.',
      },
      {
        title: 'Search settings per agent',
        body: 'Each agent sets how many passages a search returns. It can add a reranker, and a decision model that drops passages below a threshold. Two agents can search one base in different ways.',
      },
      {
        title: 'Free models in the dashboard',
        body: 'On the free plan’s models, an agent answers in the dashboard and in the website widget. To run it from your own code, connect your own provider key and move the agent to a model on it.',
      },
    ],
    code: [
      { id: 'ts', filename: 'run-agent.ts', label: 'TS', lang: 'TypeScript', html: AGENTS_CODE_TS },
      { id: 'py', filename: 'run_agent.py', label: 'PY', lang: 'Python', html: AGENTS_CODE_PY },
      { id: 'run', filename: 'run-agent.sh', label: 'CURL', lang: 'curl: run an agent', html: AGENTS_CODE_RUN },
      { id: 'json', filename: 'run-json.sh', label: 'JSON', lang: 'curl: one JSON reply', html: AGENTS_CODE_JSON },
      { id: 'sql', filename: 'query-table.sh', label: 'SQL', lang: 'curl: query a table', html: AGENTS_CODE_SQL },
    ],
    sections: [
      {
        eyebrow: 'Knowledge bases',
        title: 'RAG as a service: documents for questions, tables for numbers.',
        lead: 'A search returns the closest passages, not a total. A documents base gives the agent a search tool, and a tables base gives it a SQL tool for counts, sums and filters. Your own code can search a documents base too, without an agent.',
        table: {
          head: ['Source', 'What you get'],
          rows: [
            [
              'Files and text',
              'Upload .txt, .md, .pdf and .docx files, or paste text. Each document is split into chunks and embedded, and the agent searches the chunks.',
            ],
            [
              'Your website',
              'Add your sitemap, and the crawler reads up to 1000 pages. A daily or weekly refresh re-reads the pages that changed, and the agent can link the page it answered from.',
            ],
            [
              'Spreadsheets',
              'Upload CSV files and Excel workbooks. Each CSV file and each workbook sheet is a table, and the agent writes a SELECT over it.',
            ],
            [
              'Search from your code',
              'Send a query to a documents base from the SDK or the API, and get the closest passages back with their scores. A reranker and a decision model can reorder and filter them first.',
            ],
          ],
        },
        shot: AGENT_BUILDER_SHOT,
        note: 'The crawler does not run JavaScript, so a page that builds its text in the browser needs its text sent through the API. A search from your own code needs an embedding model on your own provider key. Self-hosting needs Postgres with the pgvector extension.',
        links: [
          { label: 'Guide: run an agent with a knowledge base', href: DOCS.agentGuide },
          { label: 'Guide: add a website to a knowledge base', href: DOCS.agentWebsite },
          { label: 'Guide: let an agent count and filter a spreadsheet', href: DOCS.agentSpreadsheet },
        ],
      },
      {
        eyebrow: 'Tracing',
        title: 'Every step of a run in one trace.',
        lead: 'When an answer is wrong, the trace shows which step went wrong: the query the model searched for, the passages that came back, or the SQL it ran.',
        shot: HERO_SHOT,
        note: 'Each search, SQL query and tool call is a span. Model calls, rerank calls and decision calls carry their tokens and cost, and the run reports its total.',
        links: [{ label: 'Guide: read the search steps of an agent', href: DOCS.agentSearchSteps }],
      },
      {
        eyebrow: 'On your website',
        title: 'Put the agent on your site as a chat button.',
        lead: 'Paste one script tag into your pages, and visitors get answers from the agent’s knowledge bases. With live chat on, a visitor who asks for a person reaches a teammate in the same widget. With Collect leads on, the agent saves their email or phone number when nobody is free.',
        cards: [
          {
            title: 'Limits on what it spends',
            body: 'Set how many messages one visitor may send per hour, and a daily spend cap. At the cap, the widget stops answering until 00:00 UTC.',
          },
          {
            title: 'A person, or a lead',
            body: 'A teammate who is Available takes the chat from the dashboard and answers in the widget while the agent stays silent. When nobody is free, the lead lands on the Leads tab and your team gets an email.',
          },
          {
            title: 'What a visitor sees',
            body: 'A visitor sees their own messages and the agent’s answers. The widget never shows the tool calls, passages, SQL rows, costs or traces.',
          },
        ],
        links: [
          { label: 'Guide: embed an agent on your website', href: DOCS.agentEmbed },
          { label: 'Guide: chat live with website visitors', href: DOCS.liveChat },
          { label: 'Guide: collect leads from a website agent', href: DOCS.agentLeads },
        ],
      },
    ],
    shot: {
      src: '/img/features/agent-chat.png',
      darkSrc: '/img/features/agent-chat-dark.png',
      alt: 'The AcruxCore agent chat page for a Help desk agent. The user asks when order 20303 shipped, how long delivery to Sweden takes and what the total is in Swedish krona. The Steps panel shows three tool calls: a SQL query over the orders table, a search of the policy documents and a convert_currency call, each with what came back.',
      caption: 'The chat page: each step shows the tool the model called, its arguments and what came back.',
      width: 1280,
      height: 800,
    },
    dashboard: [
      'Create an agent from a prompt, a chat model and up to five knowledge bases.',
      'Chat with an agent and read each step: the search query, the passages, the tool arguments and the result.',
      'Test a search on a documents base, or a SELECT on a tables base.',
      'Edit a document’s text or a single chunk, and the rows of a table.',
      'Build a website assistant from your site’s address in one step, and take its visitors’ chats live.',
    ],
    docs: [
      { label: 'Tutorial: build a help-desk agent from documents and a spreadsheet', href: DOCS.agentTutorial },
      { label: 'Guide: add an AI assistant to your website', href: DOCS.websiteAssistant },
      { label: 'Guide: rerank and filter an agent’s search results', href: DOCS.agentRerank },
      { label: 'Guide: create a tool', href: DOCS.createTool },
      { label: 'Guide: connect a tool to a prompt', href: DOCS.connectToolToPrompt },
      { label: 'Guide: configure payload capture', href: DOCS.payloadCapture },
    ],
    cta: {
      title: 'Build your first agent.',
      body: 'Create a knowledge base, upload a few documents, and attach it to an agent. Then ask it a question on the chat page. No credit card required.',
    },
  },

  evaluation: {
    slug: 'evaluation',
    name: 'Evaluation',
    primaryQuery: 'LLM evaluation platform',
    summary:
      'An LLM evaluation platform: score prompt versions and models on a dataset, judge live traffic on a standing rule, and optimize the next version.',
    eyebrow: 'Evaluation & optimization',
    // Kept to ~52 characters on purpose: the hero H1 wraps at roughly 18
    // characters a line at desktop, and the 70-character version ran to four
    // lines, which pushed both CTAs under the fold on an 800px-tall laptop.
    title: 'An LLM evaluation platform with prompt optimization.',
    lead: 'Build a dataset from real feedback, by hand, or from a CSV or JSON file, and run it across prompt versions and models. Read the result cell by cell, and let the optimizer draft candidate rewrites before you move the production alias.',
    metaTitle: 'LLM evaluation platform with prompt optimization — AcruxCore',
    metaDescription:
      'An open-source LLM evaluation platform: score prompt versions and models on a dataset, judge live traffic with standing rules, and optimize prompts.',
    icon: (
      <Ic>
        <rect x={4} y={12} width={4} height={8} rx={1} />
        <rect x={10} y={7} width={4} height={13} rx={1} />
        <rect x={16} y={3} width={4} height={17} rx={1} />
      </Ic>
    ),
    capabilitiesTitle: 'Datasets, experiments, per-cell results and an optimizer.',
    capabilities: [
      {
        title: 'Datasets, however you start',
        body: 'Examples come from feedback on real traces, from rows you write or import from a CSV or JSON file, or from live calls a standing rule scored badly. A prompt with no traffic yet can still be evaluated.',
      },
      {
        title: 'Experiments as sweeps',
        body: 'An experiment is a dataset crossed with prompt versions and models. Ask "does the new version beat production on the cheaper model?" and get a grid instead of an opinion.',
      },
      {
        title: 'Per-cell results',
        body: 'Read every combination back individually — scores, outputs, and the judge reason — so a win in the aggregate cannot hide a regression on the cases you care about.',
      },
      {
        title: 'An optimizer that drafts the next version',
        body: 'An optimize run has a model write several rewrites of your live prompt, and scores each on the same cases as production. A rewrite that drops or invents a variable is discarded, and promoting one commits a real version.',
      },
    ],
    code: [
      { id: 'curl', filename: 'experiment.sh', label: 'CURL', lang: 'curl', html: EVALUATION_CODE },
      { id: 'ts', filename: 'experiment.ts', label: 'TS', lang: 'TypeScript', html: EVALUATION_CODE_TS },
      { id: 'py', filename: 'experiment.py', label: 'PY', lang: 'Python', html: EVALUATION_CODE_PY },
    ],
    sections: [
      {
        eyebrow: 'Offline and online',
        title: 'Evaluate before deployment, monitor after it.',
        lead: 'The same judge runs in two places: on demand against a fixed dataset, and continuously against traffic that is already live.',
        cards: [
          {
            title: 'Offline experiments',
            body: 'A grid of prompt versions and models over one dataset, run when you ask for it. This is the one that gates a promotion, because every variant sees identical inputs.',
          },
          {
            title: 'Online rules',
            body: 'A standing rule matches live LLM calls, and a worker scores them shortly after the response returns. Nothing is held back from your user while judging happens.',
          },
          {
            title: 'What judging costs',
            body: 'By default, a rule samples 10% of matching calls and stops at 500 judge calls a day. Judge calls run on your own gateway keys, and a breached budget disables the rule and notifies the owners.',
          },
        ],
        note: 'Only LLM calls are judged. A rule never scores a tool span.',
        links: [{ label: 'Guide: score live traffic with an evaluation rule', href: DOCS.evaluationRules }],
      },
    ],
    shot: {
      src: '/img/features/evaluation-report.png',
      darkSrc: '/img/features/evaluation-report-dark.png',
      alt: 'An AcruxCore run report comparing two prompt versions on four models. The leaderboard ranks the eight pairs from 96.6, for v2 on deepseek-v4.1-flash, down to 86.3, for v1 on qwen3.7-flash, and the matrix below it has one column per model.',
      caption: 'A run report: the leaderboard, then the grid. The version that production serves is labelled, so every score has a baseline beside it.',
      width: 1280,
      height: 800,
    },
    dashboard: [
      'Build a dataset from feedback, write the first examples by hand, or import a CSV or JSON file.',
      'Configure a run across prompt versions and models in one form.',
      'Compare outputs side by side, then drill into a single cell.',
      "Start an optimize run from a dataset and review each candidate's diff.",
      'Promote the winning version to production the moment you are convinced.',
    ],
    docs: [
      { label: 'Guide: evaluate a prompt', href: DOCS.evaluatePrompt },
      { label: 'Guide: improve a prompt from feedback', href: DOCS.improveFromFeedback },
      { label: 'Guide: evaluate with conversation history', href: DOCS.evaluateWithHistory },
      { label: 'API: datasets', href: DOCS.datasetsApi },
      { label: 'API: experiments & runs', href: `${DOCS.apiReference}/experiments` },
    ],
    cta: {
      title: 'Build your first evaluation dataset.',
      body: 'Write two examples by hand, import a CSV, or pull them from feedback, then run one prompt across two versions and compare. No credit card required.',
    },
  },

  audit: {
    slug: 'audit',
    name: 'Audit',
    primaryQuery: 'audit log',
    summary:
      'An audit log of every recorded action — keys, members, gateway, secrets, prompts and tools — filtered by area, event or actor.',
    eyebrow: 'Audit trail',
    title: 'An audit log of every change your team makes.',
    lead: 'Who revoked that key, who changed a role, who moved production to v7. Every write the platform performs is recorded with the person behind it, and the whole team reads back as one list you can filter and share.',
    metaTitle: 'LLM audit log of every team change — AcruxCore',
    metaDescription:
      'An LLM audit log of every recorded action — API keys, members, gateway credentials, secrets, prompts and tools. Filter by area, event type or person.',
    icon: (
      <Ic>
        <rect x={4} y={3} width={16} height={18} rx={2} />
        <path d="M8 8h8M8 12h5" />
        <path d="m8.5 17 1.5 1.5L13 15" />
      </Ic>
    ),
    capabilitiesTitle: 'Coverage, grouping, per-actor filters and role gating.',
    capabilities: [
      {
        title: 'One list for the whole team',
        body: 'Thirty-nine kinds of event across eight areas — keys, members and invites, gateway, secrets, settings, prompts, tools and evaluations — newest first, in one place instead of one tab per resource.',
      },
      {
        title: 'A readable line, not a row of ids',
        body: 'Each event carries its own detail: the key name, the alias move as production · v1 → v2, the budget as team · monthly · $50.00. A member change names the person by email, including someone who has already left.',
      },
      {
        title: 'Filters that narrow, in the URL',
        body: 'Pick an area, then one event inside it, then the person who did it. Every filter and the page number live in the address, so a filtered view can be pasted into a ticket and opened by a teammate.',
      },
      {
        title: 'Owner and admin only',
        body: 'A member without the role never sees the screen or the nav item. The read takes a signed-in session rather than an API key, because a record of what people did should not be readable by a program holding a key.',
      },
    ],
    code: [{ id: 'curl', filename: 'audit.sh', label: 'CURL', lang: 'curl', html: AUDIT_CODE }],
    sections: [
      {
        eyebrow: 'Coverage',
        title: 'What the trail records.',
        lead: 'The filter groups the thirty-nine event types into these eight areas.',
        table: {
          head: ['Area', 'What it records'],
          rows: [
            [
              'Prompts',
              'Created, renamed, updated and deleted, plus every version commit, alias promotion and alias deletion.',
            ],
            [
              'Tools',
              'Created, version committed, alias promoted, version superseded, and every prompt binding set or removed.',
            ],
            [
              'Members & invites',
              'Invited, joined, role changed, removed, invite revoked — each naming the person it happened to.',
            ],
            ['API keys', 'Generated, with the name the key was given, and revoked.'],
            [
              'Gateway',
              'Provider credentials, gateway models, virtual keys and budgets — added, updated, deleted or revoked.',
            ],
            [
              'Secrets',
              'Created, rotated and deleted. The name is recorded and the value never is, so the trail cannot leak what it protects.',
            ],
            ['Evaluations', 'Datasets created and deleted, and evaluation rules created, updated and deleted.'],
            ['Settings', 'Trace payload capture switched on or off for the team.'],
          ],
        },
        note: 'Model calls are traces, not audit events, so a completion never appears here. There is no CSV or JSON export and no retention setting yet: every event is kept.',
        links: [{ label: 'Reference: team audit trail', href: DOCS.auditApi }],
      },
    ],
    shot: {
      src: '/img/features/team-audit.png',
      darkSrc: '/img/features/team-audit-dark.png',
      alt: 'The AcruxCore team audit trail filtered to the Gateway area, showing 284 matching events. The rows are provider credentials and gateway models being deleted, each with its detail and the email of the person who did it.',
      caption: 'The trail filtered to one area: the count follows the filter, and the filter is in the URL.',
      width: 1280,
      height: 800,
    },
    dashboard: [
      'Read every recorded action in the team, newest first, 25 to a page.',
      'Filter by area, then narrow to a single event type inside it.',
      'Filter by the person who did it — including someone who has left the team.',
      'Jump from a prompt or tool event straight to the prompt it changed.',
      'Share what you are looking at by copying the URL.',
    ],
    docs: [
      { label: 'Guide: read the team audit trail', href: DOCS.auditTrail },
      { label: 'Guide: manage team roles and permissions', href: DOCS.teamRoles },
      { label: 'Guide: invite a teammate', href: DOCS.inviteTeammate },
      { label: 'Core concepts', href: DOCS.coreConcepts },
    ],
    cta: {
      title: 'Read your team’s trail.',
      body: 'Open Team → Audit trail and filter it down to the change you are looking for. Nothing to switch on: every action your team has already taken is recorded.',
    },
  },
  mcp: {
    slug: 'mcp',
    name: 'MCP server',
    primaryQuery: 'MCP server for prompt management',
    summary:
      'An MCP server for prompt management. Claude Code, Claude Desktop, Cursor and other MCP clients can list, version, promote and run your prompts.',
    eyebrow: 'Model Context Protocol',
    title: 'An MCP server for prompt management and tracing.',
    lead: 'Connect Claude Code, Claude Desktop, Cursor or any other MCP client to your AcruxCore team. The assistant gets 49 tools for prompts, the gateway, the tool catalog, knowledge bases, agents, traces and evaluations. You ask in plain language, and the assistant picks the tool.',
    metaTitle: 'MCP server for prompt management — AcruxCore',
    metaDescription:
      'An MCP server for prompt management: Claude Code, Cursor and other MCP clients version, promote and run your prompts, then read the trace of each run.',
    icon: (
      <Ic>
        <path d="M9 3v5" />
        <path d="M15 3v5" />
        <path d="M6 8h12v3a6 6 0 0 1-12 0V8Z" />
        <path d="M12 17v4" />
      </Ic>
    ),
    capabilitiesTitle: 'Two ways to connect, 49 tools, slash commands and a read-only mode.',
    capabilities: [
      {
        title: 'Hosted or local',
        body: 'The hosted endpoint at /api/v1/mcp uses Streamable HTTP, so you install nothing. The local server is a Node 20 program that runs on your machine over stdio.',
      },
      {
        title: '49 tools in seven toolsets',
        body: 'The toolsets are prompts, gateway, tools, knowledge, agents, traces and evaluations. Each tool comes with a name, a description and its arguments, and the assistant reads them to choose a tool for your request.',
      },
      {
        title: 'Prompts as slash commands',
        body: 'Each prompt you store in AcruxCore is also offered as an MCP prompt template, using the version that production points at. In Claude Code, the prompt support-reply becomes the slash command /mcp__acruxcore__support-reply.',
      },
      {
        title: 'A read-only mode',
        body: 'Add ?read-only=true to the hosted URL, or start the local server with --read-only, and you get 27 tools. The assistant can list, read, render and diff, but it cannot create, commit, promote, run or search anything.',
      },
    ],
    code: [
      { id: 'cli', filename: 'terminal.sh', label: 'CLI', lang: 'Claude Code', html: MCP_CODE_CLI },
      { id: 'json', filename: 'mcp.json', label: 'JSON', lang: 'Claude Desktop and Cursor config', html: MCP_CODE_JSON },
      { id: 'curl', filename: 'tools-list.sh', label: 'CURL', lang: 'curl', html: MCP_CODE_CURL },
    ],
    sections: [
      {
        eyebrow: 'A real session',
        title: 'One message, six tool calls.',
        lead: 'In one message, we asked Claude Code to commit version 2 of a prompt, compare version 2 with version 1, promote version 2 to production, run the prompt and open the trace of the run. Claude Code called six tools, one after the other.',
        table: {
          head: ['Tool', 'What came back'],
          rows: [
            ['get_prompt', 'One version, with the production and staging aliases both on v1.'],
            ['commit_prompt_version', 'Version 2. Production still pointed at v1, because a commit moves no alias.'],
            ['diff_prompt_versions', 'The prompt messages of v1 and v2 are the same. Only the model changed.'],
            ['promote_prompt_alias', 'The production alias now points at version 2.'],
            ['run_prompt', 'The answer from the model, sent through the gateway, for $0.0000141.'],
            ['get_trace', 'The trace of that run: status ok, 1 span, 46 tokens and $0.0000141.'],
          ],
        },
        note: 'The team audit trail records each step, under the name of the person who created the API key. The cost of the run counts toward any gateway budget your team has set.',
      },
      {
        eyebrow: 'Access',
        title: 'The assistant can do what your key can do.',
        lead: 'The server signs in with your API key. An API key has the same role in the team as the person who created it.',
        cards: [
          {
            title: 'A viewer key',
            body: 'A key created by a team member with the viewer role can only read. An assistant with that key cannot save versions, move aliases or run prompts.',
          },
          {
            title: 'Fewer toolsets',
            body: 'The --toolsets prompts,traces option keeps only the toolsets you name. A shorter tool list also helps the assistant pick the right tool.',
          },
        ],
        note: 'The hosted server takes the same options as query parameters. No tool deletes anything: to delete a prompt, a tool or a dataset, use the dashboard or the API.',
        links: [{ label: 'Reference: MCP endpoint', href: DOCS.mcpApi }],
      },
      {
        eyebrow: 'The tools',
        title: 'What each toolset holds.',
        lead: 'Pass any of these toolset names to --toolsets to keep only those tools.',
        table: {
          head: ['Toolset', 'Tools'],
          rows: [
            [
              'prompts',
              'list_prompts, get_prompt, render_prompt, diff_prompt_versions, create_prompt, commit_prompt_version, promote_prompt_alias',
            ],
            ['gateway', 'run_prompt, chat_completion, list_models, get_gateway_usage, get_spending_limits'],
            ['tools', 'list_catalog_tools, get_catalog_tool, sync_catalog_tool, execute_catalog_tool'],
            [
              'knowledge',
              'list_knowledge_bases, get_knowledge_base, create_knowledge_base, update_knowledge_base, add_knowledge_document, get_knowledge_document, search_knowledge_base, query_knowledge_table, set_knowledge_sitemap, crawl_knowledge_sitemap',
            ],
            [
              'agents',
              'list_agents, get_agent, create_agent, update_agent, run_agent, list_agent_runs, get_agent_run',
            ],
            [
              'traces',
              'search_traces, get_trace, get_trace_analytics, list_sessions, get_session, submit_trace_feedback',
            ],
            [
              'evaluations',
              'list_datasets, get_dataset, create_dataset, add_dataset_example, run_experiment, list_experiment_runs, get_experiment_run, optimize_prompt, get_optimize_report, promote_optimize_candidate',
            ],
          ],
        },
        note: 'When a tool call fails, for example because a variable value is missing, the assistant receives the AcruxCore error code and message. The assistant can then fix the call and try again.',
      },
    ],
    // Drawn, not captured: the dashboard has no page that lists the MCP tools. Redraw it with
    // scripts/mcp-tools-image.mjs after the server's tools change; mcp-toolsets.test.ts fails
    // when the counts below no longer match the server's source.
    shot: {
      src: '/img/features/mcp-tools.png',
      darkSrc: '/img/features/mcp-tools-dark.png',
      alt: 'The 49 tools of the AcruxCore MCP server, version 0.5.0, listed by toolset: 7 for prompts, 5 for the gateway, 4 for the tool catalog, 10 for knowledge bases, 7 for agents, 6 for traces and 10 for evaluations. A mark shows the 22 tools that write data or start a call, which the read-only option leaves out. The other 27 tools only read.',
      caption: 'The 49 tools an assistant gets, by toolset. The list is drawn from what the server returns to an MCP client.',
      width: 1280,
      height: 800,
    },
    dashboard: [
      'Create the API key the MCP server signs in with, under Account & keys.',
      'Open a prompt to see the version the assistant committed and the alias that points at it.',
      'Open Traces to read each run the assistant made, with its tokens, cost and model.',
      'Read each change the assistant made in the team audit trail, under the name of the key owner.',
    ],
    docs: [
      { label: 'Guide: connect an MCP client', href: DOCS.mcpGuide },
      { label: 'Guide: version a prompt', href: DOCS.versionPrompt },
      { label: 'Core concepts', href: DOCS.coreConcepts },
    ],
    cta: {
      title: 'Connect your first MCP client.',
      body: 'Create an API key, run one claude mcp add command, and ask Claude Code to list your prompts. No credit card required.',
    },
  },
};

/** The pillars as an ordered array — the canonical site-wide ordering. */
export const FEATURE_LIST: Feature[] = [
  FEATURES.prompts,
  FEATURES.gateway,
  FEATURES.tracing,
  FEATURES.tools,
  FEATURES.agents,
  FEATURES.evaluation,
  FEATURES.audit,
  FEATURES.mcp,
];
