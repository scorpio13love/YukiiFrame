import asyncio
import gzip
import json
import struct
import tempfile
import unittest
import wave
from pathlib import Path
from unittest.mock import Mock, patch

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

import projects
import render
import waveform


class TestWaveform(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.library = Path(temp.name).resolve()
        app = web.Application()
        projects.install(app, self.library)
        waveform.install(app, self.library)
        self.handler = next(route.handler for route in app.router.routes()
                            if route.resource.canonical == "/api/waveform")
        self.client = TestClient(TestServer(app))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)
        self.key = "a" * 64
        self.path = self.library / "assets" / (self.key + ".wav")
        self.params = dict(url="/api/assets/" + self.key, start=0, duration=2)
        with wave.open(str(self.path), "wb") as file:
            file.setparams((2, 2, 48000, 0, "NONE", ""))
            # The channels would cancel completely if mixed down before measuring.
            for amplitude in (0, 8192, 16384, 24576):
                cycle = [amplitude] * 24 + [-amplitude] * 24
                file.writeframes(b"".join(struct.pack("<hh", a, -a) for a in cycle) * 500)

    async def post(self, body, status=200):
        response = await self.client.post("/api/waveform", json=body)
        value = await response.json()
        self.assertEqual(response.status, status, value)
        return value.get("peaks")

    async def test_stereo_and_trimmed_peaks_with_silent_tail(self):
        try:
            render.tools()
        except ValueError:
            self.skipTest("FFmpeg unavailable")
        peaks = await self.post(self.params)
        self.assertTrue(1000 < len(peaks) <= 2048)
        for index, expected in enumerate((0, .25, .5, .75)):
            self.assertAlmostEqual(peaks[len(peaks)*(index*2+1)//8], expected, places=3)
        excerpt = await self.post(dict(self.params, start=1.25, duration=1))
        for index, expected in enumerate((.5, .75, .75, 0)):
            self.assertAlmostEqual(excerpt[len(excerpt)*(index*2+1)//8], expected, places=3)
        self.assertEqual(set(await self.post(dict(self.params, start=0, duration=.01))), {0})

    async def test_repeated_requests_share_a_decode_and_only_keep_bounded_peaks(self):
        seen = []

        async def fake_extract(path, start, duration):
            self.assertEqual(path, self.path)
            seen.append((start, duration))
            await asyncio.sleep(.002)
            return [.25]

        with patch.object(waveform, "_extract", fake_extract), patch.object(waveform, "MAX_CACHE", 2):
            results = await asyncio.gather(*(self.post(self.params) for _ in range(6)))
            self.assertEqual(results, [[.25]] * 6)
            self.assertEqual(seen, [(0, 2)])
            for start in (.1, .2, 0):
                await self.post(dict(self.params, start=start))
            self.assertEqual(len(seen), 4)
            self.path.unlink()
            await self.post(self.params, 404)

    async def test_invalid_sources_and_limits_never_decode(self):
        image_id = "d" * 64
        (self.library / "assets" / (image_id + ".png")).write_bytes(b"fixture")
        with patch.object(waveform, "_extract") as decode:
            for edit in (dict(url="http://localhost/file.wav"), dict(url="/api/assets/../file.wav"),
                         dict(url="/api/assets/"+image_id), dict(extra="x"), dict(start=-.1), dict(start=None),
                         dict(start=86401), dict(duration=True), dict(duration=2401), dict(duration=0)):
                await self.post(dict(self.params, **edit), 400)
            await self.post(dict(self.params, url="/api/assets/"+"b"*64), 404)
            await self.post(dict(self.params, url="a"*5000), 413)
            decode.assert_not_called()

    async def test_request_limit_applies_to_chunked_and_compressed_bodies(self):
        raw = json.dumps(self.params).encode().ljust(4096)
        headers = {"Content-Type": "application/json"}

        async def chunks(body):
            for i in range(0, len(body), 256):
                yield body[i:i+256]

        with patch.object(waveform, "_extract", return_value=[.5]) as decode:
            for body, extra in ((chunks(raw + b" "), {}),
                                (gzip.compress(raw + b" "), {"Content-Encoding": "gzip"})):
                response = await self.client.post("/api/waveform", data=body, headers={**headers, **extra})
                self.assertEqual(response.status, 413)
                self.assertIn("error", await response.json())
            decode.assert_not_called()
            response = await self.client.post("/api/waveform", data=chunks(raw), headers=headers)
            self.assertEqual(response.status, 200)
            self.assertEqual((await response.json())["peaks"], [.5])
            decode.assert_awaited_once()

    async def test_busy_decoder_serves_cache_and_times_out_only_the_waiter(self):
        started, release = asyncio.Event(), asyncio.Event()
        seen = []

        async def extract(path, start, duration):
            seen.append(start)
            if start == .1:
                started.set()
                await release.wait()
            return [start]

        with patch.object(waveform, "_extract", extract), patch.object(waveform, "QUEUE_TIMEOUT", .05):
            self.assertEqual(await self.post(self.params), [0])
            owner = asyncio.create_task(self.post(dict(self.params, start=.1)))
            try:
                async with asyncio.timeout(3):
                    await started.wait()
                    self.assertEqual(await self.post(self.params), [0])
                    await self.post(dict(self.params, start=.2), 503)
                    self.assertFalse(owner.done())
                    self.assertEqual(seen, [0, .1])
            finally:
                release.set()
                self.assertEqual(await owner, [.1])
            self.assertEqual(await self.post(dict(self.params, start=.2)), [.2])
            self.assertEqual(seen, [0, .1, .2])

    async def test_disconnected_waiter_skips_decode_and_releases_lock(self):
        started, release, queued = asyncio.Event(), asyncio.Event(), asyncio.Event()
        seen = []

        async def extract(path, start, duration):
            seen.append(start)
            started.set()
            await release.wait()
            return [.25]

        async def load():
            queued.set()
            return dict(self.params, start=.1)

        # Simulate a browser abort without relying on TCP close timing.
        waiter = Mock(content_length=200)
        waiter.clone.return_value.json = load
        waiter.transport.is_closing.return_value = False
        with patch.object(waveform, "_extract", extract):
            owner = asyncio.create_task(self.post(self.params))
            try:
                async with asyncio.timeout(3):
                    await started.wait()
                    second = asyncio.create_task(self.handler(waiter))
                    await queued.wait()
                    waiter.transport.is_closing.return_value = True
            finally:
                release.set()
                await owner
            self.assertEqual((await second).status, 204)
            self.assertEqual(await self.post(dict(self.params, start=.2)), [.25])
            self.assertEqual(seen, [0, .2])

    async def test_timeout_is_not_cached(self):
        with patch.object(waveform, "_extract", side_effect=[TimeoutError(), [.5]]) as decode:
            await self.post(self.params, 504)
            self.assertEqual(await self.post(self.params), [.5])
            self.assertEqual(decode.await_count, 2)
