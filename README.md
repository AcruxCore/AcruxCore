<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="apps/web/public/brand/lockup.svg">
    <source media="(prefers-color-scheme: light)" srcset="apps/web/public/brand/lockup-light.svg">
    <img alt="AcruxCore" src="apps/web/public/brand/lockup-light.svg" width="420">
  </picture>
</p>

<h3 align="center">Open-source LLM tracing, gateway and prompt management</h3>

<p align="center">Version your prompts and the tools they call, run both through one gateway,<br>and see every call, every tool failure and every change.</p>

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
  <img src="product-demo.gif" width="820" alt="The AcruxCore dashboard: creating a prompt, committing a version, attaching a tool, running it through the gateway on a real model, and opening the resulting trace">
</p>

<p align="center">
  <sub>Create a prompt · commit a version · attach a tool · run it on a real model · open the trace — one task, start to finish.</sub>
</p>

---

## ⭐ Why AcruxCore

Prompt platforms version the prompt. The tools that a prompt calls usually stay in your code, with no versions, no record of who changed them, and no view of when they fail. In AcruxCore a tool has the same things a prompt has: versions, aliases, an audit trail and its own error rate.

### How it differs from the others

Compared with Helicone, Langfuse, Laminar, MLflow, Opik and Phoenix ([full table below](#-how-it-compares)):

1. **Tools are versioned and run by the platform.** The others store no tools, or store only the schema. MLflow lists MCP servers.
2. **The audit log is free.** None of the six has one without a paid plan or Enterprise licence.
3. **The gateway sits in the request path.** Routing, caching, budgets and virtual keys apply before the provider is called. Only Helicone and MLflow work the same way.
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
- 🤖 **[AI agents](https://acruxcore.com/features/agents)** — agents run on the server and answer from knowledge bases: your documents, your website's pages read from its sitemap, and SQL over your spreadsheets
- 💬 **[Website chat widget](https://docs.acruxcore.com/docs/guides/embed-an-agent-on-your-website)** — one script tag puts an agent on your site, with a per-visitor limit and a daily spend cap
- 🔌 **[MCP server](https://docs.acruxcore.com/docs/guides/connect-an-mcp-client)** — connect Claude Code, Claude Desktop or any Model Context Protocol client and let an assistant operate all of the above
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

## 📊 How it compares

Checked by hand against each project's own docs and a live self-hosted instance of every one of them, in **August–September 2026** — except the prompt-optimizer row, checked against each project's docs and source on 10 September 2026. Columns are alphabetical after ours; the rows we lose are in the table too, and the full write-ups are linked below it.

| # | | **AcruxCore** | Helicone | Langfuse | Laminar | MLflow | Opik | Phoenix |
|---|---|---|---|---|---|---|---|---|
| 1 | License | Apache 2.0 | Apache 2.0 | MIT, some parts paid-only | Apache 2.0 | Apache 2.0 | Apache 2.0 | Elastic 2.0 |
| 2 | Self-host | ✅ 1 command | ✅ 1 command | ✅ 1 command | ✅ 1 command | ✅ 1 command | ✅ 1 command | ✅ 1 command |
| 3 | Gateway in the request path | ✅ | ✅ | ❌ ingest-only | ❌ ingest-only | ✅ + guardrails | ❌ ingest-only | ❌ ingest-only |
| 4 | Versioned, executed tool catalog | ✅ | ❌ | ⚠️ schema only | ⚠️ schema only | ⚠️ MCP servers | ❌ | ❌ |
| 5 | `{% if %}` / `{% for %}` in prompts | ✅ | ❌ substitution | ❌ substitution | ❌ no registry | ✅ full Jinja2 | ⚠️ SDK only | ❌ substitution |
| 6 | Prompt optimizer (auto-rewrite from eval results) | ✅ | ❌ | ❌ | ❌ | ✅ SDK, experimental | ✅ SDK | ⚠️ separate repo |
| 7 | Audit log without paying | ✅ | ❌ | ❌ Enterprise | ❌ | ❌ | ❌ | ❌ |
| 8 | Built-in guardrails (PII / safety) | ❌ | ✅ | ⚠️ SDK hook | ✅ PII only | ✅ | ✅ | ❌ 3rd-party |
| 9 | Alerts to Slack or webhooks | ❌ email only | ✅ | ✅ | ✅ | ✅ spend only | ✅ | ❌ paid AX only |
| 10 | Human labeling queue | ❌ | ❌ | ✅ | ✅ | ❌ paid host only | ✅ | ⚠️ no queue |
| 11 | Organization → project hierarchy | ❌ single team | ⚠️ org only | ✅ | ✅ workspace | ❌ | ❌ | ❌ |
| 12 | GitHub stars | new project | 6.1k | 34.3k | 3.2k | 27.8k | 21.8k | 11.3k |

**Where they beat us.** Four rows go the other way. We ship no built-in guardrails, while Helicone, MLflow, Opik and Laminar (PII only) all do. Our alerts are email only — every platform except Phoenix can post to Slack or a webhook. There is no human labeling queue; Langfuse, Laminar and Opik have one. And there is no organization layer above the team, which Langfuse and Laminar both have. MLflow also matches us on two of our own rows: its gateway sits in the request path, and its prompt registry renders full Jinja2. Every project here is older than us and has a much larger community.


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

The [self-hosting guide](https://docs.acruxcore.com/docs/getting-started/self-host-with-docker) covers the reverse proxy, email, the owner account and upgrades.

Auth is in-app (Better Auth) — accounts, sessions and password hashes all live in your own Postgres. There's no identity vendor to sign up for, and the API applies pending migrations on boot.

**Free plan settings.** Set `PLATFORM_OPENROUTER_API_KEY` and new teams can use models you provide, within limits. Leave it unset and there is no free plan. Both the `api` and `worker` containers read these variables. Each limit has a default; `unlimited` turns one limit off, and `0` allows none.

| Variable | Default | Meaning |
|---|---|---|
| `PLATFORM_OPENROUTER_API_KEY` | unset | Turns the free plan on. Unset means no free plan |
| `FREE_PLAN_CHAT_MODEL` | `deepseek/deepseek-v4-flash` | OpenRouter model for answers |
| `FREE_PLAN_EMBEDDING_MODEL` | `openai/text-embedding-3-small` | OpenRouter model for indexing and search |
| `FREE_PLAN_BASE_URL` | `https://openrouter.ai/api/v1` | Where the platform key is sent |
| `FREE_PLAN_ANSWERS_PER_MONTH` | `100` | Answers per team per month |
| `FREE_PLAN_WEBSITE_PAGES` | `200` | Website pages per team |
| `FREE_PLAN_DOCUMENTS` | `20` | Documents per team |
| `FREE_PLAN_PDF_PAGES` | `50` | Pages per PDF |
| `FREE_PLAN_SPREADSHEET_FILES` | `5` | Spreadsheet tables per team, one per CSV file or XLSX sheet |
| `FREE_PLAN_SPREADSHEET_MB` | `5` | Spreadsheet megabytes per team |

A team leaves the free limits by connecting its own provider key with the **Unlock with your own key** button in the dashboard.

**Pin a release.** Both Compose files pull `latest` unless you set `ACRUXCORE_IMAGE_TAG` in `.env`, for example `ACRUXCORE_IMAGE_TAG=2026.11.1`. Each [release](https://github.com/AcruxCore/AcruxCore/releases) lists the database migrations, new environment variables and SDK versions it brings, so read the notes of every release between yours and the new one before you upgrade.

## 🧑‍💻 Contributing

Working on AcruxCore itself rather than just running it? See [CONTRIBUTING.md](./CONTRIBUTING.md) for the npm-workspaces setup, running the app from source, and tests — and [CLA.md](./CLA.md) before opening a pull request.

## 📄 License

[Apache License 2.0](./LICENSE) — permissive, OSI-approved, no gated or enterprise-only directory.

`packages/sdk`, `packages/sdk-python` and `packages/mcp-server` ship under their own **MIT** license, standard for published client libraries. All are permissive; the split is convention, not restriction.

The **AcruxCore** name and logo are trademarks, licensed separately — see [TRADEMARK.md](./TRADEMARK.md).
