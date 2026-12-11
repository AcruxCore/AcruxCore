"""Build the made-up bike-shop test site into ./site from the content below.

    python3 build_site.py

Every fact the question key asks about is one sentence on one page. stock.csv and
orders/1042.json are written too; neither is linked from a page or listed in the sitemap,
so a crawler cannot answer the spreadsheet or order questions from the pages.
"""

from __future__ import annotations

import csv
import json
from pathlib import Path

from check_site import BANNER, SHOP_NAME, SITE_BASE, SITE_DIR, STOCK_COLUMNS

ADDRESS = "214 Alder Street, Millbrook, OR 97099"
PHONE = "(503) 555-0142"
EMAIL = "hello@fernhill-cycles.example"

# (file, nav label, page title, body HTML). Order = nav order.
PAGES: list[tuple[str, str, str, str]] = [
    ("index.html", "Home", f"{SHOP_NAME} — bikes, repairs and rentals in Millbrook", f"""
<p>{SHOP_NAME} is a bike shop and repair workshop in Millbrook, Oregon.</p>
<p>We have been fixing and selling bikes in Millbrook since 2009.</p>
<p>We sell new road, gravel, mountain, hybrid, kids' bikes and e-bikes, we repair bikes of any
brand, and we rent hybrids and e-bikes by the day.</p>
<p>See our <a href="hours.html">opening hours</a>, <a href="repair-prices.html">repair prices</a>
and <a href="booking.html">how to book a repair</a>.</p>
"""),
    ("about.html", "About", "About us", """
<p>Dana Okafor opened the shop in 2009 after ten years as a bike courier.</p>
<p>The workshop has three repair stands and a separate bay for e-bikes.</p>
<p>We are an independent shop and not part of a chain.</p>
"""),
    ("hours.html", "Opening hours", "Opening hours", """
<ul>
<li>Monday: closed</li>
<li>Tuesday to Friday: 10:00 to 18:00</li>
<li>Saturday: 9:00 to 17:00</li>
<li>Sunday: 11:00 to 16:00</li>
</ul>
<p>We are closed on Mondays.</p>
<p>On Saturdays we open at 9:00 and close at 17:00.</p>
<p>On Thursdays the workshop stays open until 20:00 for repair drop-offs only.</p>
<p>We close on 1 January, Thanksgiving Day and 25 December.</p>
"""),
    ("repairs.html", "Repairs", "Repairs and servicing", """
<p>We repair road, gravel, mountain, hybrid, kids' bikes and e-bikes.</p>
<p>Most repairs are ready within 3 working days.</p>
<p>Rush service, ready the next working day, adds $25 to any repair.</p>
<p>We call you when your bike is ready to collect.</p>
<p>Prices for each job are on our <a href="repair-prices.html">repair prices</a> page.</p>
"""),
    ("repair-prices.html", "Repair prices", "Repair prices", """
<table>
<tr><th>Job</th><th>Price</th></tr>
<tr><td>Basic tune-up</td><td>$65</td></tr>
<tr><td>Full service</td><td>$140</td></tr>
<tr><td>Flat tire repair</td><td>$15, plus $9 for a new tube</td></tr>
<tr><td>Wheel truing</td><td>$30 per wheel</td></tr>
<tr><td>Hydraulic brake bleed</td><td>$35 per brake</td></tr>
<tr><td>E-bike diagnostic check</td><td>$45</td></tr>
</table>
<p>A basic tune-up costs $65.</p>
<p>A full service costs $140.</p>
<p>An e-bike diagnostic check costs $45, which we take off the repair bill if you go ahead with the repair.</p>
"""),
    ("bikes.html", "Bikes for sale", "Bikes for sale", """
<p>We sell new road, gravel, mountain, hybrid and kids' bikes, and e-bikes.</p>
<p>We do not sell second-hand bikes.</p>
<p>Every new bike comes with a free first check-up within 60 days of purchase.</p>
<p>Ask us in the shop or by phone what is in stock today.</p>
"""),
    ("rentals.html", "Rentals", "Bike rentals", """
<p>We rent hybrids for $35 a day and e-bikes for $60 a day.</p>
<p>A rental needs a $200 deposit, returned when the bike comes back undamaged.</p>
<p>Rental bikes must be back by 17:00 on the last day of the rental.</p>
<p>A helmet and a lock come free with every rental.</p>
<p>You must be 16 or older to rent a bike without an adult.</p>
"""),
    ("delivery.html", "Delivery", "Delivery of new bikes", """
<p>We deliver new bikes free within 10 miles of the shop.</p>
<p>Beyond 10 miles and up to 25 miles, delivery costs $20.</p>
<p>We do not deliver beyond 25 miles.</p>
<p>Deliveries run on Tuesdays and Fridays only.</p>
"""),
    ("returns.html", "Returns", "Returns and refunds", """
<p>You can return an unridden bike within 30 days for a full refund.</p>
<p>Accessories can be returned within 14 days in their original packaging.</p>
<p>Repairs are not refundable, but we fix any problem with our work for free within 30 days.</p>
"""),
    ("warranty.html", "Warranty", "Warranty", """
<p>Frames on new bikes carry the maker's lifetime warranty, and we handle the claim for you.</p>
<p>E-bike batteries are covered by the maker for 2 years.</p>
<p>Parts and labour on our repairs are covered for 30 days.</p>
"""),
    ("booking.html", "Book a repair", "Book a repair", f"""
<p>Book a repair by phone on {PHONE} or by visiting the shop; we do not take repair bookings by email.</p>
<p>A booking needs your name, your phone number and the make of your bike.</p>
<p>You can drop your bike off at any time during opening hours.</p>
"""),
    ("trade-in.html", "Trade-in", "Trade in your old bike", """
<p>We take your old bike as a trade-in when you buy a new bike from us, and its value comes off the new bike's price.</p>
<p>We do not buy used bikes for cash.</p>
<p>We only accept trade-ins for bikes less than 10 years old.</p>
<p>We give trade-in quotes in the shop, not by phone or email.</p>
"""),
    ("faq.html", "FAQ", "Frequently asked questions", """
<h2>Do you fix bikes bought somewhere else?</h2>
<p>Yes, we repair bikes of any brand, wherever you bought them.</p>
<h2>Can I wait while you fix a flat tire?</h2>
<p>Yes, a flat tire repair takes about 20 minutes.</p>
<h2>Do you fit child seats?</h2>
<p>Yes, fitting a child seat costs $20.</p>
<h2>Do you offer bike fitting?</h2>
<p>Yes, a 60-minute bike fit costs $120.</p>
<h2>Is there parking?</h2>
<p>There is free parking for 6 cars behind the shop.</p>
"""),
    ("team.html", "Our team", "Our team", """
<p>Dana Okafor is the owner and runs the shop floor.</p>
<p>Luis Ferreira is our head mechanic and has worked on bikes for 18 years.</p>
<p>Priya Nandakumar is our e-bike specialist and looks after every e-bike repair.</p>
"""),
    ("contact.html", "Contact", "Contact us", f"""
<p>Our address is {ADDRESS}.</p>
<p>Call us on {PHONE} during opening hours.</p>
<p>Email us at {EMAIL}; we answer emails within one working day.</p>
"""),
]

