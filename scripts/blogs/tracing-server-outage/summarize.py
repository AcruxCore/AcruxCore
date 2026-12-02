"""Turn results/ into the post's tables.

  python summarize.py [tag ...]        # default: every run except smoke runs

For each run (results/<tool>-<tag>.*) it prints, per phase:
- app request latency p50 / p95 / p99 (ms, measured from when the request was due), and the
  same minus the untraced run's value for that percentile, which is what the SDK added;
- exceptions that reached the app;
- app RSS (MiB): at start, the highest in the phase, and at the end of the phase;
- traces sent, stored, lost, stored more than once, and stored without their child span;
plus, per run: how long the SDK's flush took at exit, when the backlog (everything sent before
recovery began) was fully visible, measured from the start of recovery, and the distinct lines
the SDK printed to stderr.
It also writes results/summary.json with every number it printed.
"""
import gzip
import json
import re
import statistics
import sys
from collections import Counter
from pathlib import Path

RESULTS = Path(__file__).parent / "results"
PHASES = ["baseline", "down", "slow", "recovery"]


def load(path: Path) -> list[dict]:
    """JSON lines from path, or from path.gz (the large files are committed compressed)."""
    gz = Path(f"{path}.gz")
    if path.exists():
        text = path.read_text()
    elif gz.exists():
        text = gzip.decompress(gz.read_bytes()).decode()
    else:
        return []
    return [json.loads(l) for l in text.splitlines() if l.strip()]


def pct(xs: list[float], p: float) -> float | None:
    if not xs:
        return None
    xs = sorted(xs)
    return round(xs[min(len(xs) - 1, int(round(p / 100 * (len(xs) - 1))))], 1)


def run_summary(base: Path) -> dict:
    ev = load(Path(f"{base}.events.jsonl"))
    start = {}
    for e in ev:
        if e["kind"] == "phase":
            start[e["name"]] = e.get("at", e["t"])
    if "end_of_load" not in start:
        return {}
    bounds = [(n, start[n]) for n in PHASES if n in start] + [("end", start["end_of_load"])]
    windows = {bounds[i][0]: (bounds[i][1], bounds[i + 1][1]) for i in range(len(bounds) - 1)}

    def phase_of(t: float) -> str | None:
        for n, (a, b) in windows.items():
            if a <= t < b:
                return n
        return None

    reqs = load(Path(f"{base}.requests.jsonl"))
    rss = load(Path(f"{base}.rss.jsonl"))
    stored_path = Path(f"{base}.stored.json")
    stored = json.loads(stored_path.read_text()) if stored_path.exists() and stored_path.read_text() else None
    out: dict = {"phases": {}}
    for n, (a, b) in windows.items():
        due = [r for r in reqs if a <= r["due"] < b]
        shed = sum(1 for r in due if r.get("shed"))
        rs = [r for r in due if not r.get("shed")]
        ms = [r["ms"] for r in rs]
        errs = Counter(r["err"].split(":")[0] for r in rs if r["err"])
        rr = [r["rss_mib"] for r in rss if a <= r["t"] < b]
        row = {"requests": len(due), "shed": shed, "p50": pct(ms, 50), "p95": pct(ms, 95), "p99": pct(ms, 99),
               "max": pct(ms, 100), "errors": dict(errs),
               "rss_max": max(rr) if rr else None, "rss_end": rr[-1] if rr else None,
               "threads_max": max((r.get("threads", 0) for r in rss if a <= r["t"] < b), default=None)}
        if stored is not None:
            # A trace is reported when its request ends, so it belongs to the phase it ended in.
            ended = [r for r in reqs if not r.get("shed") and a <= r["due"] + r["ms"] / 1000 < b]
            seqs = [r["seq"] for r in ended]
            got = [stored.get(f"req-{s:06d}") for s in seqs]
            row.update({"reported": len(seqs), "stored": sum(1 for g in got if g), "lost": sum(1 for g in got if not g),
                        "duplicated": sum(1 for g in got if g and g[0] > 1),
                        "incomplete": sum(1 for g in got if g and g[1] < 1)})
        out["phases"][n] = row
    out["rss_start"] = rss[0]["rss_mib"] if rss else None
    for e in ev:
        if e["kind"] == "app_done":
            out["shutdown_s"] = e.get("shutdown_s")
            out["unfinished"] = e.get("unfinished")
            out["rss_exit"] = e.get("rss_mib")
        if e["kind"] == "drained":
            out["drain_s"] = e["seconds"]
        if e["kind"] == "stack_started":
            out["restart_s"] = e["seconds"]
        if e["kind"] == "app_env":
            out["settings"] = e.get("non_default_settings") or {}
            out["packages"] = [p for p in e.get("packages", []) if p.split("==")[0] in
                               ("langfuse", "arize-phoenix-otel", "opik", "mlflow-tracing", "acruxcore",
                                "opentelemetry-sdk") or "sdk-python" in p]
    # Backlog: everything due before recovery began. Visible = first poll at which as many of
    # those traces were stored as at the end.
    if stored is not None and "recovery" in start:
        counts = [c for c in load(Path(f"{base}.counts.jsonl")) if "backlog_stored" in c]
        final = counts[-1]["backlog_stored"] if counts else None
        hit = next((c["t"] for c in counts if c["backlog_stored"] == final), None)
        out["backlog_final"] = final
        out["backlog_visible_s"] = round(hit - start["recovery"], 1) if hit is not None else None
    lines = [l["line"] for l in load(Path(f"{base}.stderr.jsonl")) if "line" in l]
    out["stderr_lines"] = len(lines)
    # Group lines that differ only by an object address, a number or a path.
    def shape(line: str) -> str:
        line = re.sub(r"0x[0-9a-f]+", "0x…", line)
        line = re.sub(r"/[^\s:'\"]+/", "…/", line)
        return re.sub(r"\d+(\.\d+)?", "N", line)
    out["stderr_distinct"] = [f"{c}x {l[:240]}" for l, c in Counter(shape(l) for l in lines).most_common(12)]
    return out


