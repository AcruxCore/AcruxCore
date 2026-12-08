# Changelog

All notable changes to `@acruxcoreai/mcp-server` are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this
package follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Unreleased

## 0.6.0 — 2026-12-08

### Added

- `set_knowledge_sitemap` takes `urls`, up to 10 sitemaps read in order, as well as one `url`.

## 0.5.0 — 2026-12-03

### Added

- `knowledge` toolset: create a knowledge base, add documents (text, CSV, or a file as base64),
  read their ingest status, search a base by meaning, run SQL on a tables base, and point a
  base at a website sitemap.
- `agents` toolset: create and update a server-side agent from a prompt, a model and up to 5
  knowledge bases, run it (`run_agent`, streamed, up to 300 s), and read its runs.
- `list_models` takes `kind` (`chat`, `embedding`, `decision` or `rerank`) and lists only that kind.
- `get_trace_analytics` filters by the `rerank` and `decision` span kinds.
- `run_agent` reports the server's error and the run id when the server fails after the run started,
  and STREAM_ENDED with the run id, to read with `get_agent_run`, when the stream drops mid-run.
- `update_knowledge_base` says the embedding model can change only while a base has no documents.

The two new toolsets are on by default. A client started with `--toolsets` keeps only the
toolsets it names, so it does not get them.

### Fixed

- A proxy's HTML 413 is reported as `PAYLOAD_TOO_LARGE` with a plain message, not the HTML page.

## 0.4.0 — 2026-11-22

### Added

- `get_trace` returns a `retrieval` field on search steps: the query, the documents with their
  scores, and repeats of an earlier search. It is kept when
  `include_payloads=false`, and the summary line counts search steps.

## 0.3.1 — 2026-10-31

### Fixed

- `create_prompt`'s description names the real conflict: 409 `PROMPT_NAME_TAKEN` when an active
  prompt in the team already has the name.

## 0.3.0 — 2026-10-22

### Added

- `judge_prompt` on `run_experiment` and `optimize_prompt`: the name or UUID of one of your
  prompts that grades instead of the built-in judge. The optimizer also reads it.
- `get_optimize_report` returns `judgePromptVersionId`, the judge prompt version that graded
  the run, or `null` for the built-in judge.
- `get_optimize_report` returns `rejectedRewrites`, why each dropped rewrite was dropped, and
  its summary says how many there were.

### Fixed

- `run_experiment` failed on every call with `judge_model is required`: it sent no judge model.
  It now takes a required `judge_model`, like `optimize_prompt`.

## 0.2.0 — 2026-10-22

### Added

- **`optimize_prompt`**, **`get_optimize_report`** and **`promote_optimize_candidate`**
  (`evaluations` toolset). Start an optimizer run, read each rewrite's score against the
  baseline with the candidate id and rationale, and ship one as a new version.
- `promote_optimize_candidate` refuses a rewrite that did not improve on at least one model,
  or that regressed or has no scores on any, unless `promote_without_improvement` is set.
  Read-only mode hides `optimize_prompt` and `promote_optimize_candidate`.
- `promote_optimize_candidate` moves the alias the run was scored against by default. It
  refuses when that alias now points at another version than the one scored, since nothing
  compared the rewrite with it; `promote_without_improvement` overrides this too.
- When six long rewrites do not fit in one result, `get_optimize_report` leaves out their
  messages (`messagesOmitted`) and keeps every id and score; `candidate_id` reads one in full.
- **`get_spending_limits`** (`gateway` toolset, read-only). Lists every budget with its
  period, limit, live spend, `remainingUsd`, `exhausted` and reset time, names the virtual
  key a budget belongs to, and lists the keys masked to their last four characters.

### Changed

- `run_prompt` and `chat_completion` now name the trace id on their summary line, as
  `trace_id <uuid>`. The JSON part also carries `request-id`, another UUID, and a client
  that took the first UUID it saw passed that one to `get_trace` and got a 404.

### Fixed

- `get_experiment_run` always reported "0 result(s)" on its summary line. It read
  `results.length`, but the API returns `results` as `{ total, succeeded, errored }`.

## 0.1.0 — 2026-10-18


First release.

### Added

- **Model Context Protocol server for AcruxCore**, shipped two ways: a stdio binary
  (`npx @acruxcoreai/mcp-server`) and a hosted Streamable HTTP endpoint at
  `POST /api/v1/mcp` on any AcruxCore instance. Both register the same tools, so a tool
  added once appears on both.
- **28 tools across five toolsets.** `prompts` — `list_prompts`, `get_prompt`,
  `render_prompt`, `diff_prompt_versions`, `create_prompt`, `commit_prompt_version`,
  `promote_prompt_alias`. `gateway` — `run_prompt`, `chat_completion`, `list_models`,
  `get_gateway_usage`. `tools` — `list_catalog_tools`, `get_catalog_tool`,
  `sync_catalog_tool`, `execute_catalog_tool`. `traces` — `search_traces`, `get_trace`,
  `get_trace_analytics`, `list_sessions`, `get_session`, `submit_trace_feedback`.
  `evaluations` — `list_datasets`, `get_dataset`, `create_dataset`,
  `add_dataset_example`, `run_experiment`, `list_experiment_runs`, `get_experiment_run`.
- **Registry prompts as MCP prompts.** Every prompt in the team's registry is exposed
  through MCP's prompts primitive at the `production` alias, with the version's template
  variables as typed arguments. `ACRUXCORE_MCP_PROMPT_ALIAS` selects a different alias.
- **`acruxcore://` resources.** `acruxcore://prompts/{name}/{alias}` reads back the raw,
  unrendered template of the version an alias points at;
  `acruxcore://traces/{traceId}` reads one trace with its full span tree.
- **Names work wherever ids do.** Any tool taking a prompt or a catalog tool accepts the
  name or the UUID, and an unknown name comes back as a `NOT_FOUND` listing the closest
  matches rather than a silent near-miss.
- **`--read-only` removes mutating tools from the listing** rather than refusing them
  when called, so a model cannot choose a tool it never sees.
- **`--toolsets`** narrows the surface to any subset of the five.
- Configuration by environment variable or CLI flag, the flag winning:
  `ACRUXCORE_API_KEY`, `ACRUXCORE_BASE_URL`, `ACRUXCORE_MCP_TOOLSETS`,
  `ACRUXCORE_MCP_READ_ONLY`, `ACRUXCORE_MCP_PROMPT_ALIAS`,
  `ACRUXCORE_MCP_MAX_TEXT_BYTES`, `ACRUXCORE_MCP_TIMEOUT_MS`.
- **`initialize` instructions follow the registered tools.** A `--read-only` server
  tells the model the connection is read-only and never names a tool it lacks.
- **`diff_prompt_versions` says when two versions have identical messages**, and points
  to `get_prompt` for comparing the bound models and settings.
