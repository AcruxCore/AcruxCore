#!/usr/bin/env bash
# Ask the website chatbot questions in one conversation, with curl and jq only.
#
# The first question starts a conversation; the next ones continue it with the conversationId the
# first run returns, so the agent reads the earlier turns. For each run the script prints the
# searches the model made, the answer and its trace id.
#
# Env: ACRUXCORE_API_KEY, ACRUXCORE_BASE_URL (optional, default https://api.acruxcore.com/api/v1).
# Usage: ./ask_website_chatbot.sh ["your question" ...]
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
  set -- "Can I run AcruxCore on my own servers?" \
         "Do I pay a markup on model tokens?" \
         "How do I report a security problem?"
fi

# The run URL takes the agent's name (percent-encoded) or its id.
CONVERSATION_ID=""
for QUESTION in "$@"; do
  echo "Q: $QUESTION"
  if [ -z "$CONVERSATION_ID" ]; then TURN='{newConversation: true}'; else TURN='{conversationId: $c}'; fi
  RUN=$(jq -n --arg m "$QUESTION" --arg c "$CONVERSATION_ID" "{message: \$m} + $TURN" |
    api -X POST "$BASE/agents/Website%20chatbot/runs" -H 'Content-Type: application/json' -d @-)
  CONVERSATION_ID=$(jq -r .conversationId <<<"$RUN")
  jq -r '(.steps[] | select(.kind == "llm") | .toolCalls[]? | "  model calls \(.name)(\(.arguments))"),
    "A: \(.output)",
    "   status=\(.status)  cost=$\(.costUsd // 0)  trace=\(.traceId)\n"' <<<"$RUN"
done
