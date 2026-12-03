"""Ask the help-desk agent three questions in one conversation and print each step.

The agent runs on AcruxCore: it searches the policies, queries the orders table and loops until
it has an answer. The first question starts a conversation; the second and third continue it with the
conversation id the first run returns, so the agent reads the earlier turns.

Env: ACRUXCORE_API_KEY, ACRUXCORE_BASE_URL (optional, default https://api.acruxcore.com/api/v1).
Usage: python ask_help_desk.py ["your question" ...]
"""
import asyncio
import os
import sys

from acruxcore import AcruxCore

# AcruxCore's hosted API, unless ACRUXCORE_BASE_URL names your own host.
BASE_URL = os.environ.get("ACRUXCORE_BASE_URL") or "https://api.acruxcore.com/api/v1"

QUESTIONS = sys.argv[1:] or [
    "I bought a Trail 2 tent three weeks ago and used it once. Can I still return it, and how much do I get back?",
    "Where is my order 20401?",
    "Which product category was returned most often, and how many orders are still waiting to ship?",
]


async def main() -> None:
    async with AcruxCore(base_url=BASE_URL) as hub:
        conversation_id = None
        for question in QUESTIONS:
            print(f"Q: {question}")
            # Without new_conversation the run keeps no history and its conversation_id is None.
            turn = {"conversation_id": conversation_id} if conversation_id else {"new_conversation": True}
            async for event in hub.agents.stream("Help desk", message=question, **turn):
                if event.type == "step.llm":
                    for call in event.data.get("toolCalls") or []:
                        print(f"  model calls {call['name']}({call.get('arguments')})")
                elif event.type == "run.failed" and event.run is None:
                    # A run that fails before it is recorded carries only the error, no run.
                    error = event.data["error"]
                    raise SystemExit(f"The run failed: {error['message']} ({error['code']})")
                elif event.run is not None:
                    conversation_id = event.run.conversation_id
                    print(f"A: {event.run.output}")
                    print(f"   status={event.run.status}  cost=${event.run.cost_usd or 0:.6f}  trace={event.run.trace_id}\n")


asyncio.run(main())
