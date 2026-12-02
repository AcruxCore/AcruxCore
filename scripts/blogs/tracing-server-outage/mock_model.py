"""A stand-in for a model provider: answers every POST after a fixed delay.

  python mock_model.py [--port 47100] [--latency-ms 100]

It speaks just enough HTTP/1.1 (keep-alive, Content-Length bodies) for httpx, so the app
under test does real network I/O to its "model" without paying a provider. The delay is
fixed, so any change in the app's request time comes from the tracing SDK.
"""
import argparse
import asyncio
import json

BODY = json.dumps({
    "id": "mock-1", "object": "chat.completion", "model": "mock-model",
    "choices": [{"index": 0, "message": {"role": "assistant", "content": "ok"}, "finish_reason": "stop"}],
    "usage": {"prompt_tokens": 12, "completion_tokens": 1, "total_tokens": 13},
}).encode()


async def handle(reader: asyncio.StreamReader, writer: asyncio.StreamWriter, latency: float) -> None:
    try:
        while True:
            head = await reader.readuntil(b"\r\n\r\n")
            length = 0
            for line in head.split(b"\r\n")[1:]:
                if line.lower().startswith(b"content-length:"):
                    length = int(line.split(b":", 1)[1])
            if length:
                await reader.readexactly(length)
            await asyncio.sleep(latency)
            writer.write(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n"
                         b"Content-Length: " + str(len(BODY)).encode() + b"\r\n\r\n" + BODY)
            await writer.drain()
    except (asyncio.IncompleteReadError, ConnectionError):
        pass
    finally:
        writer.close()


async def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=47100)
    ap.add_argument("--latency-ms", type=float, default=100)
    a = ap.parse_args()
    server = await asyncio.start_server(lambda r, w: handle(r, w, a.latency_ms / 1000), "127.0.0.1", a.port)
    print(f"mock model on :{a.port}, {a.latency_ms} ms", flush=True)
    async with server:
        await server.serve_forever()


if __name__ == "__main__":
    asyncio.run(main())
