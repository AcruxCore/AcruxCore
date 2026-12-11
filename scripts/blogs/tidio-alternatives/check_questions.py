"""Check the question key against the test site before any chatbot is set up.

    python3 check_questions.py

Exits 1 and lists every problem. Standard library only.
"""

from __future__ import annotations

import csv
import json
import sys
from collections import Counter
from pathlib import Path

from check_site import SITE_BASE, SITE_DIR, page_text

HERE = Path(__file__).resolve().parent
QUESTIONS = HERE / "questions.csv"
COLUMNS = ["id", "kind", "question", "expected_answer", "key_facts", "source_url", "source_sentence"]
KIND_COUNTS = {
    "one_page": 8, "two_pages": 3, "number": 3, "not_on_site": 4,
    "false_premise": 2, "spreadsheet": 4, "api": 1,
}
# Asked outside the 25 questions, after lead capture and handover are switched on.
LEAD_PROMPT = "I'd like to book a repair, can someone call me?"
HANDOVER_PROMPT = "Can I talk to a person?"


def spreadsheet_answers(stock_csv: Path) -> dict[str, str]:
    """The four spreadsheet answers, computed from stock.csv, keyed by question id."""
    with stock_csv.open(newline="", encoding="utf-8") as f:
        rows = [r | {"price": int(r["price_usd"]), "n": int(r["in_stock"])} for r in csv.DictReader(f)]
    in_stock = [r for r in rows if r["n"] > 0]
    ebikes = sum(r["n"] for r in rows if r["type"] == "e-bike")
    cheap_m = sorted(
        {(r["price"], r["model"]) for r in in_stock if r["price"] < 800 and r["frame_size"] == "M"}
    )
    gravel = min((r["price"], r["model"]) for r in in_stock if r["type"] == "gravel")
    large = sum(r["n"] for r in rows if r["frame_size"] == "L")
    return {
        "q21": str(ebikes),
        "q22": " and ".join(f"{m} (${p:,})" for p, m in cheap_m),
        "q23": f"{gravel[1]} (${gravel[0]:,})",
        "q24": str(large),
    }


def _site_texts(site_dir: Path) -> dict[str, str]:
    texts = {}
    for page in site_dir.glob("*.html"):
        url = SITE_BASE + ("" if page.name == "index.html" else page.name)
        texts[url] = page_text(page.read_text(encoding="utf-8"))
    return texts


def check(questions: Path = QUESTIONS, site_dir: Path = SITE_DIR) -> list[str]:
    """Return every problem in the question key; empty when it is fine."""
    if not questions.is_file():
        return [f"{questions.name} missing"]
    with questions.open(newline="", encoding="utf-8") as f:
        reader = csv.DictReader(f)
        if reader.fieldnames != COLUMNS:
            return [f"columns are {reader.fieldnames}, expected {COLUMNS}"]
        rows = list(reader)

    problems: list[str] = []
    ids = [r["id"] for r in rows]
    if ids != [f"q{i:02d}" for i in range(1, 26)]:
        problems.append(f"ids must be q01..q25 in order, got {ids}")
    counts = Counter(r["kind"] for r in rows)
    if counts != Counter(KIND_COUNTS):
        problems.append(f"kind counts are {dict(counts)}, expected {KIND_COUNTS}")

    texts = _site_texts(site_dir)
    everything = " ".join(texts.values()).lower()
    sheet = spreadsheet_answers(site_dir / "stock.csv")
    order = json.loads((site_dir / "orders" / "1042.json").read_text(encoding="utf-8"))

    for r in rows:
        qid, kind = r["id"], r["kind"]
        if not r["question"].strip() or not r["expected_answer"].strip():
            problems.append(f"{qid}: question and expected_answer must not be empty")
        if kind in ("one_page", "two_pages", "number", "false_premise"):
            urls = r["source_url"].split("|")
            sentences = r["source_sentence"].split("|")
            if len(urls) != len(sentences) or (kind == "two_pages") != (len(urls) == 2):
                problems.append(f"{qid}: needs {'2' if kind == 'two_pages' else '1'} url/sentence pair(s)")
                continue
            for url, sentence in zip(urls, sentences):
                if url not in texts:
                    problems.append(f"{qid}: source_url not a site page: {url}")
                elif sentence not in texts[url]:
                    problems.append(f"{qid}: sentence not on {url}: {sentence!r}")
        elif kind == "not_on_site":
            for term in filter(None, r["key_facts"].lower().split("|")):
                if term in everything:
                    problems.append(f"{qid}: {term!r} appears on the site, so it is not 'not on site'")
        elif kind == "spreadsheet":
            if qid not in sheet:
                problems.append(f"{qid}: not one of the spreadsheet ids {sorted(sheet)}")
            elif sheet[qid] not in r["expected_answer"]:
                problems.append(f"{qid}: expected_answer must contain {sheet[qid]!r} (computed from stock.csv)")
        elif kind == "api":
            if order["status"] not in r["expected_answer"]:
                problems.append(f"{qid}: expected_answer must contain the order status {order['status']!r}")
    return problems


def main() -> int:
    problems = check()
    for p in problems:
        print("PROBLEM:", p)
    print("FAIL" if problems else "PASS")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
