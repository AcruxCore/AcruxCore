"""traces.delete / delete_many and the user_id filter and tag (mocked HTTP)."""

from __future__ import annotations

import json
from typing import List

import httpx
import pytest

from acruxcore import AcruxCore, AcruxCoreError

BASE = "http://localhost:3000/api/v1"


def _hub(handler):
    return AcruxCore(api_key="k", base_url=BASE, transport=httpx.MockTransport(handler), max_retries=0)


async def test_delete_many_by_user_id() -> None:
    seen: List[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"deleted": 3})

    async with _hub(handler) as hub:
        assert await hub.traces.delete_many(user_id="u") == 3
    assert (seen[0].method, seen[0].url.path) == ("POST", "/api/v1/traces/delete")
    assert json.loads(seen[0].content) == {"userId": "u"}


async def test_delete_many_by_ids() -> None:
    bodies: List[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        bodies.append(json.loads(request.content))
        return httpx.Response(200, json={"deleted": 2})

    async with _hub(handler) as hub:
        assert await hub.traces.delete_many(ids=["a", "b"]) == 2
    assert bodies == [{"ids": ["a", "b"]}]


async def test_delete_many_needs_exactly_one_selector() -> None:
    async with _hub(lambda r: httpx.Response(500)) as hub:
        with pytest.raises(ValueError):
            await hub.traces.delete_many()
        with pytest.raises(ValueError):
            await hub.traces.delete_many(ids=["a"], user_id="u")


async def test_delete_one_trace() -> None:
    seen: List[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(204)

    async with _hub(handler) as hub:
        assert await hub.traces.delete("t/1") is None
    assert (seen[0].method, seen[0].url.raw_path.decode()) == ("DELETE", "/api/v1/traces/t%2F1")


async def test_delete_missing_trace_raises() -> None:
    async with _hub(lambda r: httpx.Response(404, json={"error": {"message": "nope"}})) as hub:
        with pytest.raises(AcruxCoreError):
            await hub.traces.delete("x")


async def test_list_sends_user_id_filter() -> None:
    queries: List[list] = []

    def handler(request: httpx.Request) -> httpx.Response:
        queries.append(httpx.QueryParams(request.url.query.decode()).multi_items())
        return httpx.Response(200, json={"data": [], "total": 0, "page": 1, "limit": 20})

    async with _hub(handler) as hub:
        await hub.traces.list(user_id="u-1")
    assert queries[0] == [("userId", "u-1")]


async def test_step_sends_user_id() -> None:
    bodies: List[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        bodies.append(json.loads(request.content))
        return httpx.Response(200, json={"traceId": "t"})

    async with _hub(handler) as hub:
        async with hub.traces.step("s", user_id="u-1"):
            pass
        await hub.traces.flush()
    traces = [t for b in bodies for t in b["traces"]]
    assert [t["userId"] for t in traces] == ["u-1"]


async def test_report_inside_step_carries_user_id() -> None:
    bodies: List[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        bodies.append(json.loads(request.content))
        return httpx.Response(200, json={"traceId": "t"})

    async with _hub(handler) as hub:
        async with hub.traces.step("s") as step:
            await hub.traces.ingest({"traceId": step.trace_id, "userId": "u1", "spans": []}, wait=False)
        await hub.traces.flush()
    traces = [t for b in bodies for t in b["traces"]]
    assert [t.get("userId") for t in traces] == ["u1"]
