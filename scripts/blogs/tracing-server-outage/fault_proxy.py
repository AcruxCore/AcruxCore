"""A TCP proxy between the app's tracing SDK and the tracing server, with three modes.

  python fault_proxy.py --listen 47200 --upstream 43000 [--control 47201] [--delay 5]

The SDK is pointed at --listen; the proxy forwards to the tool on --upstream. Switch modes
with an HTTP GET on the control port: /pass, /down or /slow.

- pass: bytes flow both ways untouched.
- down: the listener closes and every open connection is cut, so a new connection is refused
  (ECONNREFUSED), exactly what a client sees when the server's port has no process behind it.
  run.py also stops the tool's containers for this phase; refusing here as well makes the
  failure identical for every tool, whatever its own port forwarding does when stopped.
- slow: every chunk the server sends back is held for --delay seconds before the client
  gets it, order kept. Requests still reach the server at once, so the server does its work
  normally and only the answer is late: a slow server, not a slow network in both directions.
"""
import argparse
import asyncio
import time

MODE = "pass"
DELAY = 5.0
CONNS: set[asyncio.StreamWriter] = set()


async def pipe_up(src: asyncio.StreamReader, dst: asyncio.StreamWriter) -> None:
    """Client to server, never delayed."""
    try:
        while data := await src.read(65536):
            dst.write(data)
            await dst.drain()
    except (ConnectionError, asyncio.CancelledError):
        pass
    finally:
        dst.close()


async def pipe_down(src: asyncio.StreamReader, dst: asyncio.StreamWriter) -> None:
    """Server to client. In slow mode each chunk waits DELAY seconds from when it arrived."""
    queue: asyncio.Queue = asyncio.Queue()

    async def deliver() -> None:
        while True:
            due, data = await queue.get()
            if data is None:
                break
            wait = due - time.monotonic()
            if wait > 0:
                await asyncio.sleep(wait)
            dst.write(data)
            await dst.drain()

    sender = asyncio.create_task(deliver())
    try:
        while data := await src.read(65536):
            await queue.put((time.monotonic() + (DELAY if MODE == "slow" else 0), data))
    except (ConnectionError, asyncio.CancelledError):
        pass
    await queue.put((0, None))
    try:
        await sender
    except (ConnectionError, asyncio.CancelledError):
        pass
    dst.close()


async def on_client(reader: asyncio.StreamReader, writer: asyncio.StreamWriter, upstream: int) -> None:
    try:
        ur, uw = await asyncio.open_connection("127.0.0.1", upstream)
    except OSError:
        writer.close()
        return
    CONNS.add(writer)
    CONNS.add(uw)
    try:
        await asyncio.gather(pipe_up(reader, uw), pipe_down(ur, writer))
    finally:
        CONNS.discard(writer)
        CONNS.discard(uw)


async def main() -> None:
    global MODE, DELAY
    ap = argparse.ArgumentParser()
    ap.add_argument("--listen", type=int, required=True)
    ap.add_argument("--upstream", type=int, required=True)
    ap.add_argument("--control", type=int, default=47201)
    ap.add_argument("--delay", type=float, default=5.0)
    a = ap.parse_args()
    DELAY = a.delay
    server: asyncio.Server | None = None

    async def open_listener() -> asyncio.Server:
        return await asyncio.start_server(lambda r, w: on_client(r, w, a.upstream), "127.0.0.1", a.listen,
                                          reuse_address=True)

    server = await open_listener()

    async def control(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        nonlocal server
        global MODE
        line = (await reader.readline()).decode()
        await reader.readuntil(b"\r\n\r\n")
        want = line.split(" ")[1].strip("/") if " " in line else ""
        if want in ("pass", "slow", "down") and want != MODE:
            if want == "down":
                server.close()
                for w in list(CONNS):
                    w.transport.abort()
                CONNS.clear()
            elif MODE == "down":
                server = await open_listener()
            MODE = want
        body = MODE.encode()
        writer.write(b"HTTP/1.1 200 OK\r\nContent-Length: " + str(len(body)).encode() +
                     b"\r\nConnection: close\r\n\r\n" + body)
        await writer.drain()
        writer.close()

    ctl = await asyncio.start_server(control, "127.0.0.1", a.control)
    print(f"proxy :{a.listen} -> :{a.upstream}, control :{a.control}, delay {DELAY}s", flush=True)
    async with ctl:
        await ctl.serve_forever()


if __name__ == "__main__":
    asyncio.run(main())