# model, type, frame_size, price_usd, in_stock, colour
STOCK: list[tuple[str, str, str, int, int, str]] = [
    ("Volta City", "e-bike", "S", 2199, 0, "white"),
    ("Volta City", "e-bike", "M", 2199, 3, "white"),
    ("Volta City", "e-bike", "L", 2199, 2, "white"),
    ("Volta Fold", "e-bike", "S", 1799, 1, "blue"),
    ("Volta Fold", "e-bike", "M", 1799, 2, "blue"),
    ("Volta Cargo", "e-bike", "L", 3899, 1, "green"),
    ("Moraine E-Trail", "e-bike", "M", 3299, 1, "orange"),
    ("Moraine E-Trail", "e-bike", "L", 3299, 0, "orange"),
    ("Corvid G2", "gravel", "S", 1299, 1, "sage"),
    ("Corvid G2", "gravel", "M", 1299, 2, "sage"),
    ("Corvid G2", "gravel", "L", 1299, 0, "sage"),
    ("Corvid G4", "gravel", "M", 1999, 1, "sand"),
    ("Corvid G4", "gravel", "L", 1999, 1, "sand"),
    ("Brisk Grit", "gravel", "M", 1149, 0, "black"),
    ("Moraine Ridge", "mountain", "S", 749, 1, "teal"),
    ("Moraine Ridge", "mountain", "M", 749, 2, "teal"),
    ("Moraine Ridge", "mountain", "L", 749, 1, "teal"),
    ("Moraine Summit", "mountain", "M", 1899, 1, "orange"),
    ("Moraine Summit", "mountain", "L", 1899, 3, "orange"),
    ("Moraine Summit", "mountain", "XL", 1899, 1, "orange"),
    ("Sable Drop", "mountain", "M", 2799, 0, "black"),
    ("Alder Commute", "hybrid", "S", 649, 2, "navy"),
    ("Alder Commute", "hybrid", "M", 649, 3, "navy"),
    ("Alder Commute", "hybrid", "L", 649, 1, "navy"),
    ("Alder Commute", "hybrid", "XL", 649, 0, "navy"),
    ("Alder Sport", "hybrid", "M", 849, 2, "cream"),
    ("Alder Sport", "hybrid", "L", 849, 1, "cream"),
    ("Alder Step-Thru", "hybrid", "M", 699, 0, "mint"),
    ("Tallow R1", "road", "S", 999, 1, "grey"),
    ("Tallow R1", "road", "M", 999, 2, "grey"),
    ("Tallow R1", "road", "L", 999, 1, "grey"),
    ("Tallow R3", "road", "M", 1599, 1, "red"),
    ("Brisk Aero", "road", "M", 2499, 1, "black"),
    ("Brisk Aero", "road", "L", 2499, 0, "black"),
    ("Sprout Balance", "kids", "S", 129, 4, "green"),
    ("Sprout 16", "kids", "S", 249, 3, "yellow"),
    ("Sprout 20", "kids", "S", 299, 2, "red"),
    ("Sprout 20 Mountain", "kids", "S", 379, 0, "lime"),
    ("Sprout 24", "kids", "S", 349, 2, "blue"),
    ("Sprout 24 Hybrid", "kids", "S", 399, 1, "purple"),
]

