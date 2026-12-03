"""Ask the trip-planner agent a question and print each step as it happens.

The agent runs on AcruxCore: it searches the knowledge base, calls the weather tool and
loops until it has an answer. This script sends the message and reads the steps.

Env: ACRUXCORE_API_KEY, ACRUXCORE_BASE_URL (optional, default https://api.acruxcore.com/api/v1).
Usage: python ask_trip_agent.py ["your question"]
"""
import asyncio
import os
import sys

from acruxcore import AcruxCore

# AcruxCore's hosted API, unless ACRUXCORE_BASE_URL names your own host.
BASE_URL = os.environ.get("ACRUXCORE_BASE_URL") or "https://api.acruxcore.com/api/v1"

QUESTION = sys.argv[1] if len(sys.argv) > 1 else (
    "I'd like a winter trip with snow. Which one do you have, what does it cost, "
    "and what is the weather like there right now?"
)


async def main() -> None:
    async with AcruxCore(base_url=BASE_URL) as hub:
        print(f"Q: {QUESTION}\n")
        async for event in hub.agents.stream("Trip planner", message=QUESTION):
            if event.type == "step.llm":
                for call in event.data.get("toolCalls") or []:
                    print(f"  step {event.data['step']}: model calls {call['name']}({call.get('arguments')})")
            elif event.type == "step.tool":
                print(f"  step {event.data['step']}: {event.data['name']} -> ok={event.data['ok']}")
            elif event.type == "run.failed" and event.run is None:
                # A run that fails before it is recorded carries only the error, no run.
                error = event.data["error"]
                raise SystemExit(f"\nThe run failed: {error['message']} ({error['code']})")
            elif event.run is not None:
                print(f"\nA: {event.run.output}\n")
                print(f"status={event.run.status}  trace={event.run.trace_id}")


asyncio.run(main())
