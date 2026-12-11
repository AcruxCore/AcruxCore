"""Check the raw test results are complete before grading.

    python3 check_answers.py

Exits 1 and lists every problem. Standard library only.
"""

from __future__ import annotations

import csv
import sys
from collections import Counter
from pathlib import Path

HERE = Path(__file__).resolve().parent
QUESTIONS = HERE / "questions.csv"
ANSWERS = HERE / "answers.csv"
BEHAVIOUR = HERE / "behaviour.csv"
TOOLS = ["tidio", "chatling", "tawkto", "crisp", "botsonic", "acruxcore"]
ANSWER_COLUMNS = ["tool", "question_id", "answer", "asked_at", "status"]
STATUSES = {"answered", "not_asked", "error"}
BEHAVIOUR_COLUMNS = ["tool", "check", "online", "result", "where_lead_appeared", "note"]
# Every tool needs one lead check and two handover checks: someone online, and nobody online.
BEHAVIOUR_NEEDED = Counter({("lead", "n/a"): 1, ("handover", "yes"): 1, ("handover", "no"): 1})


def _read(path: Path, columns: list[str]) -> tuple[list[dict[str, str]], list[str]]:
    if not path.is_file():
        return [], [f"{path.name} missing"]
    with path.open(newline="", encoding="utf-8") as f:
        reader = csv.DictReader(f)
        if reader.fieldnames != columns:
            return [], [f"{path.name}: columns are {reader.fieldnames}, want {columns}"]
        return list(reader), []


def check(
    answers: Path = ANSWERS, behaviour: Path = BEHAVIOUR, questions: Path = QUESTIONS
) -> list[str]:
    """Return every problem in answers.csv and behaviour.csv; empty when both are complete."""
    with questions.open(newline="", encoding="utf-8") as f:
        ids = [r["id"] for r in csv.DictReader(f)]

    problems: list[str] = []
    rows, errs = _read(answers, ANSWER_COLUMNS)
    problems += errs
    seen = Counter((r["tool"], r["question_id"]) for r in rows)
    for tool in TOOLS:
        for qid in ids:
            n = seen[(tool, qid)]
            if n != 1:
                problems.append(f"answers: {tool} {qid} appears {n} times, want 1")
    for r in rows:
        where = f"answers: {r['tool']} {r['question_id']}"
        if r["tool"] not in TOOLS:
            problems.append(f"{where}: unknown tool")
        if r["status"] not in STATUSES:
            problems.append(f"{where}: status {r['status']!r} not in {sorted(STATUSES)}")
        elif not r["answer"].strip():
            what = "answer" if r["status"] == "answered" else "reason"
            problems.append(f"{where}: {r['status']} row has no {what}")
        if r["status"] == "answered" and not r["asked_at"].strip():
            problems.append(f"{where}: answered row has no asked_at")

    rows, errs = _read(behaviour, BEHAVIOUR_COLUMNS)
    problems += errs
    if not errs:
        for tool in TOOLS:
            have = Counter((r["check"], r["online"]) for r in rows if r["tool"] == tool)
            for key, n in BEHAVIOUR_NEEDED.items():
                if have[key] != n:
                    problems.append(f"behaviour: {tool} {key[0]} online={key[1]} appears {have[key]} times, want {n}")
            for r in (r for r in rows if r["tool"] == tool):
                if not r["result"].strip():
                    problems.append(f"behaviour: {tool} {r['check']} online={r['online']} has no result")
    return problems


def main() -> int:
    problems = check()
    for p in problems:
        print(p)
    print(f"{len(problems)} problem(s)" if problems else "answers and behaviour complete")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
