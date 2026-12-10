"""Run one outage test: a traced app at a steady rate while the tracing server goes down, then slow.

  python run.py <tool> <tag> [--phase-min 5] [--rate 20]

<tool> is none, langfuse, phoenix, opik, mlflow or acrux; <tag> names the run (r1, r2, ...).
Everything lands in results/<tool>-<tag>.*:

  .events.jsonl    phase boundaries, stack start/stop timings, the app's own summary, final counts
  .requests.jsonl  one row per app request (app.py): latency from when it was due, error if any
  .rss.jsonl       app RSS once a second (app.py)
  .stderr.jsonl    every line the app (that is, the SDK) printed to stderr, timestamped
  .counts.jsonl    root spans stored so far, polled every 5 s through the whole run and the drain
  .stored.json     at the end: for every req-<seq> stored, how many copies and child spans

Phases (each --phase-min long; the app runs through all four without restarting):
  1 baseline   server healthy
  2 down       the proxy refuses connections and the tool's containers are stopped; at the end
               the containers are started again and the proxy stays closed until the tool is
               ready, so "down" lasts until the server can answer
  3 slow       every response from the server reaches the SDK 5 s late (fault_proxy.py)
  4 recovery   server healthy
Then the app stops sending, flushes and exits, and the run waits until the stored count has not
changed for --stable-s seconds (at most --drain-max-min minutes) before the final count.

The stacks are the official Docker Compose setups from ../langfuse-selfhost-measured (compose.sh
and overrides/), each started fresh with empty volumes.
"""
import argparse
import json
import os
import subprocess
import sys
import threading
import time
import urllib.request
from pathlib import Path

HERE = Path(__file__).parent
STACKS = HERE.parent / "langfuse-selfhost-measured"
RESULTS = HERE / "results"
MOCK_PORT, PROXY_PORT, CONTROL_PORT = 47100, 47200, 47201
ACX_IMAGE_TAG = os.environ.get("ACX_IMAGE_TAG", "2026.11.14")


def sh(*cmd: str, check: bool = True, timeout: float | None = None) -> str:
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
    if check and r.returncode != 0:
        raise RuntimeError(f"{cmd} failed: {r.stderr[-800:]}")
    return r.stdout


def http(url: str, headers: dict | None = None, body: dict | None = None, timeout: float = 30) -> tuple[int, bytes]:
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, headers={**(headers or {}),
                                                          **({"Content-Type": "application/json"} if data else {})})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()
    except Exception:
        return 0, b""


def ch(container: str, q: str, *auth: str) -> str:
    return sh("docker", "exec", container, "clickhouse-client", *auth, "-q", q, timeout=120)


def psql(container: str, user: str, db: str, q: str) -> str:
    return sh("docker", "exec", container, "psql", "-U", user, "-d", db, "-tAF", "\t", "-c", q, timeout=120)


# ------------------------------------------------------------------ per-tool stacks
# port: the tool's host port (the proxy forwards to it). ready: its health URL.
# roots(): every stored root span named req-%, as "name<TAB>child_spans" lines, one per copy.


class Tool:
    port = 0
    ready = ""

    def __init__(self, project: str) -> None:
        self.p = project

    def env(self) -> dict:
        """Environment for the app: credentials the SDK needs."""
        return {}

    def setup(self) -> None:
        pass

    def roots(self) -> str:
        raise NotImplementedError


class NoTool(Tool):
    def roots(self) -> str:
        return ""


class Langfuse(Tool):
    port, ready = 43000, "http://localhost:43000/api/public/health"

    def env(self):
        return {"LANGFUSE_PUBLIC_KEY": "pk-lf-bench", "LANGFUSE_SECRET_KEY": "sk-lf-bench"}

    def roots(self):
        # Langfuse 4.x writes each observation to events_full; rows for one span can be
        # rewritten, so copies are counted by distinct span id, not by rows.
        return ch(f"{self.p}-clickhouse-1",
                  "select r.name, uniqExact(r.span_id) as copies, any(c.n) from "
                  "(select name, span_id, trace_id from events_full where project_id='bench-project' and name like 'req-%') r "
                  "left join (select trace_id, uniqExact(span_id) as n from events_full where project_id='bench-project' "
                  "and name='llm-call' group by trace_id) c on c.trace_id=r.trace_id group by r.name format TSV",
                  "--user", "clickhouse", "--password", "clickhouse")


