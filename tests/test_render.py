import asyncio
import json
from pathlib import Path
import subprocess
import tempfile
import unittest

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
from PIL import Image

import render


class TestRender(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.output = self.root / "outputs"
        self.assets = self.root / "assets"
        self.assets.mkdir()
        app = web.Application()
        render.install(app, self.root, self.output)
        self.client = TestClient(TestServer(app))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)
        self.image = "f" * 32 + ".png"
        Image.new("RGB", (64, 96), "red").save(self.output / self.image)
        self.image_clip = dict(id="picture", url="/outputs/" + self.image,
                               kind="image", start=0, duration=.5)
        self.body = dict(width=160, height=96, fps=24, clips=[self.image_clip])

    async def test_invalid_sources_and_bounds(self):
        for url in ("http://localhost/foo", "C:/video.mov", "/outputs/../x.png",
                    "/api/assets/foo", "/outputs/" + self.image + "?query=yes"):
            res = await self.client.post("/api/exports", json={
                **self.body, "clips": [dict(self.image_clip, url=url)]})
            self.assertEqual(res.status, 400)
            self.assertIn("error", await res.json())
        for change in (dict(clips=[]), dict(fps=True), dict(width=161),
                       dict(audio=[self.image_clip]), dict(clips=[self.image_clip] * 65),
                       dict(clips=[dict(self.image_clip, duration=601)])):
            res = await self.client.post("/api/exports", json={**self.body, **change})
            self.assertEqual(res.status, 400)

    async def test_real_mix(self):
        try:
            ffmpeg, ffprobe = render.tools()
        except ValueError as exc:
            self.skipTest(str(exc))

        def run(*args):
            return subprocess.check_output(args, creationflags=render.FLAGS, timeout=30)

        video = "a" * 64
        audio = "b" * 64
        run(ffmpeg, "-v", "error", "-f", "lavfi", "-i", "color=blue:s=160x90:r=24",
            "-f", "lavfi", "-i", "sine=frequency=440", "-t", "1", "-c:v", "libx264",
            "-c:a", "aac", str(self.assets / f"{video}.mp4"))
        run(ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=frequency=880",
            "-t", "1", str(self.assets / f"{audio}.wav"))
        clip = dict(id="video", url="/api/assets/" + video, kind="video", start=.2, duration=.5)
        self.body["clips"].extend([clip, dict(clip, id="muted", muted=True)])
        self.body["audio"] = [dict(id="audio", url="/api/assets/" + audio,
                                   kind="audio", start=.2, duration=.2, at=.2, volume=.8)]
        res = await self.client.post("/api/exports", json=self.body)
        self.assertEqual(res.status, 202, await res.text())
        job = await res.json()
        async with asyncio.timeout(30):
            while job["status"] in ("queued", "running"):
                await asyncio.sleep(.05)
                res = await self.client.get("/api/exports/" + job["id"])
                job = await res.json()
        self.assertEqual(job["status"], "done", job["error"])
        self.assertEqual(job["progress"], 1)
        res = await self.client.get(job["url"])
        self.assertEqual(res.status, 200)
        target = self.root / "verify.mp4"
        target.write_bytes(await res.read())
        info = json.loads(run(ffprobe, "-v", "error", "-show_entries",
                              "stream=codec_name,width,height,nb_frames:format=duration",
                              "-of", "json", str(target)))
        self.assertEqual([s["codec_name"] for s in info["streams"]], ["h264", "aac"])
        self.assertEqual(int(info["streams"][0]["nb_frames"]), 36)
        self.assertAlmostEqual(float(info["format"]["duration"]), 1.5, delta=.05)
        frames = run(ffmpeg, "-v", "error", "-i", str(target), "-pix_fmt", "rgb24",
                     "-f", "rawvideo", "-")
        def rgb(frame, x):
            pos = ((frame * 96 + 48) * 160 + x) * 3
            return tuple(frames[pos:pos + 3])

        self.assertLess(max(rgb(6, 10)), 10)  # black bars, 64x96 centered on 160x96
        self.assertGreater(rgb(6, 80)[0], 220)
        self.assertGreater(rgb(18, 80)[2], 220)
        self.assertGreater(rgb(30, 80)[2], 220)
        pcm = run(ffmpeg, "-v", "error", "-i", str(target), "-ac", "1", "-ar", "8000",
                  "-f", "s16le", "-")
        samples = memoryview(pcm).cast("h")
        for t, audible in ((.05, False), (.24, True), (.74, True), (1.2, False)):
            start = round(t * 8000)
            self.assertEqual(max(map(abs, samples[start:start+500])) > 100, audible, t)