def main() -> None:
    tags = sys.argv[1:]
    runs = {}
    for ev in sorted(RESULTS.glob("*.events.jsonl")):
        name = ev.name.removesuffix(".events.jsonl")
        tag = name.split("-", 1)[1]
        if (tags and tag not in tags) or (not tags and "smoke" in tag):
            continue
        s = run_summary(RESULTS / name)
        if s:
            runs[name] = s
    # Untraced reference per percentile, from every "none" run, all phases pooled.
    ref = {}
    nones = [r for n, r in runs.items() if n.startswith("none-")]
    for p in ("p50", "p95", "p99"):
        vals = [ph[p] for r in nones for ph in r["phases"].values() if ph[p] is not None]
        ref[p] = round(statistics.median(vals), 1) if vals else None
    print(f"Untraced reference (median over none runs): {ref}\n")
    for name, s in runs.items():
        print(f"## {name}  packages={s.get('packages')} settings={s.get('settings')}")
        print("| phase | req | shed | p50 | p95 | p99 | max | +p50 | +p95 | +p99 | errors | RSS max | RSS end | thr | reported | stored | lost | dup | incomplete |")
        print("|---|" + "---|" * 18)
        for ph, r in s["phases"].items():
            add = {p: (round(r[p] - ref[p], 1) if r[p] is not None and ref[p] is not None else None)
                   for p in ("p50", "p95", "p99")}
            print(f"| {ph} | {r['requests']} | {r['shed']} | {r['p50']} | {r['p95']} | {r['p99']} | {r['max']} | {add['p50']} | "
                  f"{add['p95']} | {add['p99']} | {sum(r['errors'].values()) or 0} | {r['rss_max']} | {r['rss_end']} | "
                  f"{r['threads_max']} | {r.get('reported', '-')} | {r.get('stored', '-')} | {r.get('lost', '-')} | {r.get('duplicated', '-')} | "
                  f"{r.get('incomplete', '-')} |")
        print(f"RSS start {s.get('rss_start')} exit {s.get('rss_exit')}; flush at exit {s.get('shutdown_s')} s; "
              f"unfinished {s.get('unfinished')}; restart {s.get('restart_s')} s; backlog visible "
              f"{s.get('backlog_visible_s')} s after recovery (final {s.get('backlog_final')}); drain wait {s.get('drain_s')} s")
        print(f"stderr: {s['stderr_lines']} lines")
        for l in s["stderr_distinct"]:
            print(f"    {l}")
        print()
    (RESULTS / "summary.json").write_text(json.dumps({"reference": ref, "runs": runs}, indent=1))


if __name__ == "__main__":
    main()
