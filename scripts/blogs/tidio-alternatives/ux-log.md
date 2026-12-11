# Onboarding and setup log, per tool

What a first-time user sees, step by step, from a fresh account to the first answer. Times are
wall-clock in the owner's Chrome (Claude driving), 2026-12-11 onward. Account sign-up itself was
done by the owner and is not timed.

## tawk.to (AI Assist free tier) — 2026-12-11

Wall clock: first wizard screen to "Milo is ready" ≈ **7 min 50 s** (tawk.to's own counter for
the AI part: 5 min 49 s). Clicks/answers needed: 21.

| # | Screen | What it asked / did | Our input | Note |
|---|---|---|---|---|
| 1 | Wizard | Which product first: Live Chat, Ticketing, Knowledge Base, Pages | Live Chat | No AI option in the wizard |
| 2 | Wizard | Website address | test site URL | |
| 3 | Wizard | Organization name ("Property") | Fernhill Cycle Works | Pre-filled with the sign-up name |
| 4 | Wizard | Widget look: logo, colour, welcome message | defaults | |
| 5 | Wizard | Widget code + plugins (WordPress, Shopify, Joomla, Magento, …) | — | Not installed (we test in preview) |
| 6 | Wizard | Verify widget on site | Skip | |
| 7 | Wizard | Set up another product | Skip | |
| 8 | Wizard | Invite teammates | Skip | |
| 9 | Wizard | "All done!" + tour | Maybe next time | Dashboard checklist has 13 items; none is AI |
| 10 | Dashboard | AI is under Administration → Add-ons → AI Assist | — | Found by hovering icons; 3 screens from the dashboard |
| 11 | AI Assist | Start free → "Start Training AI Agents" | — | Free plan: 100 credits, "About 33 AI replies on Auto", expire 13 Jan 2027 |
| 12 | Automations | "Describe your AI agent" | the shared one-line description | Templates offered: E-commerce, Retail, Restaurant, Healthcare, Real Estate |
| 13 | Apollo setup | Website crawl | site URL pre-filled | 10-step guided setup panel on the right |
| 14 | Apollo setup | Industry | Retail (default) | |
| 15 | Apollo setup | Objectives | defaults: Answer questions + Capture leads ticked | "Order support: look up orders" offered |
| 16 | Apollo setup | Fine-tune: details to collect, fallback, "don't state as fact" | defaults (nothing ticked) | |
| 17 | Apollo setup | Business facts | unchanged | Crawl filled only name + website; address, phone, hours left empty though all are on the site |
| 18 | Apollo setup | FAQs | 15 generated, each with its source page | Good: answers cite the page |
| 19 | Apollo setup | Persona "Milo, Support Agent" + avatar | defaults | |
| 20 | Apollo setup | Business description, then generated instructions | defaults | **Generated instructions say "new and used bike sales"; the site says it does not sell second-hand bikes** |
| 21 | Apollo setup | Tools (0 connected), Channels (Live Chat + Ticketing on; Facebook, SMS, WhatsApp, Telegram, LINE, email offered) | defaults | Result: 15 pages trained, 15 FAQs, test chat panel ready |

## Tidio (Lyro) — 2026-12-11

Wall clock: first onboarding screen to the dashboard with Lyro active ≈ **2 min 30 s**, of
which most is a 9-question survey. Clicks/answers needed: 15. The account started a
**7-day full-featured trial automatically**, with no card, so Tidio is tested on the trial (Lyro
included), not on the bare free plan.

| # | Screen | What it asked / did | Our input | Note |
|---|---|---|---|---|
| 1 | Survey | Your name | Dana (the made-up owner) | |
| 2 | Survey | Main goal: human support / sales / leads / AI Agent | Automate support with AI Agent | |
| 3 | Survey | Channels: WhatsApp, Messenger, Email, Instagram, Website, Other | Website (via live chat) | |
| 4 | Survey | "Feed Lyro" — website URL | pre-filled from sign-up | |
| 5 | Survey | Business model: services / e-commerce / other | services | |
| 6 | Survey | Industry (dropdown) | Outdoor Recreation and Sporting | |
| 7 | Survey | Conversations a month | Up to 200 | |
| 8 | Survey | Department; where you heard of Tidio | business owner; Google | |
| 9 | Survey | Website visitors a month; platform (Shopify, WordPress, Wix-style builders, Lovable, v0, …); support agents | up to 1,000; Custom website; 2–5 | |
| 10 | Loading | "Reviewing your content", "Helping Lyro understand…" | — | ~20 s |
| 11 | Dialog | "Your 7-day full-featured trial starts now" (Lyro Actions, Handoff rules, …) | Let's go | |
| 12 | Getting started | 2 of 5 tasks done: knowledge added, Lyro activated | — | Banner: install the widget |
| 13 | Data sources | The website became **4 Q&A entries** (about the shop, contact details, products/services, hours + prices + booking) | — | Not one entry per page. Re-import offers "Scan priority pages" or "Scan single page"; no sitemap option |
| 14 | Playground | Test chat with suggested questions and "Reset test" | — | "Test questions do not count toward the Lyro's conversations limit" |

