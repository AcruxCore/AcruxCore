#!/usr/bin/env bash
# Delete everything setup_help_desk.sh (or the dashboard steps) created, so you can start again.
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

for id in $(api "$BASE/agents" | jq -r '(.data // .)[] | select(.name == "Help desk") | .id'); do
  del "agents/$id"
done
for id in $(api "$BASE/knowledge-bases" | jq -r '.data[] | select(.name == "Help desk policies" or .name == "Help desk orders") | .id'); do
  del "knowledge-bases/$id"
done
for id in $(api "$BASE/prompts?search=help-desk" | jq -r '.data[] | select(.name == "help-desk") | .id'); do
  del "prompts/$id"
done
echo "Removed the help-desk agent, prompt and both knowledge bases."
