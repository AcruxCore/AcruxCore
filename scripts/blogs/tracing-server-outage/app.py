"""The app under test: an async service that calls a model at a steady rate and traces each call.

  python app.py <tool> --seconds 1200 --rate 20 --model http://127.0.0.1:47100 --out results/<run>

<tool> is none, langfuse, phoenix, opik, mlflow or acrux. Run it with that tool's virtualenv
(requirements/<tool>.txt), because the SDKs pin different OpenTelemetry versions.

Every request is one trace with two spans, written the way each SDK's docs show:
  req-000123      the request handler (root; its name carries the sequence number)
  └─ llm-call     the model call, typed as an LLM/generation span where the SDK has a type
The sequence number in the root's name is how run.py counts what each server stored.

Load is open loop: request N is due at t0 + N/rate whether or not earlier ones finished, and
its latency is measured from when it was due. If the SDK blocks the event loop, requests that
should have started meanwhile are late, and that lateness counts. A closed loop would slow
the senders down instead and hide it. A request due while MAX_IN_FLIGHT requests are already
running is turned away (a row with "shed": true and no trace), as a server at its connection
limit would.

SDK settings are the defaults. The tool's endpoint and credentials come from environment
variables that run.py sets. The SDK's own output goes to stderr untouched (no logging config),
because that is what a user of the SDK sees by default; run.py timestamps each line.

Files written: <out>.requests.jsonl (one row per request) and <out>.rss.jsonl (process RSS once
a second, from a thread so it keeps sampling even when the event loop is stuck).
"""
import argparse
import asyncio
import json
import os
import sys
import threading
import time

import httpx

ENDPOINT = os.environ.get("TRACE_ENDPOINT", "")  # the fault proxy, never the tool directly
PAGE = 4096
# A real service limits the requests it works on at once and turns the rest away. Without a
# limit, an SDK that blocks the event loop piles up tens of thousands of requests, and the run
# measures that pile instead of the SDK. Normal load has about 2 in flight (20/s x 100 ms).
MAX_IN_FLIGHT = 200


def rss_mib() -> float:
    with open("/proc/self/statm") as f:
        return int(f.read().split()[1]) * PAGE / 1048576


class RssSampler(threading.Thread):
    def __init__(self, path: str) -> None:
        super().__init__(daemon=True)
        self.path, self.stop = path, threading.Event()

    def run(self) -> None:
        with open(self.path, "a") as f:
            while not self.stop.is_set():
                f.write(json.dumps({"t": round(time.time(), 2), "rss_mib": round(rss_mib(), 1),
                                    "threads": threading.active_count()}) + "\n")
                f.flush()
                self.stop.wait(1)


# ------------------------------------------------------------------ one adapter per SDK
# Each adapter has setup(), handle(seq, call_model) and shutdown(). handle() opens the root
# span named req-<seq>, and inside it a child span "llm-call" that awaits call_model().


class NoTracing:
    def setup(self) -> None:
        pass

    async def handle(self, seq: int, call_model) -> None:
        await call_model()

    def shutdown(self) -> None:
        pass


class Langfuse(NoTracing):
    def setup(self) -> None:
        from langfuse import Langfuse as Client
        self.lf = Client(public_key=os.environ["LANGFUSE_PUBLIC_KEY"], secret_key=os.environ["LANGFUSE_SECRET_KEY"],
                         host=ENDPOINT)

    async def handle(self, seq: int, call_model) -> None:
        with self.lf.start_as_current_observation(name=f"req-{seq:06d}", as_type="span"):
            with self.lf.start_as_current_observation(name="llm-call", as_type="generation", model="mock-model"):
                await call_model()

    def shutdown(self) -> None:
        self.lf.shutdown()


class Phoenix(NoTracing):
    def setup(self) -> None:
        from phoenix.otel import register
        # register() defaults: SimpleSpanProcessor (batch=False), OTLP over HTTP.
        # PHOENIX_BATCH=1 is the one non-default run: batch=True, what Phoenix's docs suggest
        # for production.
        extra = {"batch": True} if os.environ.get("PHOENIX_BATCH") == "1" else {}
        self.provider = register(project_name="outage", endpoint=f"{ENDPOINT}/v1/traces",
                                 headers={"Authorization": f"Bearer {os.environ['PHOENIX_API_KEY']}"}, **extra)
        self.tracer = self.provider.get_tracer("outage-app")

    async def handle(self, seq: int, call_model) -> None:
        with self.tracer.start_as_current_span(f"req-{seq:06d}", openinference_span_kind="chain"):
            with self.tracer.start_as_current_span("llm-call", openinference_span_kind="llm"):
                await call_model()

    def shutdown(self) -> None:
        self.provider.shutdown()


