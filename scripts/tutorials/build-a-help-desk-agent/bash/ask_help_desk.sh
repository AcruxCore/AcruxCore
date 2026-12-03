#!/usr/bin/env bash
# Ask the help-desk agent three questions in one conversation, with curl and jq only.
#
# The agent runs on AcruxCore: it searches the policies, queries the orders table and loops until
# it has an answer. The first question starts a conversation; the second and third continue it with
# the conversationId the first run returns, so the agent reads the earlier turns.
#
# Env: ACRUXCORE_API_KEY, ACRUXCORE_BASE_URL (optional, default https://api.acruxcore.com/api/v1).
# Usage: ./ask_help_desk.sh ["your question" ...]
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
if [ $# -eq 0 ]; then
  set -- "I bought a Trail 2 tent three weeks ago and used it once. Can I still return it, and how much do I get back?" \
         "Where is my order 20401?" \
         "Which product category was returned most often, and how many orders are still waiting to ship?"
fi

# The run URL takes the agent's name (percent-encoded) or its id.
CONVERSATION_ID=""
for QUESTION in "$@"; do
  echo "Q: $QUESTION"
  # Without newConversation the run keeps no history and its conversationId is null.
  if [ -z "$CONVERSATION_ID" ]; then TURN='{newConversation: true}'; else TURN='{conversationId: $c}'; fi
  RUN=$(jq -n --arg m "$QUESTION" --arg c "$CONVERSATION_ID" "{message: \$m} + $TURN" |
    api -X POST "$BASE/agents/Help%20desk/runs" -H 'Content-Type: application/json' -d @-)
  CONVERSATION_ID=$(jq -r .conversationId <<<"$RUN")
  jq -r '(.steps[] | select(.kind == "llm") | .toolCalls[]? | "  model calls \(.name)(\(.arguments))"),
    "A: \(.output)",
    "   status=\(.status)  cost=$\(.costUsd // 0)  trace=\(.traceId)\n"' <<<"$RUN"
done
