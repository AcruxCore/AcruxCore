"""Unit tests for ``client.agents.run`` / ``client.agents.stream`` (and the ``run_agent`` /
``stream_agent`` aliases): the request they send and how they read the Server-Sent Events
stream. The endpoint itself is tested against a real database in
``apps/api/src/agents/runs/agent-run-stream.test.ts``."""

from __future__ import annotations

import json
from typing import Any, Dict, List

import httpx
import pytest

from acruxcore import AcruxCore, AcruxCoreError, AgentRun

RUN = {
    "id": "run-1", "agentId": "ag-1", "conversationId": "c-1", "status": "succeeded", "source": "api",
    "input": {"message": "Refunds?", "variables": {}}, "output": "30 days.", "stepCount": 2, "traceId": "t-1",
    "promptVersionId": "pv-1", "model": "gpt", "totalTokens": 40, "costUsd": 0.001, "error": None,
    "startedAt": "2026-11-24T10:00:00.000Z", "endedAt": "2026-11-24T10:00:02.000Z",
    "steps": [{"kind": "llm", "content": None, "toolCalls": [{"name": "search_docs", "arguments": "{}"}]}],
}


def frame(event: str, data: Any) -> str:
    return f"event: {event}\ndata: {json.dumps(data)}\n\n"


class ChunkedStream(httpx.AsyncByteStream):
    """A response body that arrives in the given chunks, split anywhere."""

    def __init__(self, chunks: List[bytes]) -> None:
        self._chunks = chunks

    async def __aiter__(self):  # type: ignore[override]
        for c in self._chunks:
            yield c


def make_client(handler: Any) -> AcruxCore:
    return AcruxCore(api_key="test-key", base_url="http://localhost:3000/api/v1", transport=httpx.MockTransport(handler), retry_interval=1, max_retries=0)


def sse_response(text: str, cut: List[int] = ()) -> httpx.Response:  # type: ignore[assignment]
    raw = text.encode()
    points = [0, *cut, len(raw)]
    chunks = [raw[a:b] for a, b in zip(points, points[1:])]
    return httpx.Response(200, headers={"content-type": "text/event-stream"}, stream=ChunkedStream(chunks))


async def test_stream_posts_stream_true_and_yields_events_across_split_chunks():
    seen: List[Dict[str, Any]] = []
    text = (
        frame("run.started", {"type": "run.started", "runId": "run-1", "traceId": "t-1", "conversationId": "c-1"})
        + ": ping\n\n"
        + frame("step.llm", {"type": "step.llm", "step": 1, "content": None, "toolCalls": []})
        + frame("run.completed", {"type": "run.completed", "run": RUN})
    )

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append({"path": request.url.raw_path.decode(), "body": json.loads(request.content)})
        return sse_response(text, [17, 90])

    async with make_client(handler) as hub:
        events = [e async for e in hub.agents.stream("Support bot", message="Refunds?", new_conversation=True)]

    assert seen == [{"path": "/api/v1/agents/Support%20bot/runs", "body": {"message": "Refunds?", "newConversation": True, "stream": True}}]
    assert [e.type for e in events] == ["run.started", "step.llm", "run.completed"]
    assert events[0].data["runId"] == "run-1"
    assert isinstance(events[2].run, AgentRun) and events[2].run.output == "30 days."


async def test_run_agent_returns_the_run_and_a_failed_run_without_raising():
    failed = {**RUN, "status": "failed", "output": None, "error": {"code": "AGENT_RUN_TIMEOUT", "message": "too slow"}}
    bodies: List[Dict[str, Any]] = []
    replies = [frame("run.completed", {"type": "run.completed", "run": RUN}), frame("run.failed", {"type": "run.failed", "run": failed, "error": failed["error"]})]

    def handler(request: httpx.Request) -> httpx.Response:
        bodies.append(json.loads(request.content))
        return sse_response(replies[len(bodies) - 1])

    async with make_client(handler) as hub:
        run = await hub.run_agent("ag-1", message="hi", variables={"tone": "calm"}, conversation_id="c-1")
        bad = await hub.agents.run("ag-1", message="hi")

    assert bodies[0] == {"message": "hi", "variables": {"tone": "calm"}, "conversationId": "c-1", "stream": True}
    assert (run.id, run.status, run.output, run.trace_id, run.conversation_id, run.step_count) == ("run-1", "succeeded", "30 days.", "t-1", "c-1", 2)
    assert run.steps[0]["toolCalls"][0]["name"] == "search_docs"
    assert bad.status == "failed" and bad.error == {"code": "AGENT_RUN_TIMEOUT", "message": "too slow"}


async def test_refused_run_raises_the_api_error():
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(422, json={"error": {"code": "AGENT_CLIENT_TOOL_UNSUPPORTED", "message": "open_modal runs in your own code"}})

    async with make_client(handler) as hub:
        with pytest.raises(AcruxCoreError) as info:
            await hub.agents.run("ag-1", message="hi")
    assert info.value.status_code == 422
    assert info.value.body["error"]["code"] == "AGENT_CLIENT_TOOL_UNSUPPORTED"
    assert "open_modal" in str(info.value)


async def test_stream_that_ends_early_raises_naming_the_run():
    def handler(request: httpx.Request) -> httpx.Response:
        return sse_response(frame("run.started", {"type": "run.started", "runId": "run-9"}))

    async with make_client(handler) as hub:
        with pytest.raises(AcruxCoreError) as info:
            await hub.agents.run("ag-1", message="hi")
    assert info.value.code == "STREAM_ENDED"
    assert "run-9" in str(info.value)


async def test_stream_agent_alias():
    def handler(request: httpx.Request) -> httpx.Response:
        return sse_response(frame("run.completed", {"type": "run.completed", "run": RUN}))

    async with make_client(handler) as hub:
        events = [e async for e in hub.stream_agent("ag-1", message="hi")]
    assert [e.type for e in events] == ["run.completed"]


async def test_stream_cut_inside_a_frame_raises_stream_ended_not_a_json_error():
    body = frame("run.started", {"type": "run.started", "runId": "run-1"}) + 'event: step.llm\ndata: {"type":"step.l'
    hub = make_client(lambda request: sse_response(body))
    with pytest.raises(AcruxCoreError) as info:
        await hub.agents.run("ag-1", message="hi")
    assert info.value.code == "STREAM_ENDED"
    assert "run-1" in str(info.value)
