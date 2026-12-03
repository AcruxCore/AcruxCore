"""Set up the trip-planner agent from the guide "Run an agent with a knowledge base".

Creates, all through the SDK:
  1. the knowledge base `Trip itineraries`, with the three files in ../data/itineraries
  2. the HTTP tool `get_trip_weather` (calls wttr.in, needs no key)
  3. the prompt `trip-planner`, with the weather tool connected
  4. the agent `Trip planner`: the prompt, a chat model and the knowledge base

Env: ACRUXCORE_API_KEY, ACRUXCORE_BASE_URL (optional, default https://api.acruxcore.com/api/v1),
and CHAT_MODEL and EMBED_MODEL: the names of a chat model and an embedding model in your gateway
(Gateway → Models). Defaults: gpt-4o-mini and text-embedding-3-small. Each model's Kind must match
its use: Chat for CHAT_MODEL, Embedding for EMBED_MODEL, or the API refuses it with MODEL_KIND_MISMATCH.
Run teardown_trip_agent.py first if you ran this before.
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

        # 1. Knowledge base. The description tells the model when to search it.
        kb = await hub.knowledge_bases.create(
            "Trip itineraries",
            embedding_model_id=embed_model,
            description="The agency's trip itineraries: destination, season, price and day-by-day plan.",
        )
        await hub.knowledge_bases.upload_files(kb.id, sorted((DATA / "itineraries").glob("*.md")))

        # Files are chunked and embedded in the background; wait until all are ready.
        while True:
            docs = await hub.knowledge_bases.list_documents(kb.id)
            if failed := [d for d in docs if d.status == "failed"]:
                raise SystemExit(f"{failed[0].filename} failed: {failed[0].error}")
            if all(d.status == "ready" for d in docs):
                break
            await asyncio.sleep(1)

        hits = await hub.knowledge_bases.search(kb.id, "a trip with snow", top_k=1)
        print(f"Search 'a trip with snow': {hits[0].filename} (score {hits[0].score:.2f})")

        # 2. Weather tool: AcruxCore calls wttr.in and trims the reply with the transform.
        tool = await hub.tools.create("get_trip_weather", description="Current weather and a 3-day forecast for one city.")
        await hub.tools.commit_version(
            tool.id,
            parameters_schema={
                "type": "object",
                "required": ["city"],
                "properties": {"city": {"type": "string", "description": "City name, e.g. 'Rovaniemi'."}},
                "additionalProperties": False,
            },
            executor={
                "type": "http",
                "method": "GET",
                "url": "https://wttr.in/{{arg.city}}",
                "query": [{"name": "format", "value": "j1"}],
                "responseTransform": (DATA / "weather_transform.js").read_text(),
            },
            description="Get the current weather and a three-day forecast for one city.",
        )

        # 3. Prompt, then connect the weather tool to it. The first version becomes `production`.
        prompt = await hub.prompts.create("trip-planner")
        await hub.prompts.commit_version(prompt.id, [{"role": "system", "content": (DATA / "system-prompt.txt").read_text()}])
        await hub.prompts.set_tool_binding(prompt.id, tool.id, tool_alias="production")

        # 4. Agent. Attaching the knowledge base is enough: no tool binding for it.
        agent = await hub.agents.create(
            "Trip planner",
            prompt_id=prompt.id,
            model_id=chat_model,
            knowledge_bases=[{"knowledge_base_id": kb.id, "top_k": 3}],
        )
        print(f"Agent {agent.name} ({agent.id})")
        print("Tools the model sees:", [k.tool_name for k in agent.knowledge_bases] + [t["name"] for t in agent.tools])


asyncio.run(main())
