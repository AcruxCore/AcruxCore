# What happens to your app when the tracing server goes down

The harness and raw readings behind the post
[What happens to your app when the LLM tracing server goes down](https://acruxcore.com/blog/tracing-server-down).

An async Python app calls a mock model 20 times a second and traces every call with one tool's
own SDK at its default settings. Meanwhile the tool's self-hosted server is healthy for 5 minutes,
down for 5, slow for 5 (every response 5 s late) and healthy again for 5. The harness records what
the app felt (request latency, exceptions, memory) and what the server ended up with (traces
lost, duplicated, incomplete, and when the backlog showed up).

Tools: Langfuse, Phoenix, Opik, MLflow and AcruxCore, each from its official Docker Compose setup
as in [`../langfuse-selfhost-measured`](../langfuse-selfhost-measured).

## Run it

You need Docker with Compose, [uv](https://docs.astral.sh/uv/) and Python 3.12, and about 20 GB
of free memory for Opik.

```bash
# One virtualenv per SDK: they pin different OpenTelemetry versions.
for t in none langfuse phoenix opik mlflow acrux acrux-pre; do
  uv venv -p 3.12 .venvs/$t && VIRTUAL_ENV=.venvs/$t uv pip install -r requirements/$t.txt
done

# The upstream Compose files, at the commits we used.
export UP=$PWD/upstream && mkdir -p "$UP"
git clone https://github.com/langfuse/langfuse "$UP/langfuse" && git -C "$UP/langfuse" checkout 6decf5a
git clone https://github.com/Arize-ai/phoenix  "$UP/phoenix"  && git -C "$UP/phoenix"  checkout 588d0e8
git clone https://github.com/mlflow/mlflow     "$UP/mlflow"   && git -C "$UP/mlflow"   checkout b355c42
git clone https://github.com/comet-ml/opik     "$UP/opik"     && git -C "$UP/opik"     checkout c722c7d
export REPO=$(git rev-parse --show-toplevel)   # AcruxCore's docker-compose.local.yml

python run.py langfuse r1      # one tool, about 25 minutes
python summarize.py            # the post's tables, from results/
```

`run_all.sh` runs everything in the post (each tool twice, plus the untraced app), about six
hours. `run.py --phase-min 0.5` gives a two-minute smoke test of the whole cycle.

## Files

- `app.py`: the app under test, with one small adapter per SDK. Its docstring explains the
  open-loop load and why latency counts from when a request was due.
- `mock_model.py`: answers every call after 100 ms, so latency changes come from the SDK.
- `fault_proxy.py`: sits between the SDK and the server; `pass`, `down` (connections refused)
  or `slow` (every response held 5 s).
- `run.py`: one run: fresh stack, the four phases, the drain, the final count.
- `summarize.py`: per-phase tables and `results/summary.json`.
- `requirements/`: the pinned SDK for each tool. `acrux-pre.txt` is the AcruxCore release before
  the retry fix, used only by `run_all.sh`'s `pre-r1` run.
- `results/`: every run's raw files, described in `run.py`'s docstring.
- `NOTES.md`: method notes, versions, and anything odd during the runs.

If your numbers differ from ours, open an issue with your `results/` files.
