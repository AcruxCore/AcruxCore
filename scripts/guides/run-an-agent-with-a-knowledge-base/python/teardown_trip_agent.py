"""Delete everything setup_trip_agent.py (or the dashboard steps) created, so you can start again.

Env: ACRUXCORE_API_KEY, ACRUXCORE_BASE_URL (optional, default https://api.acruxcore.com/api/v1).
"""
import asyncio
import os

from acruxcore import AcruxCore

# AcruxCore's hosted API, unless ACRUXCORE_BASE_URL names your own host.
BASE_URL = os.environ.get("ACRUXCORE_BASE_URL") or "https://api.acruxcore.com/api/v1"


async def main() -> None:
    async with AcruxCore(base_url=BASE_URL) as hub:
        for agent in await hub.agents.list():
            if agent.name == "Trip planner":
                await hub.agents.delete(agent.id)
        for kb in await hub.knowledge_bases.list():
            if kb.name == "Trip itineraries":
                await hub.knowledge_bases.delete(kb.id)
        for tool in (await hub.tools.list(search="get_trip_weather")).data:
            if tool.name == "get_trip_weather":
                await hub.tools.delete(tool.id)
        for prompt in (await hub.prompts.list(search="trip-planner")).data:
            if prompt.name == "trip-planner":
                await hub.prompts.delete(prompt.id)
        print("Removed the trip-planner agent, prompt, tool and knowledge base.")


asyncio.run(main())
