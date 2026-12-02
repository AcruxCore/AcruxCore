# Notes: tracing server outage benchmark (2026-11-24)

Method notes behind the post `apps/docs/blog/2026-12-02-tracing-server-down.md` and
issue #868. `README.md` has the run steps.

## Setup

Host: 24 cores, 62 GiB, NVMe, Fedora (kernel 7.2), Docker 29.9.2. Every other Docker stack on the
host was stopped for the runs. The app, the mock model, the proxy and the stack all run on this
one machine.

| Tool | Server (image) | SDK |
|---|---|---|
| Langfuse | 4.79.0 | `langfuse` 5.2.0 |
| Phoenix | 21.0.0 | `arize-phoenix-otel` 0.17.3 (`opentelemetry-sdk` 1.45.2) |
| Opik | 2.2.143 | `opik` 2.2.143 (matches the server) |
| MLflow | v3.18.0 | `mlflow-tracing` 3.18.0 |
| AcruxCore | API and worker built from PR #880 (`fix-6cb8969`), web `2026.11.13`; same code as release `2026.11.14` | `acruxcore` from PR #880 at `b2c76994`; same code as release 0.24.0 |

The server images are the ones pinned in `../langfuse-selfhost-measured` (latest releases on
2026-11-13); the SDKs are the latest on PyPI on 2026-11-24, except Opik's, which matches its server.

## Method decisions

- **Down** = the proxy refuses connections (and cuts open ones) AND the tool's containers are
  stopped. At the end of the phase the containers start again; the proxy stays closed until the
  tool's health URL answers, so the restart time counts as down time.
- **Slow** = the proxy holds every byte the server sends back for 5 s. Requests reach the server
  at once. Timeouts in the SDKs see a server that takes 5 s to answer.
- **Open-loop load**: request N is due at t0 + N/20 s, whatever happened to earlier ones, and its
  latency counts from when it was due. An SDK that blocks the event loop makes the requests behind
  it late, and that lateness is in the numbers.
- **Phase of a trace** for the loss counts = the phase its request ended in (the SDK reports a
  trace when its root span ends). Latency rows use the phase the request was due in.
- **Lost** = a `req-<seq>` root that no table holds at the end. **Incomplete** = a root stored
  without its `llm-call` child. **Duplicated** = a root stored more than once (by span id).
- **Backlog visible** = from the start of recovery until the number of stored traces sent before
  recovery stops growing (polled every 5 s).
- **Drain** = after the app exits, wait until the stored count has not changed for 120 s
  (at most 10 minutes).

## AcruxCore runs

All AcruxCore runs after the fix use the API image `fix-6cb8969` (built from PR #880 at `6cb8969c`;
no later commit on that branch changes API code) and the SDK from that branch.

- `acrux-r1`, `acrux-r2`: the SDK at `b2c76994`, default buffer 20,000 spans. These are the post's
  AcruxCore numbers.
- `acrux-buf10k-r1` (SDK `6cb8969c`) and `acrux-buf10k-r2` (SDK `fef45f37`): the same retry code
  with the first default of 10,000 spans. They lost 1,733 and 1,634 of the traces reported while
  the server was down, the oldest ones, because 10,000 spans hold about 4 minutes of this load and
  the outage lasted 5 min 12 s. That result is why the default became 20,000 (owner, 2026-11-24).
- `acrux-buffer20k-r1`: 10,000-span default code with `max_queued_spans=20000` set by hand, run to
  check the larger buffer before changing the default. Same code path as the new default.

The fix shipped as `acruxcore` 0.24.0 and server image `2026.11.14`, which `run.py` and
`requirements/acrux.txt` now use by default. The 0.24.0 release changed only version numbers after
`b2c76994`, and no commit after `6cb8969c` changed API code. `acrux-published-smoke` (2026-12-02)
checks the published pair: the full cycle with 1-minute phases (`--phase-min 1 --stable-s 30`)
stored 4,800 of 4,800 traces, all complete, none twice, with app p99 at 104 ms in every phase.
`summarize.py` skips smoke runs.

## AcruxCore before the fix

`results/acrux-pre-r1.*` is the release before the fix (`acruxcore` 0.23.0 from
`requirements/acrux-pre.txt`, image 2026.11.13). It
lost every trace reported while the server was down (issue #879). The post describes AcruxCore
with the fix only.

## Incidents during the runs

- 09:06 first Phoenix run (`results/aborted/phoenix-r1-uncapped.*`) never finished. Phoenix's
  default `register()` exports each span synchronously, on the app's event loop. While the
  server was down each export blocked the loop for up to 10 s (the OTLP exporter's retry
  window), so the open-loop scheduler kept creating requests nobody could serve. By 09:40 the
  app had finished 6,076 of 24,000 requests, held about 18,000 more, used 307 MiB, and had
  stored no trace for 20 minutes. Stopped by hand.
- 09:44 method change: `app.py` now turns a request away when 200 are already in flight
  (`MAX_IN_FLIGHT`), as a server at its connection limit would, and records it as `shed`. Normal
  load has about 2 in flight, so the runs before the change (`none-r1`, `acrux-pre-r1`,
  `langfuse-r1`) never came near the cap and were kept. `run_all.sh` resumed with `SKIP`.