Lyro menu also shows: Products (Shopify catalog, Paid), Guidance, Handoff, Proactive roles,
Procedures, Actions & MCPs, Channels. Knowledge sources offered: Website URL, manual Q&A, CSV
(Q&A pairs), PDF, Zendesk articles, product sync.

## Crisp (Hugo) — 2026-12-11

Sign-up left the account with **no workspace**; the app opened on Settings. Creating one took
~35 s (name + domain). The domain field refuses a path: `acruxcore.github.io/bike-shop-test`
keeps the button disabled; `acruxcore.github.io` is accepted.

| # | Screen | What it asked / did | Our input | Note |
|---|---|---|---|---|
| 1 | Settings | Empty account, "Create a new workspace" link | — | No wizard |
| 2 | Create Workspace | Workspace name, website domain | Fernhill Cycle Works; acruxcore.github.io | Path rejected |
| 3 | Inbox | "Get Started" checklist (10 items, incl. "Setup Hugo AI Agent") | — | Free plan |
| 4 | AI Agent | "Meet Hugo", "Start free 14-day trial · No card required" | Upgrade and try for free | |
| 5 | Upgrade dialog | Feature → Plans → **Payment** (credit card or PayPal, address) | stopped | Due today $0.00, then $61.29 on 25/12/2026 for Essentials |

**Result: Crisp's AI agent cannot be tried without a payment method.** Free plan: "No AI
Credits included", AI Agent ✗. Mini $45, Essentials $95, Plus $295 /month. The "No card
required" line on the Hugo page and the card step in the trial flow contradict each other.
Crisp goes in the post as facts only (no hands-on scores), per the spec's free-test rule.

## AcruxCore — 2026-12-11

New free account on production, created fresh after PR #956 was live (the first account's run
was before that release, so its capture no longer showed the product as it is). Sign-up ends on
"Check your inbox"; after the email link, the account opens on Get started.
Wall clock: click on "Add an AI assistant to my website" to "Done: 15 pages ready" = **55 s**,
1 input (the home page address).

| # | Screen | What it asked / did | Our input | Note |
|---|---|---|---|---|
| 1 | Sign-up | "Check your inbox": verification link sent | (owner clicked the link) | |
| 2 | Get started | Free plan limits (100 answers a month, 200 website pages, 20 documents, 5 spreadsheets); "Add an AI assistant to my website" or "I'm a developer" | Add an AI assistant to my website | "It takes a few minutes and no API key" |
| 3 | Step 1 | Website address ("A sitemap address works too") | https://acruxcore.github.io/bike-shop-test/ | Found the sitemap by itself |
| 4 | Step 1 → 2 | "Your assistant is ready"; reading pages with a live count ("4 pages ready so far") | — | "Try your assistant on this page" offered while pages are still being read |
| 5 | Step 2 | **"Done: 15 pages ready."** | — | 15 / 15 |
| 6 | Step 3 | One-line `<script>` embed; allowed domains pre-set to acruxcore.github.io and www.; paste steps for WordPress, Shopify, Wix, Squarespace, Webflow | — | Link to the agent's Embed tab and the guide |
| 7 | Preview | Chat button bottom-right on the setup page; widget opens with the assistant's name | — | Same preview on the agent's Embed tab |

**Re-run on a third fresh account, after the 2026-12-11 release.** Get started → website assistant gave
15 / 15 pages again. The stored prompt is the current default, which speaks as the business. All 25
answers and the behaviour checks below come from this account.

**Spreadsheet (Tables) setup: 6 clicks or inputs, no code.**

