#!/usr/bin/env bash
# Delete everything setup_website_chatbot.sh (or the dashboard steps) created, so you can start again.
# Deleting the knowledge base also deletes its sitemap and every page the crawler read.
#
# Env: ACRUXCORE_API_KEY, ACRUXCORE_BASE_URL (optional, default https://api.acruxcore.com/api/v1).
set -euo pipefail
BASE="${ACRUXCORE_BASE_URL:-https://api.acruxcore.com/api/v1}"
AUTH="Authorization: Bearer $ACRUXCORE_API_KEY"
# Calls the API. On an error status it prints the response body, with the API's error code and
# message, to stderr and fails, instead of leaving only curl's "returned error: 409".
api() {
  local body
  if ! body=$(curl -sS --fail-with-body -H "$AUTH" "$@"); then echo "$body" >&2; return 1; fi
  printf '%s\n' "$body"
}
del() { api -X DELETE "$BASE/$1" >/dev/null; }

for id in $(api "$BASE/agents" | jq -r '(.data // .)[] | select(.name == "Website chatbot") | .id'); do
  del "agents/$id"
done
for id in $(api "$BASE/knowledge-bases" | jq -r '.data[] | select(.name == "Website chatbot pages") | .id'); do
  del "knowledge-bases/$id"
done
for id in $(api "$BASE/prompts?search=website-chatbot" | jq -r '.data[] | select(.name == "website-chatbot") | .id'); do
  del "prompts/$id"
done
echo "Removed the website chatbot agent, its prompt and its knowledge base."