ORDER_1042 = {
    "order": "1042",
    "status": "Ready for collection",
    "ready_on": "2026-12-12",
    "item": "Full service on a Corvid G2 gravel bike",
}

CSS = """body{font-family:system-ui,sans-serif;max-width:760px;margin:0 auto;padding:16px;line-height:1.5;color:#222}
.notice{font-size:13px;color:#555;background:#f3f3f3;padding:6px 10px;border-radius:4px}
nav a{margin-right:10px;font-size:14px}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:4px 10px;text-align:left}
footer{margin-top:32px;font-size:13px;color:#555;border-top:1px solid #ddd;padding-top:8px}
"""


def render(title: str, body: str) -> str:
    nav = " ".join(f'<a href="{f}">{label}</a>' for f, label, _, _ in PAGES)
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title} | {SHOP_NAME}</title>
<link rel="stylesheet" href="style.css">
</head>
<body>
<p class="notice">{BANNER}</p>
<header><strong>{SHOP_NAME}</strong></header>
<nav>{nav}</nav>
<main>
<h1>{title}</h1>
{body.strip()}
</main>
<footer>{SHOP_NAME} · {ADDRESS} · {PHONE}</footer>
</body>
</html>
"""


def build(site_dir: Path = SITE_DIR) -> None:
    site_dir.mkdir(exist_ok=True)
    (site_dir / "orders").mkdir(exist_ok=True)
    for f, _, title, body in PAGES:
        (site_dir / f).write_text(render(title, body), encoding="utf-8")
    (site_dir / "style.css").write_text(CSS, encoding="utf-8")
    urls = "\n".join(
        f"  <url><loc>{SITE_BASE}{'' if f == 'index.html' else f}</loc></url>" for f, *_ in PAGES
    )
    (site_dir / "sitemap.xml").write_text(
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
        f"{urls}\n</urlset>\n",
        encoding="utf-8",
    )
    (site_dir / "robots.txt").write_text(
        f"User-agent: *\nAllow: /\nSitemap: {SITE_BASE}sitemap.xml\n", encoding="utf-8"
    )
    with (site_dir / "stock.csv").open("w", newline="", encoding="utf-8") as fh:
        w = csv.writer(fh)
        w.writerow(STOCK_COLUMNS)
        w.writerows(STOCK)
    (site_dir / "orders" / "1042.json").write_text(json.dumps(ORDER_1042, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    build()
    print(f"built {len(PAGES)} pages into {SITE_DIR}")