| # | Screen | What it asked / did | Our input | Note |
|---|---|---|---|---|
| 1 | Knowledge → New knowledge base | Documents ("searched by meaning") or **Tables** ("Query CSV or Excel files with SQL") | Tables | |
| 2 | (same dialog) | Name; Description, "Shown to the model, so say what is inside" | Bike stock; one line listing the columns | Only two fields for a Tables base |
| 3 | Base page | "Drop .csv or .xlsx files here (up to 10 MB each). Each Excel sheet becomes its own table." | stock.csv | **1 table · stock · 40 rows · 6 columns** in about 2 s; "Try a query" box runs one SELECT |
| 4 | Agent → Settings → Attach knowledge base | Lists both bases, labelled Documents and Tables | Bike stock | The card says "The model calls it as query_bike_stock" |
| 5 | (same page) | Save | — | The Tools list at the bottom now shows `query_bike_stock · SQL` |

**Order lookup (HTTP tool) setup: 3 screens.**

| # | Screen | What it asked / did | Our input | Note |
|---|---|---|---|---|
| 1 | Tools → New tool | Name, Description ("What the model reads"), Changelog, Parameters (rows or "Edit as JSON"), Executor | get_repair_order_status; "Looks up a repair order's status by its order number."; one required string parameter `order` | Executor defaults to **Client — your own code runs it**; we switched it to **HTTP — AcruxCore calls a URL for you** |
| 2 | (same dialog, HTTP) | Method, URL, Headers, Query params (values may use `{{secret.NAME}}`), optional request and response transforms (JavaScript), failure checks | GET `https://acruxcore.github.io/bike-shop-test/orders/{{arg.order}}.json` | The hint under URL shows `{{arg.NAME}}` with the parameter's own name: `{{arg.order}}` |
| 3 | Tool page | v1, with production and staging aliases; a **Test request** box with one field per parameter | order = 1042, Send test request | `200` and the order's JSON. Tidio tests in the form before you save; here the tool exists first |
| 4 | Prompts → (the assistant's prompt) → Tools tab → "+ Connect a tool from the catalog" | Pick a tool | get_repair_order_status | "Changes save straight away — no commit." The tool is bound to the prompt, not the agent, so it's set up on a different page from the knowledge bases |

Lead capture and live chat: Agent → Settings → **Collect leads** (Contact: **Email or phone**) and
**Live chat with your team** switched on, one Save.

**Hiccup while testing: the widget's per-visitor limit.** After 20 questions in a few minutes from
one visitor, the widget answered "Too many messages. Please wait a while and try again." for q21–q25.
The default is **20 messages per visitor per hour** (Embed tab → "Messages per visitor per hour").
It protects the free allowance, but a site owner testing their own widget will hit it.

## Chatling (AI Agent) — 2026-12-11

Free plan (owner signed in again). Wall clock: first survey screen to the dashboard ≈ **3 min**,
then ≈ 1 min more to add the site from the Knowledge Base. 8 inputs, counting the retries.

| # | Screen | What it asked / did | Our input | Note |
|---|---|---|---|---|
| 1 | Welcome to Chatling | Work type, role, how you found us (+ "what did you search?" when Search Engine is picked, optional) | Customer Service · Founder · Search Engine | 3 dropdowns |
| 2 | What do you want to build? | AI Agent/Chatbot (Recommended; web, WhatsApp, Instagram, Messenger, Telegram) or Flow-based Chatbot (web, WhatsApp) | AI Agent/Chatbot | |
| 3 | Set up your AI agent (1/6) | Use case (default Customer Support) + website, or "I don't have a website" | acruxcore.github.io/bike-shop-test/ | |
| 4 | Building your agent (2/6) | Reading website → brand → summary → agent → instructions → greetings | — | ≈ 10 s |
| 5 | Does this look right? (3/6) | Business name + one-paragraph summary, both correct | kept | It read the home page correctly |
| 6 | Train your Agent on your content (4/6) | Website address pre-filled; Options: same domain only (off), exclude paths, exclude domains | Next | **"Website not loaded, please re-check the URL and try again. (CODE: 1017)"**, twice |
| 7 | (same) | Retried without the trailing slash | acruxcore.github.io/bike-shop-test | Listed **10 pages from other people's github.io sites** (britishmachinevisionassociation, mapbox, msys2, …), none from the shop. Not submitted |
| 8 | (same) | Retried with the sitemap address | …/bike-shop-test/sitemap.xml | Same CODE 1017 |
| 9 | (same) | "Skip for now — I'll add sources later" | skip | |
| 10 | Fine-tune your Agent (5/6) | AI model (default GPT-6.1 Sol, 5 credits a message); "Limit answers to knowledge base" on; generated instructions (business context, role, rules, tone) | kept defaults | |
| 11 | Design your chat widget (6/6) | Colours, header title, agent name, avatar, greeting messages; live preview | Finish | |
| 12 | Dashboard | "Getting Started 0/5"; "Knowledge base health: add data sources" | Add Data | |
| 13 | Knowledge Base → New Data Source | Website, Sitemap, URL list, Document, Text, FAQ, Zoho, Zendesk, Notion, SharePoint | Sitemap: …/bike-shop-test/sitemap.xml | Listed all 15 pages, auto sync "Never" per page; options: dynamic website, remove page clutter (on), exclude HTML elements |
| 14 | Sources | Submit → **15 sources, 15 processed, 0 errors** | — | ≈ 10 s |

Actions (free plan, no Upgrade badge): Lead Form, Custom Form, Buttons, **HTTP Request**, Send Email,
Run workflow, Cal.com, Calendly, Google Calendar, **Google Sheets: Find Rows / Append Row / Update
Row**. HubSpot and Zendesk actions carry an Upgrade badge. Human Handoff exists but is off by default.

**Free plan caps actions at 2 per agent (seen 2026-12-11).** With get_repair_order_status (HTTP
Request) and Human Handoff (off, but it still counts) in place, **+ New** is greyed out with the tooltip
"You've reached the maximum number of actions allowed for your plan." A free agent can't hold
the order lookup, the Google Sheets lookup, a Lead Form and Human Handoff together. To test each
one, we had to remove another first.

Free plan limits (Usage page): 200 AI credits a month, 25 email credits, 500,000 knowledge-base
characters, 1 chatbot, 1 seat, no custom domain. At 5 credits a message the default model gives about
40 answers a month.

The question runs use the 15 pages added through the Sitemap source.

**Stock sheet through Google Sheets (2026-12-12).** The owner deleted the HTTP Request action to free
a slot, connected a Google account (OAuth, then a second Google sign-in inside the spreadsheet
picker) and created **Google Sheets: Find Rows** on the stock sheet: all 6 columns searchable and
returned, Dynamic search, Match all filters, text matching "Contains", not case-sensitive, Maximum
results 10. It was saved switched off; we switched it on and asked q21–q24 in one Playground chat.
The conversation log shows each call: q21 8 rows found; q22 0 rows; q23 0 rows, then 6 rows; q24
10 rows (the set maximum, while the sheet has 11 large-frame rows). The log does not show the
search values. Chatling signed us out twice during the run.

**Leads and handover (2026-12-12).** Deleted Find Rows (no confirm step) and added a **Lead Form**:
it starts with no fields, so we added First name and Phone number (both required by default) and
kept the default "When to Use" (show the form right after the visitor's first message). The first
**Create action** click returned "Error creating action, please try again."; the second worked.
Switched on Lead Form and **Human Handoff** (default: hand over when the visitor asks for a person;
always gathers `contact_email`). There is no online/away switch: availability is **Settings → Live
chat → Office hours**. Widget script pasted on a local test page. Both runs, word for word, are in
`behaviour.csv`. Online (no office hours): the form showed, the bot also asked for an email, handed
over after it got one; the inbox reply reached the open widget only after a page reload. Offline
(office hours 09:00–17:00, chat at ~20:30, new visitor): same form and email request, then "Our
team is available tomorrow after 9 AM." Contacts list kept name, phone and email. New-contact email
alerts are paid-only; the personal alert for chats waiting for a person was unticked. The widget
sometimes did not render after a reload (embed.js request left pending) and on `localhost` never
rendered in three tries.

## Pages each tool read from the 15-page site

| Tool | What it stored | Pages covered |
|---|---|---|
| tawk.to | 15 pages trained + 15 generated FAQs | 15 / 15 |
| Tidio | 4 summary Q&A entries for the whole site | not shown per page |
| AcruxCore | 15 pages, from the home page address alone (fresh account, 55 s) | 15 / 15 |
| Crisp | — (no AI without payment) | — |
| Chatling | 15 pages, through the Sitemap source (the setup wizard could not load the site) | 15 / 15 |
