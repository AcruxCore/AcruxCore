"""Delete everything setup_help_desk.py (or the dashboard steps) created, so you can start again.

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
            if agent.name == "Help desk":
                await hub.agents.delete(agent.id)
        for kb in await hub.knowledge_bases.list():
            if kb.name in ("Help desk policies", "Help desk orders"):
                await hub.knowledge_bases.delete(kb.id)
        for prompt in (await hub.prompts.list(search="help-desk")).data:
            if prompt.name == "help-desk":
                await hub.prompts.delete(prompt.id)
        print("Removed the help-desk agent, prompt and both knowledge bases.")


asyncio.run(main())
