#!/usr/bin/env bash
# Set up the help-desk agent from the tutorial "Build a help-desk agent from documents and a spreadsheet",
# with curl and jq only.
#
# Creates:
#   1. the prompt `help-desk`, with the system message in ../data/system-prompt.txt
#   2. the documents knowledge base `Help desk policies`
#   3. the tables knowledge base `Help desk orders`
#   4. the agent `Help desk`: the prompt, a chat model and both knowledge bases
#   5. the files: the four policies in ../data/policies and ../data/orders.csv
#
# Env: ACRUXCORE_API_KEY, ACRUXCORE_BASE_URL (optional, default https://api.acruxcore.com/api/v1),
# CHAT_MODEL and EMBED_MODEL (the names of a chat model and an embedding model in Gateway → Models;
# defaults gpt-4o-mini and text-embedding-3-small). Optional: RERANK_MODEL and DECISION_MODEL,
# the names of a rerank model and a decision model, to rerank and filter the policy search.
# Run teardown_help_desk.sh first if you ran this before.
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
RERANK_MODEL_ID=$(model_id "${RERANK_MODEL:-}")
DECISION_MODEL_ID=$(model_id "${DECISION_MODEL:-}")

# 1. Prompt. Its first version becomes `production`, which the agent follows.
PROMPT_ID=$(api -X POST "$BASE/prompts" -H 'Content-Type: application/json' \
  -d '{"name": "help-desk"}' | jq -r .id)
jq -n --rawfile system system-prompt.txt '{messages: [{role: "system", content: $system}]}' |
  api -X POST "$BASE/prompts/$PROMPT_ID/versions" -H 'Content-Type: application/json' -d @- >/dev/null

# 2. Documents base, split at Markdown headings: one chunk per policy section.
POLICIES_ID=$(jq -n --argjson model "$EMBED_MODEL_ID" '{
    name: "Help desk policies", embeddingModelId: $model, chunkStrategy: "markdown",
    description: "The shop'"'"'s policies: returns and refunds, shipping and delivery times, warranty, and product care."
  }' | api -X POST "$BASE/knowledge-bases" -H 'Content-Type: application/json' -d @- | jq -r .id)

# 3. Tables base: one table per CSV file or Excel sheet.
ORDERS_ID=$(jq -n '{
    kind: "tables", name: "Help desk orders",
    description: "Every web-shop order since October: order id, order date, country, product, category, quantity, total in EUR, status (processing, shipped, delivered or returned), ship date and delivery date."
  }' | api -X POST "$BASE/knowledge-bases" -H 'Content-Type: application/json' -d @- | jq -r .id)

# 4. Agent. Each attached base becomes a tool; the search settings apply to this agent only.
AGENT=$(jq -n --arg prompt "$PROMPT_ID" --argjson model "$CHAT_MODEL_ID" \
  --arg policies "$POLICIES_ID" --arg orders "$ORDERS_ID" \
  --argjson rerank "$RERANK_MODEL_ID" --argjson decision "$DECISION_MODEL_ID" '{
    name: "Help desk", promptId: $prompt, modelId: $model,
    knowledgeBases: [
      {knowledgeBaseId: $policies, topK: 4, rerankModelId: $rerank, deciderModelId: $decision},
      {knowledgeBaseId: $orders}
    ]
  }' | api -X POST "$BASE/agents" -H 'Content-Type: application/json' -d @-)

# 5. Files. The CSV is a table as soon as its upload returns; the policies are chunked and
#    embedded in the background, so wait until every file is ready.
api -X POST "$BASE/knowledge-bases/$ORDERS_ID/documents" -F files=@orders.csv >/dev/null
api -X POST "$BASE/knowledge-bases/$POLICIES_ID/documents" \
  -F files=@policies/product-care.md -F files=@policies/returns.md \
  -F files=@policies/shipping.md -F files=@policies/warranty.md >/dev/null
while :; do
  STATUSES=$(api "$BASE/knowledge-bases/$POLICIES_ID/documents" | jq -r '[.data[].status] | unique | join(",")')
  case "$STATUSES" in
    ready) break ;;
    *failed*) echo "a policy file failed to index" >&2; exit 1 ;;
  esac
  sleep 1
done

jq -r '"Agent \(.name) (\(.id))", (.knowledgeBases[] | "  \(.toolName)" +
    ([.rerankModel, .deciderModel] | map(select(.)) | if length > 0 then "  (search with \(join(", ")))" else "" end))' <<<"$AGENT"
