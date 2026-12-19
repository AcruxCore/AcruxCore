# The same app on AcruxCore

This folder is the AcruxCore leg of the app in the blog post
[Langfuse vs LangSmith](https://acruxcore.com/blog/langfuse-vs-langsmith). The Langfuse and
LangSmith legs, and a description of the app, are in
[`../langfuse-vs-langsmith/`](../langfuse-vs-langsmith/).

The app, data, prompts and scorers are copies of the files in that folder. Only the
instrumentation differs. Every model call goes to z.ai `glm-5.3` with `reasoning_effort="low"`,
straight from the app, as in the other two legs.

## Results on all three platforms

These two measurements were made the same way on all three platforms. The blog post has the full
comparison.

| | AcruxCore | Langfuse | LangSmith | Source |
|---|---|---|---|---|
| Instrumentation lines | 15 (SDK leg), 68 (plain HTTP leg) | 11 | 18 | [`records/28`](records/28-instrumentation-line-counts.txt) |
| Live traffic, p50 / p95 (s) | 7.65 / 10.64 | 7.18 / 10.84 | 7.61 / 11.19 | [`records/23`](records/23-live-stats-three-platforms.txt) |
| Live traffic, cost per trace | $0.001616 | $0.001541 | $0.001693 | [`records/23`](records/23-live-stats-three-platforms.txt) |

- **Instrumentation lines** are the non-blank, non-comment lines between the
  `# --- instrumentation` markers in each leg.
- **Live traffic** is 30 messages sent to each platform at the same time, on 16 October 2026
  between 17:17:48 and 17:22:25 UTC (`records/22-*`). Latency and cost are each platform's own
  stored values, read back by `python/live_stats.py`. Latencies hold only for that window: the
  model was about twice as slow in a morning run the same day.

## Files

| Path | What it holds |
|---|---|
| `python/acruxcore_sdk_leg.py` | The app on the `acruxcore` Python SDK (0.18.0 or newer) |
| `python/acruxcore_leg.py` | The same app over the REST API with `httpx`, no SDK. Also holds the prompt, dataset and promote commands |
| `python/live_stats.py` | Reads latency and cost of root traces from AcruxCore, Langfuse and LangSmith |
| `python/common.py`, `pipeline.py`, `scoring.py`, `diff_runs.py` | Copies of the shared app files |
| `data/`, `prompts/` | Copies of the shared data and prompts |
| `RUNLOG.md` | Every step of our run, with what we saw |
| `records/` | Raw outputs, exports and screenshots, numbered in run order |

## Setup

Use Python 3.12.

```bash
python -m venv .venv
.venv/bin/pip install acruxcore openai httpx python-dotenv
```

Set these in a `.env` file next to the scripts, or in your shell:

```bash
ZAI_API_KEY=...                                  # z.ai key
ACRUXCORE_BASE_URL=https://api.acruxcore.com/api/v1
ACRUXCORE_API_KEY=acx_sk_...
```

Add a price for `glm-5.3` in Gateway → Models before you run, or the traces show no cost.

## Run it

Run these from the `python/` folder.

```bash
python acruxcore_leg.py push-prompts --version 1
python acruxcore_leg.py push-dataset
python acruxcore_sdk_leg.py run --id msg-06            # one traced message
python acruxcore_sdk_leg.py experiment --name v1       # 30 messages, 3 scores, one run
python acruxcore_leg.py push-prompts --version 2 --names scope-extract,scope-classify
python acruxcore_leg.py promote --names scope-extract,scope-classify --alias candidate --version 2
python acruxcore_leg.py experiment --alias candidate --only scope-extract,scope-classify --name v2
python acruxcore_sdk_leg.py live                       # 30 messages as production traffic
```

To measure live traffic on all three platforms, start the `live` command of each leg together,
then read the window back:

```bash
python live_stats.py --since 2026-10-16T17:17:48Z --until 2026-10-16T17:22:25Z
```

`live_stats.py` needs the Langfuse and LangSmith keys too; see the other folder's README.