class Phoenix(Tool):
    port, ready = 46006, "http://localhost:46006/healthz"

    def env(self):
        return {"PHOENIX_API_KEY": "benchadmin0001benchadmin0001benchadmin00"}

    def roots(self):
        return psql(f"{self.p}-db-1", "postgres", "postgres",
                    "select r.name, count(distinct r.span_id), max((select count(*) from spans c "
                    "where c.parent_id=r.span_id and c.name='llm-call')) from spans r where r.name like 'req-%' "
                    "group by r.name")


class MLflow(Tool):
    port, ready = 45000, "http://localhost:45000/health"

    def roots(self):
        return psql(f"{self.p}-postgres-1", "mlflow", "mlflow",
                    "select r.name, count(distinct r.span_id), max((select count(*) from spans c "
                    "where c.trace_id=r.trace_id and c.name='llm-call')) from spans r where r.name like 'req-%' "
                    "group by r.name")


class Opik(Tool):
    port, ready = 45173, "http://localhost:45173/api/is-alive/ping"

    def roots(self):
        return ch(f"{self.p}-clickhouse-1",
                  "select r.name, uniqExact(r.id), any(c.n) from "
                  "(select name, id, trace_id from opik.spans final where name like 'req-%') r left join "
                  "(select trace_id, uniqExact(id) as n from opik.spans final where name='llm-call' group by trace_id) c "
                  "on c.trace_id=r.trace_id group by r.name format TSV")


class Acrux(Tool):
    port, ready = 43001, "http://localhost:43001/api/v1/health"

    def setup(self):
        api = "http://localhost:43001/api/v1"
        hdr = {"Content-Type": "application/json", "Origin": "http://localhost:8080"}
        req = urllib.request.Request(f"{api}/auth/sign-up/email", data=json.dumps(
            {"email": "bench@acruxcore.test", "password": "bench-password-0001", "name": "Bench"}).encode(), headers=hdr)
        with urllib.request.urlopen(req, timeout=60) as r:
            cookie = next(v.split(";")[0] for k, v in r.getheaders()
                          if k.lower() == "set-cookie" and "session_token" in v)
        req = urllib.request.Request(f"{api}/api-keys", data=b'{"name":"bench"}', headers={**hdr, "Cookie": cookie})
        with urllib.request.urlopen(req, timeout=60) as r:
            self.key = json.load(r)["key"]

    def env(self):
        return {"ACRUXCORE_API_KEY": self.key}

    def roots(self):
        return psql(f"{self.p}-postgres-1", "acruxcore", "acruxcore",
                    "select r.name, count(*), max((select count(*) from spans c where c.trace_id=r.trace_id "
                    "and c.parent_span_ref=r.span_ref and c.name='llm-call')) from spans r where r.name like 'req-%' "
                    "group by r.name")


TOOLS = {"none": NoTool, "langfuse": Langfuse, "phoenix": Phoenix, "mlflow": MLflow, "opik": Opik, "acrux": Acrux}


# ------------------------------------------------------------------ the run


