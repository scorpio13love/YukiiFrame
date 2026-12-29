#!/usr/bin/env python3
"""Check local media delivery with two independent temporary libraries.

    python tools/smoke_media.py [--rounds 3]
    python tools/smoke_media.py --fallback

Run from the repository root, or pipe this file into python - inside a container.
Requires the editor dependencies and FFmpeg. No user server, models or GPU.
"""
import argparse
import asyncio
from contextlib import AsyncExitStack, asynccontextmanager
from dataclasses import dataclass
import http.client
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
from time import perf_counter


TIMEOUT = 10
CHUNK = 64 * 1024
ACCEPT = "gzip, deflate, br"


def check(ok, label):
    if not ok:
        raise RuntimeError(label)


@dataclass(frozen=True)
class Media:
    url: str
    path: Path
    size: int


def fixtures(output, number):
    from PIL import Image
    import render

    (output / "exports").mkdir(parents=True)
    movie = output / ("a" * 32 + ".mp4")
    still = output / ("b" * 32 + ".png")
    # The same generated URL must refer to different bytes on the two servers.
    subprocess.run([
        render.tools()[0], "-nostdin", "-v", "error", "-f", "lavfi",
        "-i", "testsrc2=s=960x540:r=24:d=3", "-vf", f"hue=h={number * 60}",
        "-c:v", "libx264", "-crf", "8", "-preset", "ultrafast", "-threads", "2",
        "-movflags", "+faststart", str(movie),
    ], check=True, timeout=30, creationflags=render.FLAGS)
    shutil.copyfile(movie, output / "exports" / movie.name)
    with Image.linear_gradient("L").resize((1280, 720)).convert("RGB") as picture:
        picture.paste(("navy", "orange")[number], (0, 0, 320, 360))
        picture.save(still, compress_level=0)
    for path, mode in [(movie, "img2vid"), (still, "txt2img")]:
        url = "/outputs/" + path.name
        job = dict(id=path.stem, status="done", mode=mode, created_at=1,
                   video_url=url if path == movie else None, image_url=url if path == still else None)
        path.with_suffix(".json").write_text(json.dumps(job), encoding="utf8")
        check(path.stat().st_size > 1024 * 1024, "fixture too small to test interrupted reads")
    return movie, still


def external(port, medium, notify=None):
    """A fresh TCP connection independent of the shared aiohttp client pool."""
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=TIMEOUT)
    try:
        start = perf_counter()
        conn.connect()
        connected = perf_counter()
        conn.request("GET", medium.url, headers={"Range": "bytes=100-300", "Accept-Encoding": ACCEPT})
        with conn.getresponse() as response:
            headers = perf_counter()
            if notify:
                notify()
            check(response.status == 206 and response.getheader("Content-Range") ==
                  f"bytes 100-300/{medium.size}", "incorrect external range")
            check(response.getheader("Content-Encoding", "identity") == "identity"
                  and response.getheader("Content-Length") == "201", "encoded or mis-sized range response")
            data = response.read(202)
        end = perf_counter()
        with medium.path.open("rb") as ref:
            ref.seek(100)
            check(data == ref.read(201), "incorrect external bytes")
        return connected - start, headers - connected, end - headers
    finally:
        conn.close()


