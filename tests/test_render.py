import asyncio
import json
import math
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

    async def test_fit_validation(self):
        for fit in ("stretch", "Cover", None, [], 1):
            res = await self.client.post("/api/exports", json={
                **self.body, "clips": [dict(self.image_clip, fit=fit)]})
            self.assertEqual(res.status, 400)
        asset = "d" * 64
        (self.assets / f"{asset}.wav").write_bytes(b"audio")
        audio = dict(url="/api/assets/" + asset, kind="audio", duration=.5, fit="contain")
        res = await self.client.post("/api/exports", json={**self.body, "audio": [audio]})
        self.assertEqual(res.status, 400)

    async def test_speed_validation_and_source_ranges(self):
        res = await self.client.post("/api/exports", json={
            **self.body, "clips": [dict(self.image_clip, speed=1)]})
        self.assertEqual(res.status, 400)
        for track, kind, suffix in (("clips", "video", "mp4"), ("audio", "audio", "wav")):
            asset = suffix[0].encode().hex() * 32
            (self.assets / f"{asset}.{suffix}").write_bytes(b"media")
            clip = dict(url="/api/assets/" + asset, kind=kind, start=.3, duration=.07)
            for speed in (True, "2", None, 0, .249, 4.01):
                res = await self.client.post("/api/exports", json={
                    **self.body, track: [dict(clip, speed=speed)]})
                self.assertEqual(res.status, 400, (kind, speed))
            for speed in (.25, 1, 1.3, 4):
                body = {**self.body, track: [dict(clip, speed=speed)]}
                item = render._plan(body, self.root, self.output)[3][-1]
                self.assertAlmostEqual(item["source_duration"], .07 * speed)
                self.assertAlmostEqual(item["duration"], .07 if track == "audio" else 2 / 24)

    async def test_real_speed_frames_pitch_and_overlay_sync(self):
        try:
            ffmpeg, _ = render.tools()
        except ValueError as exc:
            self.skipTest(str(exc))

        async def run(*args):
            return await asyncio.to_thread(subprocess.check_output, [ffmpeg, "-v", "error", *args],
                                           creationflags=render.FLAGS, timeout=30)

        # A different primary color each second. Both test tones are audible
        # only during the green second, making in-points and offsets observable.
        video, audio, silent = "a" * 64, "b" * 64, "c" * 64
        colors = ("color=red:s=160x96:r=24:d=3,"
                  "drawbox=color=lime:t=fill:enable='gte(t,1)',"
                  "drawbox=color=blue:t=fill:enable='gte(t,2)'")
        tone = "sine=f={}:r=48000:d=3,volume=0:enable='lt(t,1)+gte(t,2)'"
        await run("-f", "lavfi", "-i", colors, "-f", "lavfi", "-i", tone.format(440),
                  "-c:v", "libx264", "-c:a", "aac", str(self.assets / f"{video}.mp4"))
        await run("-i", str(self.assets / f"{video}.mp4"), "-an", "-c:v", "copy",
                  str(self.assets / f"{silent}.mp4"))
        await run("-f", "lavfi", "-i", tone.format(880), str(self.assets / f"{audio}.wav"))
        clip = dict(kind="video", url="/api/assets/" + video)
        overlay = dict(kind="audio", url="/api/assets/" + audio)
        self.body["clips"] = [
            dict(clip, start=.5, duration=1, speed=2),
            dict(clip, start=.75, duration=1, speed=.5),
            dict(clip, start=1, duration=.5, speed=4),
            dict(clip, start=1.875, duration=1, speed=.25),
            # These source intervals start inside a frame, entirely before
            # the next frame or EOF. Each still needs one output frame.
            *(dict(kind="video", url="/api/assets/" + silent, start=t, duration=.05, speed=.25)
              for t in (.987, 2.987)),
        ]
        self.body["audio"] = [
            dict(overlay, start=.25, duration=1, speed=2, at=.125),
            dict(overlay, start=.875, duration=1, speed=.25, at=1),
            dict(overlay, start=.5, duration=.5, speed=4, at=2.5),
        ]
        target = self.root / "speed.mp4"
        await render._render(render._plan(self.body, self.root, self.output), {}, target, render.tools())
        frames = await run("-i", str(target), "-pix_fmt", "rgb24", "-f", "rawvideo", "-")
        stride = 160 * 96 * 3
        expected = ("R"*6 + "G"*12 + "B"*6 + "R"*12 + "G"*12 +
                    "G"*6 + "B"*6 + "G"*12 + "B"*12 + "RB")
        self.assertEqual(len(frames), len(expected) * stride)
        pixels = (frames[i:i+3] for i in range(0, len(frames), stride))
        self.assertEqual("".join("RGB"[p.index(max(p))] for p in pixels), expected)

        raw = await run("-i", str(target), "-ac", "1", "-ar", "8000", "-f", "s16le", "-")
        samples = memoryview(raw).cast("h")
        # Measure the two frequencies independently in 100 ms windows.
        for at, original, added in ((.05, False, False), (.32, True, False), (.57, True, True),
                                    (.84, False, True), (1.2, False, False), (1.7, True, True),
                                    (2.06, True, False), (2.35, False, False), (2.7, True, True),
                                    (2.88, True, False), (3.2, False, False)):
            pos = round(at * 8000)
            window = samples[pos:pos + 800]
            self.assertEqual(len(window), 800)
            for hz, audible in ((440, original), (880, added)):
                radians = math.tau * hz / 8000
                amplitude = math.hypot(*(sum(v * fn(i * radians) for i, v in enumerate(window))
                                         for fn in (math.sin, math.cos))) / 400
                self.assertEqual(amplitude > 400, audible, (at, hz, amplitude))

    async def test_real_center_crop_and_preserved_default(self):
        try:
            ffmpeg, _ = render.tools()
        except ValueError as exc:
            self.skipTest(str(exc))
        # Portrait input has blue ends around a solid red center. Landscape
        # input has red ends around a solid blue center. Stretching or pinning
        # the crop to one edge would expose the contrasting end stripes.
        still = Image.new("RGB", (80, 160), "blue")
        still.paste("red", (0, 48, 80, 112))
        still.save(self.output / self.image)
        video = "a" * 64
        await asyncio.to_thread(subprocess.check_call, [
            ffmpeg, "-v", "error", "-f", "lavfi", "-i",
            "color=red:s=320x96:r=24,drawbox=x=72:y=0:w=176:h=96:color=blue:t=fill",
            "-t", "1", "-c:v", "libx264", str(self.assets / f"{video}.mp4")
        ], creationflags=render.FLAGS, timeout=30)
        clip = dict(kind="video", url="/api/assets/" + video, duration=.5)
        self.body["clips"].extend([dict(self.image_clip, fit="contain"), dict(self.image_clip, fit="cover"),
                                   clip, dict(clip, fit="cover")])
        target = self.root / "framing.mp4"
        plan = render._plan(self.body, self.root, self.output)
        await render._render(plan, {}, target, render.tools())
        frames = await asyncio.to_thread(subprocess.check_output, [
            ffmpeg, "-v", "error", "-i", str(target), "-pix_fmt", "rgb24", "-f", "rawvideo", "-"
        ], creationflags=render.FLAGS, timeout=30)
        self.assertEqual(len(frames), 5 * 12 * 160 * 96 * 3)

        def pixel(clip_index, x, y):
            offset = (((clip_index * 12 + 6) * 96 + y) * 160 + x) * 3
            return frames[offset:offset+3]

        for i in (0, 1):  # omitted and explicit contain both retain black bars
            self.assertLess(max(pixel(i, 2, 48)), 10)
            self.assertGreater(pixel(i, 80, 8)[2], 220)
            self.assertGreater(pixel(i, 80, 48)[0], 220)
        self.assertLess(max(pixel(3, 80, 2)), 10)
        self.assertGreater(pixel(3, 2, 48)[0], 220)
        self.assertGreater(pixel(3, 80, 48)[2], 220)
        for x, y in ((2, 2), (2, 93), (157, 2), (157, 93), (80, 48)):
            self.assertGreater(pixel(2, x, y)[0], 220)
            self.assertGreater(pixel(4, x, y)[2], 220)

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
