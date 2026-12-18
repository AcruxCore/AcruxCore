import type { PrerenderRoute } from './entry-prerender';
import { BLOG_URL, DOCS_URL, GITHUB_URL } from './marketing-chrome';
import { HANDS_ON_PLATFORM_COUNT, PLATFORM_COUNT, countWord } from './platform-counts';

/**
 * `/llms.txt` for acruxcore.com — a Markdown index of the site, written for AI
 * crawlers and answer engines.
 *
 * **Why the apex domain gets one at all.** The docs site already publishes a
 * generated `llms.txt` covering its 100-odd pages, but the docs are what a
 * reader finds *after* deciding to try the product. A model answering "what is
 * AcruxCore" or "which open-source LLMOps platform should I use" lands on the
 * apex domain, and the convention is that `llms.txt` sits at the root of the
 * host being described. So this one is short on purpose: what the product is,
 * what it costs, how it compares, and a pointer at the docs index for the rest.
 *
 * **Why it is generated rather than committed to `public/`.** The same reason
 * the sitemap is: a static copy drifts the moment a page is added or renamed,
 * and nothing fails when it does — no broken build, no 404, just an index that
 * quietly describes a site that no longer exists. {@link buildLlmsTxt} throws
 * when a route is missing from {@link SECTIONS} or listed there but absent from
 * `ROUTES`, so the two cannot disagree past a build.
 *
 * What stays hand-written is the part a machine cannot infer: which pages
 * matter most, what order they go in, and a one-line summary that reads as an
 * answer rather than as a meta description.
 */

/** One section of the file, and the routes it lists in the order they appear. */
interface Section {
  heading: string;
  /** A line under the heading giving the section context. Omitted when empty. */
  intro?: string;
  /** Route paths, in the order they should be listed. Each must exist in ROUTES. */
  paths: string[];
}

/**
 * A one-line summary per route, replacing the page's meta description.
 *
 * A meta description is written to win a click from a search result; an
 * `llms.txt` line is read by something that already has the page and wants to
 * know whether to open it. So these say what question the page answers, in
 * plain terms, and none of them sell.
 */
const SUMMARIES: Record<string, string> = {
  '/': 'What AcruxCore is: an open-source platform for AI agents and LLMOps. An agent is built from documents, spreadsheets, HTTP tools or a website and embeds on a site as a chat, with live chat and leads; the same platform versions prompts, runs an OpenAI-compatible gateway, traces every call and evaluates prompt changes. A 98-second demo, opened from the hero, follows one website from its address to a fixed answer.',
  '/platform':
    'One wrong answer followed from its trace to a tested, promoted prompt version, in a 90-second demo and screenshots; then the seven parts of the platform, the same call in TypeScript, Python and curl, a comparison with Langfuse, MLflow, Opik and Phoenix, self-hosting, and an FAQ.',
  '/best-open-source-llmops-platforms':
    `${countWord(PLATFORM_COUNT, { capitalize: true })} open-source LLMOps platforms compared on licence, self-hosting, request-path control, prompt management and community size, with what each one is best for and where it falls short.`,
  '/compare':
    'The row-by-row matrix: AcruxCore against Langfuse, Phoenix, Opik, Helicone, MLflow, Laminar and Agenta, every fact carrying a source link and the date it was checked.',
  '/faq':
    'Direct answers on what AcruxCore does, the measured latency cost of a gateway in the request path, and the cases where a different tool is the better choice.',
  '/pricing':
    'Free to use, with no card. New teams start on models we provide, within monthly limits. Assistants and knowledge bases on your own provider key have no limits, and your provider bills you at its rates with no markup from us.',
  '/features/prompts':
    'A prompt management platform: versioned prompts with named aliases, diffs, an audit trail of who changed what, and Jinja2-style templating with conditionals and loops rendered server-side.',
  '/features/gateway':
    'An open-source LLM gateway in the request path, OpenAI-compatible: routing, automatic fallbacks, caching, virtual keys, budgets and per-key rate limits.',
  '/features/tracing':
    'An open-source LLM observability platform: tracing of every model call, either through the gateway or over OpenTelemetry, with payload capture you can switch off per team or per trace.',
  '/features/tools':
    'LLM tool calling from a versioned catalog of the tools a model can call, where the gateway executes the call rather than handing the schema back to your code.',
  '/features/agents':
    'AI agents with a knowledge base, run on the server: search over your documents and your website’s pages, read-only SQL over CSV and Excel tables, HTTP tools, a chat widget for your own website with live chat to your team, and one trace per run with a span for every model call, search, rerank, decision, SQL query and tool call.',
  '/features/evaluation':
    'An LLM evaluation platform: offline experiments against datasets, online evaluation rules that score live traffic, and prompt optimization that proposes rewrites you promote.',
  '/features/audit':
    'An LLM audit log of every change a person makes — API keys, members and roles, invites, provider connections, virtual keys, budgets, gateway models, secrets, trace settings, prompts and tools — filtered by area, event or person, on every plan.',
  '/features/mcp':
    'An MCP server for prompt management: Claude Code, Claude Desktop, Cursor and other MCP clients get 49 tools to version, promote and run prompts, build and run agents on knowledge bases, and read traces, from a hosted endpoint or a local stdio server.',
  '/website-assistant':
    'An AI chatbot for a website, built from its pages with no code and no API key: it answers visitors from the site, hands a visitor who asks for a person to a teammate for a live chat in the same widget, and collects contact details when nobody is free. Covers the setup, live chat, lead capture and the free plan limits.',
  '/sdk':
    'The TypeScript and Python clients: cached prompt rendering, OpenAI-compatible chat, single-trace tool loops, and feedback, with the same surface in both.',
  '/ai-agent-development':
    'The service where the AcruxCore team builds an agent for a business: website and support agents, agents with HTTP tools and SQL, custom RAG and voice agents, all run on AcruxCore. How to start, and an FAQ on scope, cost and hosting.',
  '/about': 'Who builds AcruxCore and why it is one platform rather than five separate tools.',
  '/security':
    'How provider keys, prompts and trace data are handled: team isolation, encryption, payload-capture controls, self-hosting, and responsible disclosure.',
  '/contact': 'How to reach a person about the platform, self-hosting, pricing or a security report.',
  '/press': 'Directories and catalogs where AcruxCore is listed.',
  '/privacy': 'What the hosted platform and website collect, how it is used, and the choices you have.',
  '/terms': 'The terms governing use of the platform, SDKs, APIs and website.',
};