class Probe:
    def __init__(self, client, label):
        self.client = client
        self.label = label
        self.reads = self.aborted = self.total = 0
        self.peak = {}

    def timing(self, stage, seconds):
        self.peak[stage] = max(self.peak.get(stage, 0), seconds)

    async def upload(self, path):
        mime = "video/mp4" if path.suffix == ".mp4" else "image/png"
        with path.open("rb") as stream:
            async with self.client.post("/api/assets", data=stream, headers={
                "X-File-Name": path.name, "Content-Type": mime,
            }) as response:
                check(response.status == 200, "upload failed")
                info = await response.json()
        check(info["size_bytes"] == path.stat().st_size, "short upload")
        return Media(info["url"], path, info["size_bytes"])

    async def read(self, item, span=None, abort=False):
        start, end = span or (0, item.size)
        headers = {"Accept-Encoding": ACCEPT}
        if span:
            if start < 0:
                headers["Range"] = f"bytes={start}"
                start += item.size
            else:
                headers["Range"] = f"bytes={start}-" + (str(end - 1) if end < item.size else "")
        label = f"{self.label} {item.url} {headers.get('Range', 'full')}"
        stage = "response headers"
        then = perf_counter()
        try:
            async with self.client.get(item.url, headers=headers) as response:
                received = perf_counter()
                self.timing("headers", received - then)
                check(response.status == (206 if span else 200), label + f" HTTP {response.status}")
                check(response.headers.get("Content-Encoding", "identity") == "identity", label + " encoding")
                check(response.content_length == end - start, label + " length")
                check(response.headers.get("Accept-Ranges") == "bytes", label + " missing byte support")
                if span:
                    check(response.headers.get("Content-Range") == f"bytes {start}-{end-1}/{item.size}",
                          label + " Content-Range")
                stage = "body"
                pos = start
                with item.path.open("rb") as ref:
                    ref.seek(start)
                    async for block in response.content.iter_chunked(CHUNK):
                        check(block == ref.read(len(block)), f"{label} mismatch at offset {pos}")
                        pos += len(block)
                        if abort:
                            check(start < pos < end and not response.content.at_eof(), label + " not interrupted")
                            response.close()
                            self.aborted += 1
                            return
                check(pos == end, label + " truncated")
                self.reads += 1
                self.total += pos - start
                self.timing("body", perf_counter() - received)
        except TimeoutError as exc:
            raise RuntimeError(f"{label} timed out waiting for {stage} after {TIMEOUT}s") from exc

    async def fresh_range(self, movie):
        times = await asyncio.to_thread(external, self.client.server.port, movie)
        for stage, value in zip(("connect", "range-headers", "range-body"), times):
            self.timing(stage, value)

    @asynccontextmanager
    async def stalled_reader(self, movie):
        # Keep a seek in flight with a small receive window while a new
        # connection requests the same file. Then abandon the stalled seek.
        async with asyncio.timeout(TIMEOUT):
            reader, writer = await asyncio.open_connection("127.0.0.1", self.client.server.port, limit=8192)
            try:
                writer.get_extra_info("socket").setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 8192)
                writer.write((f"GET {movie.url} HTTP/1.1\r\nHost: 127.0.0.1:{self.client.server.port}\r\n"
                              "Range: bytes=0-\r\n\r\n").encode("ascii"))
                await writer.drain()
                header = await reader.readuntil(b"\r\n\r\n")
                check(header.startswith(b"HTTP/1.1 206 "), "slow seek did not get a partial response")
                with movie.path.open("rb") as ref:
                    check(await reader.readexactly(201) == ref.read(201), "incorrect slow seek bytes")
                yield
                self.aborted += 1
            finally:
                writer.transport.abort()
                await writer.wait_closed()

    async def exercise(self, video, image, rounds):
        generated = Media("/outputs/" + video.path.name, video.path, video.size)
        exported = Media("/exports/" + video.path.name, video.path, video.size)
        png = Media("/outputs/" + image.path.name, image.path, image.size)
        items = [video, generated, exported, image, png]
        print(f"{self.label} ready: MP4 {video.size} B, PNG {image.size} B", flush=True)
        for item in items:
            async with self.client.head(item.url) as head:
                check(head.status == 200 and head.content_length == item.size, "bad HEAD response")
            async with self.client.get(item.url, headers={"Range": f"bytes={item.size}-"}) as bad:
                check(bad.status == 416 and bad.headers.get("Content-Range") == f"bytes */{item.size}",
                      "invalid offset should return 416")
        for i in range(rounds):
            # Reuse connections for normal requests while other clients abandon
            # full and open-ended reads of the same underlying video.
            async with asyncio.TaskGroup() as group:
                group.create_task(self.fresh_range(video))
                for item in items:
                    group.create_task(self.read(item))
                    group.create_task(self.read(item, (100, 301)))
                    group.create_task(self.read(item, (item.size // 3 + i, item.size), abort=True))
                    group.create_task(self.read(item, abort=True))
            # An uninterrupted new request must still reach the same bytes.
            async with asyncio.TaskGroup() as group:
                group.create_task(self.fresh_range(exported))
                for item in items:
                    group.create_task(self.read(item, (-201, item.size)))
                    group.create_task(self.read(item, (item.size - CHUNK - 1, item.size)))
            await self.read(video)
            async with self.client.get("/api/health") as response:
                check(response.status == 200 and (await response.json())["status"] == "ok", "health failed")
        ms = " ".join(f"{k}={v*1000:.1f}" for k, v in sorted(self.peak.items()))
        print(f"PASS {self.label}: {self.reads} verified, {self.aborted} interrupted, "
              f"{self.total/2**20:.1f} MiB checked, peak ms {ms}", flush=True)


async def held_ranges(probes, count):
    first, video, _ = probes[0]
    other, second, _ = probes[1]
    # A different route and physical file distinguish a global transfer stall
    # from contention over the asset or its open file handle.
    target = Media("/exports/" + second.path.name, second.path, second.size)
    loop = asyncio.get_running_loop()
    headers = asyncio.Event()
    async with AsyncExitStack() as stack:
        await stack.enter_async_context(first.stalled_reader(video))
        if count == 2:
            await stack.enter_async_context(other.stalled_reader(second))
        seek = asyncio.create_task(asyncio.to_thread(
            external, other.client.server.port, target, lambda: loop.call_soon_threadsafe(headers.set)))
        await asyncio.wait_for(headers.wait(), 3)
        async with other.client.get("/api/health") as response:
            check(response.status == 200 and (await response.json())["status"] == "ok", "health failed")
        # Always release held responses so a blocked probe can report the actual wait.
        done, _ = await asyncio.wait([seek], timeout=1.5)
    connect, head, body = await seek
    print(f"{count} paused: 201-byte seek (ms) connect={connect*1000:.1f} "
          f"headers={head*1000:.1f} body={body*1000:.1f}, completed before release={bool(done)}", flush=True)
    return bool(done)


async def run(root, rounds):
    import aiohttp
    from aiohttp.test_utils import TestClient, TestServer
    from server import create_app

    loop = asyncio.get_running_loop()
    print(f"{sys.platform} Python {sys.version.split()[0]} aiohttp {aiohttp.__version__} "
          f"{type(loop).__name__}, AIOHTTP_NOSENDFILE={bool(os.getenv('AIOHTTP_NOSENDFILE'))}, "
          f"global fallback={aiohttp.web_fileresponse.NOSENDFILE}", flush=True)
    pairs = []
    for number in range(2):
        directory = root / str(number)
        output = directory / "outputs"
        movie, still = fixtures(output, number)
        pairs.append((create_app([], output, library=directory / "library"), movie, still))
    async with AsyncExitStack() as stack:
        probes = []
        for number, (app, movie, still) in enumerate(pairs):
            server = TestServer(app, host="127.0.0.1", shutdown_timeout=3)
            client = await stack.enter_async_context(TestClient(
                server, timeout=aiohttp.ClientTimeout(total=TIMEOUT, ceil_threshold=60),
                connector=aiohttp.TCPConnector(limit=24), trust_env=False, auto_decompress=False,
            ))
            check(server.port != 7821, "unexpected non-isolated port")
            probe = Probe(client, f"server-{number+1}")
            probes.append((probe, await probe.upload(movie), await probe.upload(still)))
        results = [await held_ranges(probes, count) for count in (1, 2)]
        async with asyncio.timeout(60 + rounds * 30):
            async with asyncio.TaskGroup() as group:
                for probe, movie, still in probes:
                    group.create_task(probe.exercise(movie, still, rounds))
        check(all(results), "201-byte range blocked until stalled readers closed")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fallback", action="store_true", help="set AIOHTTP_NOSENDFILE before importing aiohttp")
    parser.add_argument("--rounds", type=int, choices=range(1, 21), default=3)
    args = parser.parse_args()
    if args.fallback:
        os.environ["AIOHTTP_NOSENDFILE"] = "1"
    os.environ["YUKII_RUNTIME"] = "editor"
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(Path.cwd() if __file__ == "<stdin>" else Path(__file__).resolve().parents[1]))
    with tempfile.TemporaryDirectory(prefix="yukiiframe-media-") as directory:
        asyncio.run(run(Path(directory), args.rounds))
