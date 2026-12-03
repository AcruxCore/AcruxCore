#!/usr/bin/env bash
# Set up the chatbot from the tutorial "Build a chatbot for your website", with curl and jq only.
#
# Creates:
#   1. the prompt `website-chatbot`, with the system message in ../data/system-prompt.txt
#   2. the documents knowledge base `Website chatbot pages`
#   3. the sitemap of that base, which starts a crawl, and waits until every page is indexed
#   4. the agent `Website chatbot`: the prompt, a chat model and the base
#   5. the agent's website widget, turned on for the domains in SITE_DOMAINS
#
# Env: ACRUXCORE_API_KEY, ACRUXCORE_BASE_URL (optional, default https://api.acruxcore.com/api/v1),
# CHAT_MODEL and EMBED_MODEL (the names of a chat model and an embedding model in Gateway → Models;
# defaults gpt-4o-mini and text-embedding-3-small), SITEMAP_URL (default https://acruxcore.com/sitemap.xml), SITE_DOMAINS
# (space-separated domains the widget may run on; default localhost) and WIDGET_SRC (the widget
# script; default https://acruxcore.com/widget.js, your own host when you self-host).
# Run teardown_website_chatbot.sh first if you ran this before.
set -euo pipefail
cd "$(dirname "$0")/../data"
BASE="${ACRUXCORE_BASE_URL:-https://api.acruxcore.com/api/v1}"
AUTH="Authorization: Bearer $ACRUXCORE_API_KEY"
# Calls the API. On an error status it prints the response body, with the API's error code and
# message, to stderr and fails, instead of leaving only curl's "returned error: 409".
api() {
  local body
  if ! body=$(curl -sS --fail-with-body -H "$AUTH" "$@"); then echo "$body" >&2; return 1; fi
  printf '%s\n' "$body"
}
SITEMAP_URL="${SITEMAP_URL:-https://acruxcore.com/sitemap.xml}"

# Agents and knowledge bases take a model id; look it up by the name the dashboard shows.
MODELS=$(api "$BASE/gateway/models")
# Prints the model's id as a JSON string, or null for an empty name (an optional model left out).
# A name that is not registered stops the script, so a typo cannot leave a stage silently off.
model_id() {
  [ -n "$1" ] || { echo null; return; }
  local id
  id=$(jq -c --arg n "$1" '[.[] | select(.publicName == $n) | .id][0]' <<<"$MODELS")
  [ "$id" != null ] || { echo "No gateway model named '$1'. Check the name under Gateway → Models." >&2; return 1; }
  echo "$id"
}
CHAT_MODEL_ID=$(model_id "${CHAT_MODEL:-gpt-4o-mini}")
EMBED_MODEL_ID=$(model_id "${EMBED_MODEL:-text-embedding-3-small}")

# 1. Prompt. Its first version becomes `production`, which the agent follows.
PROMPT_ID=$(api -X POST "$BASE/prompts" -H 'Content-Type: application/json' \
  -d '{"name": "website-chatbot"}' | jq -r .id)
jq -n --rawfile system system-prompt.txt '{messages: [{role: "system", content: $system}]}' |
  api -X POST "$BASE/prompts/$PROMPT_ID/versions" -H 'Content-Type: application/json' -d @- >/dev/null

# 2. Documents base. The description tells the model what the search tool covers.
KB_ID=$(jq -n --argjson model "$EMBED_MODEL_ID" '{
    name: "Website chatbot pages", embeddingModelId: $model,
    description: "The pages of acruxcore.com: what AcruxCore does, its features, pricing, security, self-hosting and how to contact the team."
  }' | api -X POST "$BASE/knowledge-bases" -H 'Content-Type: application/json' -d @- | jq -r .id)

# 3. Sitemap. Saving a new sitemap queues a crawl of every listed page; a weekly refresh then
#    re-reads only the pages whose <lastmod> changed.
jq -n --arg url "$SITEMAP_URL" '{url: $url, maxPages: 50, refreshHours: 168}' |
  api -X PUT "$BASE/knowledge-bases/$KB_ID/sitemap" -H 'Content-Type: application/json' -d @- >/dev/null
while :; do
  SITEMAP=$(api "$BASE/knowledge-bases/$KB_ID/sitemap")
  case "$(jq -r .status <<<"$SITEMAP")" in queued|running) sleep 2 ;; *) break ;; esac
done
if [ "$(jq -r .lastError <<<"$SITEMAP")" != null ]; then jq -r '"The crawl stopped: \(.lastError)"' <<<"$SITEMAP" >&2; exit 1; fi
# The crawl has read the pages; each one is chunked and embedded in the background.
while api "$BASE/knowledge-bases/$KB_ID/documents?limit=100" |
  jq -e '[.data[].status] | any(. == "pending" or . == "processing")' >/dev/null; do sleep 2; done
jq -r '.lastSummary | "Crawled \(.listed) pages: \(.added) added, \(.needsContent) need their text, \(.failed) failed"' <<<"$SITEMAP"

# 4. Agent. The base becomes the model's search tool.
AGENT_ID=$(jq -n --arg prompt "$PROMPT_ID" --argjson model "$CHAT_MODEL_ID" --arg kb "$KB_ID" '{
    name: "Website chatbot", promptId: $prompt, modelId: $model,
    knowledgeBases: [{knowledgeBaseId: $kb, topK: 5}]
  }' | api -X POST "$BASE/agents" -H 'Content-Type: application/json' -d @- | jq -r .id)

# 5. Widget. Allowed domains decide where it runs; the hourly limit and the daily cap bound its cost.
read -r -a DOMAINS <<<"${SITE_DOMAINS:-localhost}"
EMBED=$(jq -n '$ARGS.positional as $d | {
    enabled: true, allowedDomains: $d, title: "Ask AcruxCore",
    greeting: "Hi! Ask me anything about AcruxCore.", messagesPerHour: 20, dailyBudgetUsd: 2
  }' --args "${DOMAINS[@]}" |
  api -X PUT "$BASE/agents/$AGENT_ID/embed" -H 'Content-Type: application/json' -d @-)

echo "Agent Website chatbot ($AGENT_ID)"
jq -r --arg src "${WIDGET_SRC:-https://acruxcore.com/widget.js}" \
  '"Paste before </body>:\n<script src=\"\($src)\" data-agent=\"\(.publicId)\" async></script>"' <<<"$EMBED"