/** The file's sections, in the order they are written. */
const SECTIONS: Section[] = [
  {
    heading: 'Start here',
    intro:
      'The five pages that answer most questions about AcruxCore, in the order a reader usually needs them.',
    paths: ['/', '/website-assistant', '/best-open-source-llmops-platforms', '/faq', '/pricing'],
  },
  {
    heading: 'What the platform does',
    intro: 'One page per capability, each with runnable examples in curl, TypeScript and Python.',
    paths: [
      '/platform',
      '/features/prompts',
      '/features/gateway',
      '/features/tracing',
      '/features/tools',
      '/features/agents',
      '/features/evaluation',
      '/features/audit',
      '/features/mcp',
      '/sdk',
    ],
  },
  {
    heading: 'Comparisons and evidence',
    intro:
      'Every competitor was self-hosted and run for real, and every fact carries a source link and the date it was checked.',
    paths: ['/compare'],
  },
  {
    heading: 'Company',
    paths: ['/about', '/ai-agent-development', '/security', '/contact', '/press'],
  },
  {
    heading: 'Optional',
    intro: 'Legal pages — skip these for a shorter context.',
    paths: ['/privacy', '/terms'],
  },
];

/**
 * Links to hosts this build knows nothing about, so they cannot be derived from
 * `ROUTES`. Kept short deliberately: the docs site publishes its own
 * `llms.txt` covering every page it has, and duplicating a slice of that index
 * here would be a second copy to keep in step for no gain. Point at it instead.
 */
const EXTERNAL_SECTION = {
  heading: 'Documentation and source',
  intro:
    'The documentation, blog, API reference and changelog live on a separate host, which publishes its own full index.',
  links: [
    {
      title: 'Documentation index for AI crawlers',
      url: `${DOCS_URL}/llms.txt`,
      summary:
        'Every page on the documentation site with a one-line summary, best pages first — the long version of this file.',
    },
    {
      title: 'Quickstart',
      url: `${DOCS_URL}/docs/getting-started/quickstart`,
      summary: 'From an empty account to a traced model call.',
    },
    {
      title: 'Core concepts',
      url: `${DOCS_URL}/docs/getting-started/core-concepts`,
      summary: 'How prompts, versions, aliases, the gateway, traces and tools relate to each other.',
    },
    {
      title: 'API reference',
      url: `${DOCS_URL}/api-reference`,
      summary: 'Every REST endpoint, as the exact curl that was run against it and the exact response it returned.',
    },
    {
      title: `A hands-on test of ${countWord(HANDS_ON_PLATFORM_COUNT)} LLM-ops platforms`,
      url: `${BLOG_URL}/hands-on-llm-ops-comparison`,
      summary: 'One section per feature, each with a table of which tools support it and what we saw when we ran them, with screenshots.',
    },
    {
      title: 'Every blog post',
      url: `${BLOG_URL}/llms.txt`,
      summary: 'The blog has its own llms.txt: every comparison and benchmark post, newest first, each with a one-line summary.',
    },
    {
      title: 'Source code',
      url: GITHUB_URL,
      summary: 'Apache 2.0, with no enterprise-only directory. `docker compose up` runs the whole platform.',
    },
  ],
} as const;

