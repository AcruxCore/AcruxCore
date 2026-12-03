"""``AcruxCoreSync.run_agent`` / ``stream_agent``: the blocking spellings of the async
client's top-level agent helpers."""

from __future__ import annotations

import json
from typing import Any

import httpx

from acruxcore import AcruxCoreSync, AgentRun


def frame(event: str, data: Any) -> bytes:
    return f"event: {event}\ndata: {json.dumps(data)}\n\n".encode()


RUN = {"id": "run-1", "agentId": "ag-1", "status": "succeeded", "output": "30 days.", "steps": []}


def test_sync_client_has_run_agent_and_stream_agent():
    replies = [frame("run.completed", {"type": "run.completed", "run": RUN})] * 2

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, content=replies.pop())

    with AcruxCoreSync(api_key="k", base_url="http://t/api/v1", transport=httpx.MockTransport(handler), max_retries=0) as hub:
        run = hub.run_agent("ag-1", message="hi")
        events = list(hub.stream_agent("ag-1", message="hi"))
    assert isinstance(run, AgentRun) and run.output == "30 days."
    assert [e.type for e in events] == ["run.completed"]
