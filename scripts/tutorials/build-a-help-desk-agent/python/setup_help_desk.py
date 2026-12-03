"""Set up the help-desk agent from the tutorial "Build a help-desk agent from documents and a spreadsheet".

Creates, all through the SDK:
  1. the prompt `help-desk`, with the system message in ../data/system-prompt.txt
  2. the documents knowledge base `Help desk policies`
  3. the tables knowledge base `Help desk orders`
  4. the agent `Help desk`: the prompt, a chat model and both knowledge bases
  5. the files: the four policies in ../data/policies and ../data/orders.csv

Env: ACRUXCORE_API_KEY, ACRUXCORE_BASE_URL (optional, default https://api.acruxcore.com/api/v1),
CHAT_MODEL and EMBED_MODEL (the names of a chat model and an embedding model in Gateway → Models;
defaults gpt-4o-mini and text-embedding-3-small). Optional: RERANK_MODEL and DECISION_MODEL,
the names of a rerank model and a decision model, to rerank and filter the policy search.
Run teardown_help_desk.py first if you ran this before.
"""
import asyncio
import os
from pathlib import Path

from acruxcore import AcruxCore

# AcruxCore's hosted API, unless ACRUXCORE_BASE_URL names your own host.
BASE_URL = os.environ.get("ACRUXCORE_BASE_URL") or "https://api.acruxcore.com/api/v1"

DATA = Path(__file__).resolve().parent.parent / "data"


async def main() -> None:
    async with AcruxCore(base_url=BASE_URL) as hub:
        # Agents and knowledge bases take a model id; look it up by the name the dashboard shows.
        model_ids = {m.public_name: m.id for m in await hub.models.list()}
        chat_model = model_ids[os.environ.get("CHAT_MODEL", "gpt-4o-mini")]
        embed_model = model_ids[os.environ.get("EMBED_MODEL", "text-embedding-3-small")]
        rerank_model = model_ids[os.environ["RERANK_MODEL"]] if os.environ.get("RERANK_MODEL") else None
        decision_model = model_ids[os.environ["DECISION_MODEL"]] if os.environ.get("DECISION_MODEL") else None

        # 1. Prompt. Its first version becomes `production`, which the agent follows.
        prompt = await hub.prompts.create("help-desk")
        await hub.prompts.commit_version(prompt.id, [{"role": "system", "content": (DATA / "system-prompt.txt").read_text()}])

        # 2. Documents base, split at Markdown headings: one chunk per policy section.
        policies = await hub.knowledge_bases.create(
            "Help desk policies",
            embedding_model_id=embed_model,
            chunk_strategy="markdown",
            description="The shop's policies: returns and refunds, shipping and delivery times, warranty, and product care.",
        )

        # 3. Tables base: one table per CSV file or Excel sheet.
        orders = await hub.knowledge_bases.create(
            "Help desk orders",
            kind="tables",
            description="Every web-shop order since October: order id, order date, country, product, category, "
            "quantity, total in EUR, status (processing, shipped, delivered or returned), ship date and delivery date.",
        )

        # 4. Agent. Each attached base becomes a tool; the search settings apply to this agent only.
        agent = await hub.agents.create(
            "Help desk",
            prompt_id=prompt.id,
            model_id=chat_model,
            knowledge_bases=[
                {
                    "knowledge_base_id": policies.id,
                    "top_k": 4,
                    "rerank_model_id": rerank_model,
                    "decider_model_id": decision_model,
                },
                {"knowledge_base_id": orders.id},
            ],
        )
        # 5. Files. The CSV is a table as soon as its upload returns; the policies are chunked and
        #    embedded in the background, so wait until every file is ready.
        await hub.knowledge_bases.upload_files(orders.id, [DATA / "orders.csv"])
        await hub.knowledge_bases.upload_files(policies.id, sorted((DATA / "policies").glob("*.md")))
        while True:
            docs = await hub.knowledge_bases.list_documents(policies.id)
            if failed := [d for d in docs if d.status == "failed"]:
                raise SystemExit(f"{failed[0].filename} failed: {failed[0].error}")
            if all(d.status == "ready" for d in docs):
                break
            await asyncio.sleep(1)

        print(f"Agent {agent.name} ({agent.id})")
        for k in agent.knowledge_bases:
            extras = [x for x in (k.rerank_model, k.decider_model) if x]
            print(f"  {k.tool_name}" + (f"  (search with {', '.join(extras)})" if extras else ""))


asyncio.run(main())
