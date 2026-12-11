"""Check the made-up bike-shop test site, locally and on its live host.

Run from anywhere:
    python3 check_site.py              # local files + live host
    python3 check_site.py --local-only # local files only

Exits 1 and lists every problem it finds. Standard library only.
"""

from __future__ import annotations

import csv
import json
import sys
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from html.parser import HTMLParser
from pathlib import Path

SITE_BASE = "https://acruxcore.github.io/bike-shop-test/"
SHOP_NAME = "Fernhill Cycle Works"
BANNER = f"{SHOP_NAME} is a made-up shop. Its pages exist to test website chatbots."
SITE_DIR = Path(__file__).resolve().parent / "site"
STOCK_COLUMNS = ["model", "type", "frame_size", "price_usd", "in_stock", "colour"]
STOCK_TYPES = {"road", "gravel", "mountain", "hybrid", "e-bike", "kids"}
FRAME_SIZES = {"S", "M", "L", "XL"}
ORDER_KEYS = {"order", "status", "ready_on", "item"}
SITEMAP_NS = "{http://www.sitemaps.org/schemas/sitemap/0.9}"


class _PageParser(HTMLParser):
    """Collects hrefs, script tags and visible text of one page."""

    def __init__(self) -> None:
        super().__init__()
        self.hrefs: list[str] = []
        self.has_script = False
        self.text: list[str] = []
        self._skip = 0

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag == "script":
            self.has_script = True
        if tag in ("script", "style"):
            self._skip += 1
        if tag == "a":
            href = dict(attrs).get("href")
            if href:
                self.hrefs.append(href)

    def handle_endtag(self, tag: str) -> None:
        if tag in ("script", "style") and self._skip:
            self._skip -= 1

    def handle_data(self, data: str) -> None:
        if not self._skip:
            self.text.append(data)


def page_text(html: str) -> str:
    """Visible text of a page with whitespace collapsed (used by check_questions.py too)."""
    p = _PageParser()
    p.feed(html)
    return " ".join(" ".join(p.text).split())


def sitemap_urls(site_dir: Path) -> list[str]:
    root = ET.parse(site_dir / "sitemap.xml").getroot()
    return [loc.text.strip() for loc in root.iter(f"{SITEMAP_NS}loc") if loc.text]


def check_local(site_dir: Path = SITE_DIR) -> list[str]:
    """Return every problem in the local site folder; empty when it is fine."""
    if not site_dir.is_dir():
        return [f"site folder missing: {site_dir}"]
    problems: list[str] = []
    pages = sorted(site_dir.glob("*.html"))
    if len(pages) < 15:
        problems.append(f"expected at least 15 pages, found {len(pages)}")

    try:
        listed = sitemap_urls(site_dir)
    except (OSError, ET.ParseError) as e:
        listed = []
        problems.append(f"sitemap.xml unreadable: {e}")

    for page in pages:
        html = page.read_text(encoding="utf-8")
        p = _PageParser()
        p.feed(html)
        if p.has_script:
            problems.append(f"{page.name}: has a <script> tag")
        if BANNER not in page_text(html):
            problems.append(f"{page.name}: banner sentence missing")
        url = SITE_BASE + ("" if page.name == "index.html" else page.name)
        if url not in listed:
            problems.append(f"{page.name}: not in sitemap.xml as {url}")
        for href in p.hrefs:
            if href.startswith(("http://", "https://", "/")):
                problems.append(f"{page.name}: link is not relative: {href}")
                continue
            target = href.split("#")[0]
            if target and not (site_dir / target).is_file():
                problems.append(f"{page.name}: link to missing file: {href}")

    for url in listed:
        if not url.startswith(SITE_BASE):
            problems.append(f"sitemap URL outside the site: {url}")

    problems += _check_stock(site_dir / "stock.csv")
    problems += _check_order(site_dir / "orders" / "1042.json")
    return problems


def _check_stock(path: Path) -> list[str]:
    if not path.is_file():
        return ["stock.csv missing"]
    with path.open(newline="", encoding="utf-8") as f:
        reader = csv.DictReader(f)
        if reader.fieldnames != STOCK_COLUMNS:
            return [f"stock.csv columns are {reader.fieldnames}, expected {STOCK_COLUMNS}"]
        rows = list(reader)
    problems = [] if len(rows) == 40 else [f"stock.csv has {len(rows)} rows, expected 40"]
    for i, r in enumerate(rows, start=2):
        if r["type"] not in STOCK_TYPES:
            problems.append(f"stock.csv line {i}: unknown type {r['type']!r}")
        if r["frame_size"] not in FRAME_SIZES:
            problems.append(f"stock.csv line {i}: unknown frame size {r['frame_size']!r}")
        if not r["price_usd"].isdigit() or not r["in_stock"].isdigit():
            problems.append(f"stock.csv line {i}: price_usd and in_stock must be whole numbers")
    return problems


def _check_order(path: Path) -> list[str]:
    if not path.is_file():
        return ["orders/1042.json missing"]
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as e:
        return [f"orders/1042.json is not JSON: {e}"]
    if set(data) != ORDER_KEYS:
        return [f"orders/1042.json keys are {sorted(data)}, expected {sorted(ORDER_KEYS)}"]
    return []


def check_live(base: str = SITE_BASE, site_dir: Path = SITE_DIR) -> list[str]:
    """Fetch every sitemap URL plus the data files from the live host; expect 200."""
    try:
        urls = sitemap_urls(site_dir)
    except (OSError, ET.ParseError) as e:
        return [f"sitemap.xml unreadable: {e}"]
    urls += [base + "sitemap.xml", base + "stock.csv", base + "orders/1042.json"]
    problems = []
    for url in urls:
        req = urllib.request.Request(url, headers={"User-Agent": "bike-shop-test-check/1.0"})
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                if r.status != 200:
                    problems.append(f"{url}: HTTP {r.status}")
        except urllib.error.URLError as e:
            problems.append(f"{url}: {e}")
    return problems


def main() -> int:
    problems = check_local()
    if "--local-only" not in sys.argv and not problems:
        problems += check_live()
    for p in problems:
        print("PROBLEM:", p)
    print("FAIL" if problems else "PASS")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