class Opik(NoTracing):
    def setup(self) -> None:
        import opik
        self.opik = opik
        opik.configure(use_local=True, url=ENDPOINT, force=True, automatic_approvals=True)

    async def handle(self, seq: int, call_model) -> None:
        with self.opik.start_as_current_span(name=f"req-{seq:06d}", project_name="outage"):
            with self.opik.start_as_current_span(name="llm-call", type="llm", project_name="outage"):
                await call_model()

    def shutdown(self) -> None:
        self.opik.flush_tracker()


class MLflow(NoTracing):
    def setup(self) -> None:
        import mlflow
        self.mlflow = mlflow
        mlflow.set_tracking_uri(ENDPOINT)
        mlflow.set_experiment("outage")

    async def handle(self, seq: int, call_model) -> None:
        with self.mlflow.start_span(name=f"req-{seq:06d}", span_type="CHAIN"):
            with self.mlflow.start_span(name="llm-call", span_type="LLM"):
                await call_model()

    def shutdown(self) -> None:
        self.mlflow.flush_trace_async_logging(terminate=True)


class Acrux(NoTracing):
    def setup(self) -> None:
        from acruxcore import AcruxCore
        # ACX_MAX_QUEUED_SPANS is the one non-default AcruxCore run: a bigger trace buffer.
        extra = {"max_queued_spans": int(os.environ["ACX_MAX_QUEUED_SPANS"])} \
            if os.environ.get("ACX_MAX_QUEUED_SPANS") else {}
        self.hub = AcruxCore(api_key=os.environ["ACRUXCORE_API_KEY"], base_url=f"{ENDPOINT}/api/v1", **extra)

    async def handle(self, seq: int, call_model) -> None:
        async with self.hub.traces.step(f"req-{seq:06d}", kind="agent"):
            async with self.hub.traces.step("llm-call", kind="llm"):
                await call_model()

    async def ashutdown(self) -> None:
        await self.hub.aclose()


ADAPTERS = {"none": NoTracing, "langfuse": Langfuse, "phoenix": Phoenix, "opik": Opik, "mlflow": MLflow,
            "acrux": Acrux}


async def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("tool", choices=ADAPTERS)
    ap.add_argument("--seconds", type=float, required=True)
    ap.add_argument("--rate", type=float, default=20)
    ap.add_argument("--model", default="http://127.0.0.1:47100")
    ap.add_argument("--out", required=True)
    ap.add_argument("--drain-timeout", type=float, default=120)
    a = ap.parse_args()

    rss = RssSampler(f"{a.out}.rss.jsonl")
    rss.start()
    adapter = ADAPTERS[a.tool]()
    adapter.setup()
    model = httpx.AsyncClient(base_url=a.model, timeout=30)

    async def call_model() -> None:
        r = await model.post("/v1/chat/completions", json={"model": "mock-model",
                                                           "messages": [{"role": "user", "content": "hi"}]})
        r.raise_for_status()

    rows = open(f"{a.out}.requests.jsonl", "a", buffering=1)
    inflight: set[asyncio.Task] = set()

    async def one(seq: int, due: float) -> None:
        err = None
        try:
            await adapter.handle(seq, call_model)
        except Exception as e:  # an exception the SDK let escape into the app
            err = f"{type(e).__name__}: {e}"[:300]
        rows.write(json.dumps({"seq": seq, "due": round(due, 3), "ms": round((time.time() - due) * 1000, 2),
                               "err": err}) + "\n")

    t0 = time.time()
    print(json.dumps({"ready": t0, "tool": a.tool, "rss_mib": round(rss_mib(), 1)}), flush=True)
    total = int(a.seconds * a.rate)
    for seq in range(total):
        due = t0 + seq / a.rate
        wait = due - time.time()
        if wait > 0:
            await asyncio.sleep(wait)
        if len(inflight) >= MAX_IN_FLIGHT:
            rows.write(json.dumps({"seq": seq, "due": round(due, 3), "ms": 0, "shed": True,
                                   "err": f"Shed: {MAX_IN_FLIGHT} requests already in flight"}) + "\n")
            continue
        task = asyncio.create_task(one(seq, due))
        inflight.add(task)
        task.add_done_callback(inflight.discard)

    sent_end = time.time()
    if inflight:
        await asyncio.wait(inflight, timeout=a.drain_timeout)
    left = len(inflight)
    rows.close()

    # Shutdown is timed: a flush that waits on a dead or slow server holds the process.
    s0 = time.time()
    if hasattr(adapter, "ashutdown"):
        await adapter.ashutdown()
    else:
        await asyncio.to_thread(adapter.shutdown)
    await model.aclose()
    print(json.dumps({"done": True, "sent": total, "sent_end": sent_end, "unfinished": left,
                      "shutdown_s": round(time.time() - s0, 2), "rss_mib": round(rss_mib(), 1)}), flush=True)
    rss.stop.set()


if __name__ == "__main__":
    asyncio.run(main())
