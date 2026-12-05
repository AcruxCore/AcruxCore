"""Move get_order_status from a client tool to an HTTP tool, then ask the agent.

Commits a new version of the same tool with an HTTP executor that calls your order
endpoint, points `production` at it, and runs the "Order help" agent once to show the
agent can call the tool.

Before you run it, create a secret named ORDER_API_TOKEN (Gateway -> Secrets) holding the
token your endpoint expects. Only an owner or admin can commit a version that uses it.

Env: ACRUXCORE_API_KEY, ORDER_API_URL (your endpoint's public base URL, for example
     https://orders.example.com), ACRUXCORE_BASE_URL (optional, default
     https://api.acruxcore.com/api/v1).
Usage: python move_tool_to_http.py
"""
import asyncio
import os

from acruxcore import AcruxCore

# AcruxCore's hosted API, unless ACRUXCORE_BASE_URL names your own host.
BASE_URL = os.environ.get("ACRUXCORE_BASE_URL") or "https://api.acruxcore.com/api/v1"
ORDER_API_URL = os.environ["ORDER_API_URL"].rstrip("/")
TOOL = "get_order_status"
AGENT = "Order help"


async def main() -> None:
    async with AcruxCore(base_url=BASE_URL) as hub:
        found = await hub.tools.list(search=TOOL)
        tool = next(t for t in found.data if t.name == TOOL)

        # Copy the description and parameters from the version production serves now,
        # so the model reads the same tool as before. Only the executor changes.
        production = next(a for a in tool.aliases if a.alias == "production")
        current = await hub.tools.get_version(tool.id, production.version_number)
        version = await hub.tools.commit_version(
            tool.id,
            parameters_schema=current.parameters_schema,
            description=current.description,
            changelog="Runs on our order API instead of in the app, so agents can call it.",
            executor={
                "type": "http",
                "method": "GET",
                "url": ORDER_API_URL + "/orders/{{arg.order_id}}",
                "headers": [{"name": "Authorization", "value": "Bearer {{secret.ORDER_API_TOKEN}}"}],
                "query": [],
            },
        )
        await hub.tools.promote_alias(tool.id, "production", version.version_number)
        print(f"{TOOL}: v{version.version_number} is now production and runs over HTTP")

        run = await hub.agents.run(AGENT, message="Where is my order TG-1042?", new_conversation=True)
        print(f"\nQ: Where is my order TG-1042?\nA: {run.output}")


asyncio.run(main())
