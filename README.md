<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="apps/web/public/brand/lockup.svg">
    <source media="(prefers-color-scheme: light)" srcset="apps/web/public/brand/lockup-light.svg">
    <img alt="AcruxCore" src="apps/web/public/brand/lockup-light.svg" width="420">
  </picture>
</p>

<h3 align="center">The open-source platform for AI agents and LLMOps</h3>

<p align="center">Build an agent from your documents, spreadsheets, tools or website, and put it on your site as a chat.<br>Your own app calls models through the same gateway as the agent, with versioned prompts.<br>Every answer and every call is a trace you can open, score and fix.</p>

<p align="center">
  <a href="https://acruxcore.com">Website</a> ·
  <a href="https://docs.acruxcore.com">Docs</a> ·
  <a href="https://acruxcore.com/blog/">Blog</a> ·
  <a href="https://docs.acruxcore.com/changelog">Changelog</a> ·
  <a href="#-self-hosting">Self-hosting</a>
</p>

<p align="center">
  <a href="./LICENSE"><img alt="License" src="https://img.shields.io/badge/license-Apache%202.0-blue"></a>
  <a href="https://www.npmjs.com/package/@acruxcoreai/sdk"><img alt="npm" src="https://img.shields.io/npm/v/@acruxcoreai/sdk?label=npm%20sdk"></a>
  <a href="https://pypi.org/project/acruxcore/"><img alt="PyPI" src="https://img.shields.io/pypi/v/acruxcore?label=pypi%20sdk"></a>
  <a href="https://hub.docker.com/r/acruxcore/api"><img alt="Docker Hub" src="https://img.shields.io/docker/pulls/acruxcore/api?label=docker%20pulls"></a>
</p>

---

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/readme/platform-overview-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/readme/platform-overview-light.svg">
    <img src="docs/readme/platform-overview-light.svg" width="900" alt="How AcruxCore fits together. Top: documents, a website and spreadsheets go into knowledge bases, which an agent searches and queries on the server. The agent answers in a website chat widget, hands a visitor to a teammate in live chat, captures leads, or answers your own code. Bottom: the agent's model calls and your own app's calls go through one AI gateway to the model providers, with prompts, a tool catalog, tracing, evaluation, an audit log and an MCP server around every call.">
  </picture>
</p>

---

## 🤖 Agents and website chat

An agent answers from your own content. AcruxCore runs the whole loop on its servers, so your app sends one message and gets the answer back. Each search, SQL query and tool call is a span in the run's trace.

<p align="center">
  <img src="docs/readme/website-assistant-demo.gif" width="820" alt="Setting up a website assistant: the owner enters the site's address, and AcruxCore reads the pages and builds the assistant. Then a visitor on the site asks the chat widget for a person, a teammate clicks Take in the dashboard, and the two talk in the same chat window while the agent stays out of it.">
</p>

<p align="center">
  <sub>Give it your website's address · it reads your pages and builds the assistant · a visitor asks for a person · a teammate takes the chat from the dashboard.</sub>
</p>

