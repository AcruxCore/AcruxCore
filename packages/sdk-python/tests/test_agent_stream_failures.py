"""How ``agents.run`` / ``agents.stream`` end when the run does not finish cleanly: the
server's fallback ``run.failed`` frame (sent with no ``run`` when the runner fails after
the stream opened) and a connection cut mid-stream. The cut is made by a local HTTP
server over a real socket, so httpx's own transport error is the one under test."""

from __future__ import annotations

import asyncio
import json
from typing import Any, AsyncIterator, Awaitable, Callable, List

import httpx
import pytest

from acruxcore import AcruxCore, AcruxCoreError


def frame(event: str, data: Any) -> bytes:
    return f"event: {event}\ndata: {json.dumps(data)}\n\n".encode()


HEAD = b"HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ntransfer-encoding: chunked\r\n\r\n"


def chunk(data: bytes) -> bytes:
    return f"{len(data):x}\r\n".encode() + data + b"\r\n"


async def serve(write: Callable[[asyncio.StreamWriter], Awaitable[None]]) -> AsyncIterator[str]:
    """A raw HTTP server: reads the request head, then hands the socket to ``write``."""

    async def handle(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        head = await reader.readuntil(b"\r\n\r\n")
        length = next((int(l.split(b":")[1]) for l in head.split(b"\r\n") if l.lower().startswith(b"content-length")), 0)
        await reader.readexactly(length)
        await write(writer)

    server = await asyncio.start_server(handle, "127.0.0.1", 0)
    port = server.sockets[0].getsockname()[1]
    try:
        yield f"http://127.0.0.1:{port}/api/v1"
    finally:
        server.close()


@pytest.fixture
async def cut_server() -> AsyncIterator[str]:
    """Sends ``run.started`` for run-8, then drops the connection mid-body."""

    async def write(writer: asyncio.StreamWriter) -> None:
        writer.write(HEAD + chunk(frame("run.started", {"type": "run.started", "runId": "run-8", "traceId": "t-8", "conversationId": None})))
        await writer.drain()
        await asyncio.sleep(0.05)
        writer.transport.abort()

    async for url in serve(write):
        yield url


async def test_run_raises_stream_ended_naming_the_run_when_the_connection_is_cut(cut_server: str):
    async with AcruxCore(api_key="k", base_url=cut_server, max_retries=0, retry_interval=1) as hub:
        with pytest.raises(AcruxCoreError) as info:
            await hub.agents.run("ag-1", message="hi")
    assert info.value.code == "STREAM_ENDED"
    assert "run-8" in str(info.value)


async def test_stream_raises_stream_ended_naming_the_run_when_the_connection_is_cut(cut_server: str):
    seen: List[str] = []
    async with AcruxCore(api_key="k", base_url=cut_server, max_retries=0, retry_interval=1) as hub:
        with pytest.raises(AcruxCoreError) as info:
            async for event in hub.agents.stream("ag-1", message="hi"):
                seen.append(event.type)
    assert seen == ["run.started"]
    assert info.value.code == "STREAM_ENDED"
    assert "run-8" in str(info.value)


async def test_run_raises_the_server_error_from_a_run_failed_frame_without_a_run():
    body = frame("run.started", {"type": "run.started", "runId": "run-7"}) + frame(
        "run.failed", {"type": "run.failed", "error": {"code": "INTERNAL_ERROR", "message": "could not save the run"}}
    )

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, content=body)

    async with AcruxCore(api_key="k", base_url="http://t/api/v1", transport=httpx.MockTransport(handler), max_retries=0) as hub:
        with pytest.raises(AcruxCoreError) as info:
            await hub.agents.run("ag-1", message="hi")
    assert info.value.code == "API_ERROR"
    assert "could not save the run" in str(info.value) and "run-7" in str(info.value)
    assert info.value.body == {"error": {"code": "INTERNAL_ERROR", "message": "could not save the run"}}