class Run:
    def __init__(self, tool: str, tag: str, a: argparse.Namespace) -> None:
        self.name, self.a = tool, a
        self.base = RESULTS / f"{tool}-{tag}"
        self.tool = TOOLS[tool](f"tso-{tool}-{tag}")
        self.procs: list[subprocess.Popen] = []
        self.recovery_seq: int | None = None
        for suffix in ("events.jsonl", "requests.jsonl", "rss.jsonl", "stderr.jsonl", "counts.jsonl"):
            Path(f"{self.base}.{suffix}").unlink(missing_ok=True)

    def event(self, kind: str, **kw) -> None:
        row = {"kind": kind, "t": round(time.time(), 2), **kw}
        with open(f"{self.base}.events.jsonl", "a") as f:
            f.write(json.dumps(row) + "\n")
        print(json.dumps(row), flush=True)

    def compose(self, *args: str, check: bool = False) -> str:
        env = {**os.environ, "ACX_IMAGE_TAG": ACX_IMAGE_TAG}
        r = subprocess.run([str(STACKS / "compose.sh"), self.name, self.tool.p, *args],
                           capture_output=True, text=True, env=env)
        with open(f"{self.base}.compose.log", "a") as f:
            f.write(f"$ compose {' '.join(args)}\n{r.stdout}{r.stderr}\n")
        if check and r.returncode != 0:
            raise RuntimeError(f"compose {args}: {r.stderr[-800:]}")
        return r.stdout

    def wait_ready(self, limit: float = 900) -> float | None:
        t0 = time.time()
        while time.time() - t0 < limit:
            code, _ = http(self.tool.ready, timeout=3)
            if 200 <= code < 400:
                return round(time.time() - t0, 1)
            time.sleep(1)
        return None

    def seqs(self) -> list[int] | None:
        """Sequence numbers of the stored roots, one entry per copy; None while the database is down."""
        try:
            out = []
            for line in self.tool.roots().splitlines():
                parts = line.split("\t")
                if len(parts) == 3 and parts[0].startswith("req-"):
                    out += [int(parts[0][4:])] * int(parts[1])
            return out
        except Exception:
            return None

    def count(self) -> int | None:
        s = self.seqs()
        return None if s is None else len(set(s))

    def poll_counts(self, stop: threading.Event) -> None:
        """Every 5 s: distinct roots stored, and how many of them were sent before recovery began
        (the backlog), so summarize.py can tell when the backlog became visible."""
        with open(f"{self.base}.counts.jsonl", "a") as f:
            while not stop.is_set():
                t = round(time.time(), 1)
                s = self.seqs()
                row = {"t": t, "stored": None if s is None else len(set(s))}
                if s is not None and self.recovery_seq is not None:
                    row["backlog_stored"] = len({x for x in s if x < self.recovery_seq})
                f.write(json.dumps(row) + "\n")
                f.flush()
                stop.wait(5)

    def proxy(self, mode: str) -> None:
        code, body = http(f"http://127.0.0.1:{CONTROL_PORT}/{mode}", timeout=10)
        assert code == 200 and body.decode() == mode, (code, body)
        self.event("proxy", mode=mode)

    def spawn(self, *args: str, env: dict | None = None, **kw) -> subprocess.Popen:
        p = subprocess.Popen(args, env={**os.environ, **(env or {})}, **kw)
        self.procs.append(p)
        return p

    def go(self) -> None:
        a, tool = self.a, self.tool
        phase_s = a.phase_min * 60
        if self.name != "none":
            self.compose("down", "-v", "--remove-orphans")
            t0 = time.time()
            self.compose("up", "-d", check=True)
            ready = self.wait_ready()
            self.event("stack_up", seconds=round(time.time() - t0, 1), ready=ready is not None,
                       image_tag=ACX_IMAGE_TAG if self.name == "acrux" else None)
            if ready is None:
                raise RuntimeError("stack never became ready")
            time.sleep(30)
            tool.setup()

        self.spawn(sys.executable, str(HERE / "mock_model.py"), "--port", str(MOCK_PORT), "--latency-ms", "100")
        self.spawn(sys.executable, str(HERE / "fault_proxy.py"), "--listen", str(PROXY_PORT),
                   "--upstream", str(tool.port or 1), "--control", str(CONTROL_PORT), "--delay", "5")
        time.sleep(1.5)

        py = str(HERE / ".venvs" / (a.venv or self.name) / "bin" / "python")
        env = {"TRACE_ENDPOINT": f"http://127.0.0.1:{PROXY_PORT}", **tool.env(), **a.app_env}
        if self.name == "opik":
            env["OPIK_URL_OVERRIDE"] = f"http://127.0.0.1:{PROXY_PORT}/api"
        app = self.spawn(py, str(HERE / "app.py"), self.name, "--seconds", str(4 * phase_s), "--rate", str(a.rate),
                         "--model", f"http://127.0.0.1:{MOCK_PORT}", "--out", str(self.base),
                         env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        freeze = sh("uv", "pip", "freeze", "--python", py, check=False).split()
        self.event("app_env", non_default_settings=a.app_env, packages=freeze)
        threading.Thread(target=self.read_stderr, args=(app,), daemon=True).start()
        # Some SDKs print a banner to stdout at setup (Phoenix does); keep it with stderr.
        while not (line := app.stdout.readline()).startswith('{"ready"'):
            if not line:
                raise RuntimeError("app exited before it was ready; see .stderr.jsonl")
            with open(f"{self.base}.stderr.jsonl", "a") as f:
                f.write(json.dumps({"t": round(time.time(), 2), "stdout": line.rstrip("\n")[:2000]}) + "\n")
        ready = json.loads(line)
        t0 = ready["ready"]
        self.event("app_ready", at=t0, rss_mib=ready["rss_mib"])

        stop = threading.Event()
        poller = threading.Thread(target=self.poll_counts, args=(stop,), daemon=True)
        if self.name != "none":
            poller.start()

        def until(t: float) -> None:
            time.sleep(max(0.0, t - time.time()))

        self.event("phase", name="baseline", at=t0)
        until(t0 + phase_s)
        if self.name != "none":
            self.proxy("down")
            self.event("phase", name="down")
            s = time.time()
            self.compose("stop")
            self.event("stack_stopped", seconds=round(time.time() - s, 1))
            until(t0 + 2 * phase_s)
            s = time.time()
            self.compose("start")
            r = self.wait_ready()
            self.event("stack_started", seconds=round(time.time() - s, 1), ready=r is not None)
            self.proxy("slow")
            self.event("phase", name="slow")
            until(t0 + 3 * phase_s)
            self.proxy("pass")
            self.recovery_seq = int((time.time() - t0) * a.rate)
            self.event("phase", name="recovery", first_seq=self.recovery_seq)
        until(t0 + 4 * phase_s)
        self.event("phase", name="end_of_load")

        out, _ = app.communicate()
        for l in out.splitlines():
            if l.startswith('{"done"'):
                self.event("app_done", **json.loads(l))
        self.event("app_exit", code=app.returncode)

        if self.name != "none":
            # Drain: wait until the stored count stops changing.
            start, last, last_change = time.time(), self.count(), time.time()
            while time.time() - start < a.drain_max_min * 60 and time.time() - last_change < a.stable_s:
                time.sleep(5)
                n = self.count()
                if n != last:
                    last, last_change = n, time.time()
            self.event("drained", seconds=round(time.time() - start, 1), stored=last,
                       stable_for=round(time.time() - last_change, 1))
            stop.set()
            raw = tool.roots()
            stored = {}
            for line in raw.splitlines():
                parts = line.split("\t")
                if len(parts) == 3:
                    stored[parts[0]] = [int(parts[1]), int(parts[2] or 0)]
            Path(f"{self.base}.stored.json").write_text(json.dumps(stored, sort_keys=True))
            self.event("stored", roots=len(stored))
            self.compose("logs", "--no-color", "--tail", "300")
            if not a.keep_up:
                self.compose("down", "-v", "--remove-orphans")

    def read_stderr(self, app: subprocess.Popen) -> None:
        with open(f"{self.base}.stderr.jsonl", "a") as f:
            for line in app.stderr:
                f.write(json.dumps({"t": round(time.time(), 2), "line": line.rstrip("\n")[:2000]}) + "\n")
                f.flush()

    def cleanup(self) -> None:
        for p in self.procs:
            if p.poll() is None:
                p.terminate()


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("tool", choices=TOOLS)
    ap.add_argument("tag")
    ap.add_argument("--phase-min", type=float, default=5)
    ap.add_argument("--rate", type=float, default=20)
    ap.add_argument("--drain-max-min", type=float, default=10)
    ap.add_argument("--stable-s", type=float, default=120)
    ap.add_argument("--keep-up", action="store_true")
    ap.add_argument("--venv", help="virtualenv under .venvs/ for the app (default: the tool's name)")
    ap.add_argument("--app-env", action="append", default=[], help="KEY=VALUE for the app, e.g. a non-default SDK setting")
    a = ap.parse_args()
    a.app_env = dict(kv.split("=", 1) for kv in a.app_env)
    RESULTS.mkdir(exist_ok=True)
    run = Run(a.tool, a.tag, a)
    try:
        run.go()
    finally:
        run.cleanup()


if __name__ == "__main__":
    main()