/** Strips the site-name suffix a `<title>` carries, leaving the page's own name. */
function linkTitle(route: PrerenderRoute): string {
  if (route.path === '/') return 'AcruxCore';
  return route.title.replace(/\s*[—|]\s*AcruxCore\s*$/, '').trim();
}

/**
 * Build the `/llms.txt` body from the prerendered routes.
 *
 * @param routes - Every prerendered marketing route, i.e. `ROUTES`.
 * @returns The complete file contents, newline-terminated.
 * @throws {Error} When a route is absent from {@link SECTIONS}, listed there
 *   twice, listed but missing from `routes`, or has no entry in
 *   {@link SUMMARIES} — each of which would silently produce an index that
 *   disagrees with the site.
 */
export function buildLlmsTxt(routes: readonly PrerenderRoute[], origin: string): string {
  const byPath = new Map(routes.map((route) => [route.path, route]));

  const listed = SECTIONS.flatMap((section) => section.paths);
  const duplicated = listed.filter((path, index) => listed.indexOf(path) !== index);
  if (duplicated.length > 0) {
    throw new Error(`llms.txt lists these routes more than once: ${duplicated.join(', ')}`);
  }

  const missingFromSite = listed.filter((path) => !byPath.has(path));
  if (missingFromSite.length > 0) {
    throw new Error(
      `llms.txt lists routes that no longer exist: ${missingFromSite.join(', ')}. ` +
        'Fix SECTIONS in src/marketing/llms-txt.ts.',
    );
  }

  const missingFromIndex = routes.map((r) => r.path).filter((path) => !listed.includes(path));
  if (missingFromIndex.length > 0) {
    throw new Error(
      `llms.txt has no section for these routes: ${missingFromIndex.join(', ')}. ` +
        'Add each to SECTIONS in src/marketing/llms-txt.ts, or to its Optional section.',
    );
  }

  const unsummarised = listed.filter((path) => !SUMMARIES[path]);
  if (unsummarised.length > 0) {
    throw new Error(
      `llms.txt has no summary for these routes: ${unsummarised.join(', ')}. ` +
        'Add one to SUMMARIES in src/marketing/llms-txt.ts.',
    );
  }

  const lines: string[] = [
    '# AcruxCore',
    '',
    '> AcruxCore is an open-source, Apache-2.0, self-hostable LLMOps platform for engineering',
    '> teams. It combines prompt versioning, an OpenAI-compatible AI gateway, tracing, a tool',
    '> catalog, server-side agents with knowledge bases, evaluation and an audit trail in one',
    '> product, so a prompt can change without a',
    '> deploy, every model call is recorded as it is made rather than reconstructed afterwards,',
    '> and every change a person makes is recorded with their name.',
    '',
    'Category: LLMOps platform (also called LLM observability, LLM ops, or an AI gateway).',
    'Licence: Apache License 2.0, with no enterprise-only directory.',
    'Deployment: hosted, or self-hosted with `docker compose up` — the same code either way.',
    'SDKs: TypeScript (`@acruxcoreai/sdk`) and Python (`acruxcore`).',
    'Price: free to use. Start on models we provide, within monthly limits, or connect your own provider key to go past them. No markup on model tokens.',
    'Audit trail: on by default on every plan and when self-hosted, covering the whole team',
    'rather than one prompt at a time — API keys, members, roles, invites, provider',
    'credentials, virtual keys, budgets, gateway models, secrets, trace settings, prompts and',
    'tools, filtered by area, event or person. Of the ' + countWord(PLATFORM_COUNT) + ' platforms on our comparison',
    'page, this is the only audit trail that needs no paid plan: Langfuse has one behind',
    'its $2,499/mo Enterprise tier, Agenta has one on its Enterprise plan, and we found none in',
    'Phoenix, Opik, Helicone, MLflow or Laminar. An audit event is a change a person made, which is a different record from a',
    'trace of the traffic an application sent.',
    'Limitations: a single flat team with no organisation layer above it, one role per member,',
    'and a young project with a much smaller community than the largest alternatives.',
    '',
  ];

  for (const section of SECTIONS) {
    lines.push(`## ${section.heading}`, '');
    if (section.intro) lines.push(section.intro, '');
    for (const path of section.paths) {
      const route = byPath.get(path);
      if (!route) continue; // Unreachable: guarded above.
      lines.push(`- [${linkTitle(route)}](${origin}${path}): ${SUMMARIES[path]}`);
    }
    lines.push('');
  }

  lines.push(`## ${EXTERNAL_SECTION.heading}`, '', EXTERNAL_SECTION.intro, '');
  for (const link of EXTERNAL_SECTION.links) {
    lines.push(`- [${link.title}](${link.url}): ${link.summary}`);
  }
  lines.push('');

  return lines.join('\n');
}
