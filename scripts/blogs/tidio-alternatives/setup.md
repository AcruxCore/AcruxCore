# How each chatbot was set up for the test

Test site: https://acruxcore.github.io/bike-shop-test/ (sitemap: `sitemap.xml`).
Spreadsheet: `site/stock.csv`. Order endpoint: `https://acruxcore.github.io/bike-shop-test/orders/{order}.json`.

## Rules every tool follows

1. **Answer settings stay at the defaults** for the 24 questions and the API check: default model,
   default tone, no custom instructions. If setup asks for a business name, it gets
   "Fernhill Cycle Works" and nothing more.
2. **The site is added by sitemap**, or by the home page URL where a tool has no sitemap option.
   The number of pages the tool reports as read is recorded below.
3. **The spreadsheet goes in through the tool's own documented spreadsheet path.** If that path
   only takes Q&A pairs or lists of links, the 4 spreadsheet questions are recorded `not_asked`
   with the reason.
4. **The API check uses the tool's AI-triggered API feature** with one sentence as its
   description: "Looks up a repair order's status by its order number." One input, `order`. A
   scripted flow block or an outbound webhook does not count.
5. **Lead capture and handover are switched on only after the 25 questions**, with the minimum
   the vendor's guide says to turn on, and nothing else changes.
6. **Handover check:** run twice, once with Claude marked online in the tool's inbox in the
   owner's Chrome, once with nobody online.

## Per tool

| Tool | Plan used | Site | Spreadsheet path | API check | Lead capture | Handover |
|---|---|---|---|---|---|---|
| Tidio (Lyro) | Free; 7-day no-card trial if Free cannot read a site | Lyro knowledge → website URL | Lyro CSV import takes 2-column Q&A only → `not_asked` ([guide](https://help.tidio.com/hc/en-us/articles/14543666652316)) | Lyro Action, GET ([guide](https://help.tidio.com/hc/en-us/articles/20344365583132-Lyro-Actions)); Free allows 1 Action | Pre-chat survey asking for email | Lyro hands to a person during online hours |
| Chatling | Free | Knowledge base → website, sitemap | Google Sheets "Find Rows" action on a sheet the owner shares ([guide](https://docs.chatling.ai/ai-agent/actions/google-sheets)); CSV files are not accepted | HTTP Request action ([guide](https://docs.chatling.ai/ai-agent/actions/http-request)) | Lead Form action ([guide](https://docs.chatling.ai/ai-agent/actions/lead-form.md)) | Live chat, on every plan |
| tawk.to (AI Assist) | Free tier (100 credits) | AI Assist data sources → website (100 pages on Free) | Tables, CSV import ([guide](https://help.tawk.to/article/adding-tables-to-ai-assist%E2%80%99s-data-sources)); whether Free allows it is not stated | Custom API integration is Growth and up → `not_asked` ([guide](https://help.tawk.to/article/how-to-set-up-a-custom-api-integration-with-apollo-ai)) | Pre-chat form | Free live chat |
| Crisp (Hugo) | 14-day trial | Hugo → train on website | Train → Files, CSV mapped to title + text ([guide](https://help.crisp.chat/en/article/how-to-train-hugo-ai-agent-on-your-data-ijkdrl/)) | MCP servers only, no plain HTTP action → recorded as such, `not_asked` | Contact form | Hugo escalates to the inbox |
| Botsonic | 7-day trial | Website or sitemap URL | Spreadsheet upload is a list of links ([guide](https://docs.botsonic.com/docs/bulk-upload-links-with-spreadsheets)) → `not_asked` | Custom API action inside an AI Workflow ([guide](https://docs.botsonic.com/docs/how-to-create-actions)) | Lead capture form | Enterprise or a Zendesk add-on only → recorded as "No on this plan" |
| AcruxCore | Free | Get started → website assistant → home page URL ([guide](https://docs.acruxcore.com/docs/guides/add-an-ai-assistant-to-your-website)) | Tables knowledge base, CSV upload ([guide](https://docs.acruxcore.com/docs/guides/let-an-agent-query-a-spreadsheet)) | HTTP tool, GET, attached to the agent ([guide](https://docs.acruxcore.com/docs/guides/let-an-agent-call-your-own-backend)) | Settings → **Collect leads**, contact **Email or phone** ([guide](https://docs.acruxcore.com/docs/guides/collect-leads-from-your-website-agent)) | Settings → **Live chat with your team**, then **Available** ([guide](https://docs.acruxcore.com/docs/guides/chat-live-with-website-visitors)) |

Exact control names on the vendor side are confirmed in each dashboard during the run and
written into the run log below; nothing beyond this table is switched on.

## Run log

Filled in during the run: account start date, trial end, pages read, the exact switches turned
on, the number of setup steps to the first answer, and anything that went wrong.

| Tool | Account created | Trial ends | Pages read (of 15) | Setup notes |
|---|---|---|---|---|
| Tidio | | | | |
| Chatling | | | | |
| tawk.to | | | | |
| Crisp | | | | |
| Botsonic | | | | |
| AcruxCore | | | | |