- 📚 **Knowledge bases (RAG)** — upload PDF, Word, Markdown or text files; the agent searches their chunks, with an optional reranker and a relevance cut-off
- 🌐 **Your website as a source** — add up to 10 sitemaps and the crawler reads up to 1000 pages, then re-reads changed pages daily or weekly
- 🧮 **SQL over spreadsheets** — each CSV file and Excel sheet becomes a table, and the agent writes a SELECT for counts, sums and filters
- 🛠️ **HTTP tools** — an agent calls tools from the catalog, including [an endpoint on your own backend](https://docs.acruxcore.com/docs/guides/let-an-agent-call-your-own-backend)
- 💬 **[Website chat widget](https://docs.acruxcore.com/docs/guides/embed-an-agent-on-your-website)** — one script tag; it runs only on the domains you list, with a per-visitor hourly limit and a daily spend cap
- 🙋 **[Live chat](https://docs.acruxcore.com/docs/guides/chat-live-with-website-visitors)** — a visitor who asks for a person reaches a teammate who is Available, in the same widget
- 📇 **[Lead capture](https://docs.acruxcore.com/docs/guides/collect-leads-from-your-website-agent)** — when nobody is free, the agent saves the visitor's email or phone and your team gets an email
- 🔎 **Search from your code** — query a documents base from the SDK or the API without an agent, and get the passages back with their scores
- 🆓 **Free models to start** — on acruxcore.com a new team builds a website assistant on our models, within monthly limits; your own key lifts them

Start with the [website assistant guide](https://docs.acruxcore.com/docs/guides/add-an-ai-assistant-to-your-website) or the [help-desk agent tutorial](https://docs.acruxcore.com/docs/tutorials/build-a-help-desk-agent). Two short demos: [an agent answers from documents and a spreadsheet](https://media.acruxcore.com/agents-help-desk-run-2026-12-08.mp4), and [a website visitor is handed to a teammate](https://media.acruxcore.com/website-assistant-handover-2026-12-08.mp4).

## 📈 LLMOps platform

Prompt platforms version the prompt. The tools that a prompt calls usually stay in your code, with no versions, no record of who changed them, and no view of when they fail. In AcruxCore a tool has the same things a prompt has: versions, aliases, an audit trail and its own error rate.

<p align="center">
  <img src="docs/readme/prompt-to-trace.gif" width="820" alt="The AcruxCore dashboard: creating a prompt, committing a version, connecting a tool from the catalog, running the prompt with that tool in the Playground on a real model, and opening the trace with both model calls and the tool call">
</p>

<p align="center">
  <sub>Create a prompt · commit a version · connect a tool · run it on a real model · open the trace — one task, start to finish.</sub>
</p>

### How it differs from the others

Compared with Helicone, Langfuse, Laminar, MLflow, Opik and Phoenix ([full table below](#-how-it-compares)):

1. **Tools are versioned and run by the platform.** The others store no tools, or store only the schema. MLflow lists MCP servers.
2. **The audit log is free.** None of the six has one without a paid plan or Enterprise licence.
3. **The gateway sits in the request path.** Routing, caching, budgets and virtual keys apply before the provider is called. Helicone and MLflow work the same way, and so does Langfuse's gateway, in beta.
4. **Prompts are real templates.** `{% if %}` and `{% for %}` render on the server. Only MLflow also renders full Jinja2.
5. **Prompt rewrites run from the dashboard.** A failing eval run turns into candidate rewrites that are scored and promoted. Opik and MLflow have an optimizer only in their SDK.

### What you get

- 🧰 **Tool catalog** — define a tool once and version it; move an alias to change the tool every prompt calls
- ⚙️ **Tools that run** — HTTP tools run inside the gateway, and arguments are checked against the tool's schema first
- 🚨 **Tool failures** — call count, error rate and p50/p95 latency per tool; every tool call is a span in its trace
- 🧾 **Audit trail** — every recorded change to tools, prompts, keys, members, gateway and secrets, filtered by area, event or person
- 📝 **Prompt management** — version every prompt, diff any two versions, promote to production, render with Jinja2-style templating
- 🌐 **AI gateway** — one endpoint in front of OpenAI, Anthropic, Gemini and more, with routing, caching and retries
- 🔍 **Tracing** — every gateway request lands as a trace automatically, with no separate instrumentation to wire up
- 📊 **Evaluation** — run a prompt, or a full session, against a dataset and compare scores across runs
- 🔌 **[MCP server](https://docs.acruxcore.com/docs/guides/connect-an-mcp-client)** — connect Claude Code, Claude Desktop or any Model Context Protocol client and let an assistant operate the platform, agents and knowledge bases included
- 🔓 **Open source, self-hostable** — Apache 2.0, no gated or enterprise-only directory, run it on your own infra against your own Postgres

Hosted at [acruxcore.com](https://acruxcore.com) — or self-host it, below.

## 🚀 Quickstart (30 seconds)

Postgres, Redis, the API, the worker and the web app all come up from one file:

```bash
curl -O https://raw.githubusercontent.com/AcruxCore/AcruxCore/main/docker-compose.local.yml
docker compose -f docker-compose.local.yml up -d --wait
docker compose -f docker-compose.local.yml logs api | grep first-run
```

Open the `first-run` link that the last command prints, and create the owner account. The dashboard is at **http://localhost:8080**.

You do not need to clone the repository. Compose pulls the prebuilt [`acruxcore/api`](https://hub.docker.com/r/acruxcore/api), [`acruxcore/worker`](https://hub.docker.com/r/acruxcore/worker) and [`acruxcore/web`](https://hub.docker.com/r/acruxcore/web) images from Docker Hub. If port 8080 or 3001 is taken, set `WEB_PORT` or `API_PORT` in a `.env` file next to the Compose file. To run your own changes, clone the repository and add `--build`.

## 📦 Use it from code

| Package | Install | What it covers |
|---|---|---|
| TypeScript SDK | `npm install @acruxcoreai/sdk` | Prompts, the gateway, tracing, tools, agents and knowledge bases |
| Python SDK | `pip install acruxcore` | The same, as an async client |
| MCP server | `npx -y @acruxcoreai/mcp-server` | Claude Code, Claude Desktop or any MCP client |

The [docs](https://docs.acruxcore.com) cover each one, and the [API reference](https://docs.acruxcore.com/api-reference) lists every endpoint.

## 📊 How it compares

Checked by hand against each project's own docs and a live self-hosted instance of every one of them, in **August–September 2026** — except the prompt-optimizer row, checked against each project's docs and source on 10 September 2026, and Langfuse's gateway and guardrails, checked against its docs on 9 December 2026. Columns are alphabetical after ours; the rows we lose are in the table too, and the full write-ups are linked below it.

| # | | **AcruxCore** | Helicone | Langfuse | Laminar | MLflow | Opik | Phoenix |
|---|---|---|---|---|---|---|---|---|
| 1 | License | Apache 2.0 | Apache 2.0 | MIT, some parts paid-only | Apache 2.0 | Apache 2.0 | Apache 2.0 | Elastic 2.0 |
| 2 | Self-host | ✅ 1 command | ✅ 1 command | ✅ 1 command | ✅ 1 command | ✅ 1 command | ✅ 1 command | ✅ 1 command |
| 3 | Gateway in the request path | ✅ | ✅ | ✅ beta | ❌ ingest-only | ✅ + guardrails | ❌ ingest-only | ❌ ingest-only |
| 4 | Versioned, executed tool catalog | ✅ | ❌ | ⚠️ schema only | ⚠️ schema only | ⚠️ MCP servers | ❌ | ❌ |
| 5 | `{% if %}` / `{% for %}` in prompts | ✅ | ❌ substitution | ❌ substitution | ❌ no registry | ✅ full Jinja2 | ⚠️ SDK only | ❌ substitution |
| 6 | Prompt optimizer (auto-rewrite from eval results) | ✅ | ❌ | ❌ | ❌ | ✅ SDK, experimental | ✅ SDK | ⚠️ separate repo |
| 7 | Audit log without paying | ✅ | ❌ | ❌ Enterprise | ❌ | ❌ | ❌ | ❌ |
| 8 | Built-in guardrails (PII / safety) | ❌ | ✅ | ✅ in its gateway, beta | ✅ PII only | ✅ | ✅ | ❌ 3rd-party |
| 9 | Alerts to Slack or webhooks | ❌ email only | ✅ | ✅ | ✅ | ✅ spend only | ✅ | ❌ paid AX only |
| 10 | Human labeling queue | ❌ | ❌ | ✅ | ✅ | ❌ paid host only | ✅ | ⚠️ no queue |
| 11 | Organization → project hierarchy | ❌ single team | ⚠️ org only | ✅ | ✅ workspace | ❌ | ❌ | ❌ |
| 12 | GitHub stars | new project | 6.1k | 34.3k | 3.2k | 27.8k | 21.8k | 11.3k |

**Where they beat us.** Four rows go the other way. We ship no built-in guardrails, while Helicone, MLflow, Opik, Langfuse (in its beta gateway) and Laminar (PII only) all do. Our alerts are email only — every platform except Phoenix can post to Slack or a webhook. There is no human labeling queue; Langfuse, Laminar and Opik have one. And there is no organization layer above the team, which Langfuse and Laminar both have. MLflow also matches us on two of our own rows: its gateway sits in the request path, and its prompt registry renders full Jinja2. Langfuse's gateway sits in the request path too, in beta. Every project here is older than us and has a much larger community.


One app built and measured on three platforms: **[AcruxCore vs Langfuse vs LangSmith](https://acruxcore.com/blog/acruxcore-vs-langfuse-vs-langsmith)**. Hands-on comparisons, each built by running the same prompt on both platforms: **[Langfuse](https://acruxcore.com/blog/acruxcore-vs-langfuse)** · **[LangSmith](https://acruxcore.com/blog/acrux-core-vs-langsmith)** · **[Helicone](https://acruxcore.com/blog/acruxcore-vs-helicone)** · **[Laminar](https://acruxcore.com/blog/acruxcore-vs-laminar)** · **[MLflow](https://acruxcore.com/blog/acruxcore-vs-mlflow)** · **[Opik](https://acruxcore.com/blog/acruxcore-vs-opik)** · **[Phoenix](https://acruxcore.com/blog/acruxcore-vs-phoenix)** — or the [side-by-side matrix](https://acruxcore.com/compare).

## 🏠 Self-hosting

Two Compose files, for two different jobs:

- **`docker-compose.local.yml`** — the quickstart above. Every value already has a working default, nothing to fill in.
- **`docker-compose.yml`** — the production shape. Bring your own Postgres with the pgvector extension, and your own reverse proxy; every secret is required, none are defaulted. This is what `acruxcore.com` itself runs on a VPS, from the same Docker Hub images.

```bash
curl -O https://raw.githubusercontent.com/AcruxCore/AcruxCore/main/docker-compose.yml
curl -o .env https://raw.githubusercontent.com/AcruxCore/AcruxCore/main/.env.docker.example
openssl rand -base64 32   # → run once per secret: GATEWAY_ENCRYPTION_KEY, BETTER_AUTH_SECRET, EMAIL_UNSUBSCRIBE_SECRET
# set DATABASE_URL, DIRECT_URL, APP_URL and the secrets in .env
# pin a release: ACRUXCORE_IMAGE_TAG=2026.11.3 (see Releases for the latest)
docker network create mynetwork   # the stack joins this shared network; Compose won't create it
docker compose pull
docker compose up -d --no-build --wait
```

The [self-hosting guide](https://docs.acruxcore.com/docs/getting-started/self-host-with-docker) covers the reverse proxy, email, the owner account, the free plan and upgrades.

## 🧑‍💻 Contributing

Working on AcruxCore itself rather than just running it? See [CONTRIBUTING.md](./CONTRIBUTING.md) for the npm-workspaces setup, running the app from source, and tests — and [CLA.md](./CLA.md) before opening a pull request.

## 📄 License

[Apache License 2.0](./LICENSE) — permissive, OSI-approved, no gated or enterprise-only directory.

`packages/sdk`, `packages/sdk-python` and `packages/mcp-server` ship under their own **MIT** license, standard for published client libraries. All are permissive; the split is convention, not restriction.

The **AcruxCore** name and logo are trademarks, licensed separately — see [TRADEMARK.md](./TRADEMARK.md).
