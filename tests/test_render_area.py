"""Full-clock work-area and direct PNG rendering, using a disposable library."""
import asyncio
import base64
import io
import math
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
from PIL import Image, ImageChops, ImageStat

import projects
import render


class RenderAreaTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.output = self.root / "outputs"
        app = web.Application()
        projects.install(app, self.root)
        render.install(app, self.root, self.output)
        self.client = TestClient(TestServer(app))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)
        project = await self.client.post("/api/projects", json=dict(title="导出", document={}))
        self.key = (await project.json())["id"]
        self.headers = {"X-Yukii-Project": self.key}
        self.history = "/api/projects/" + self.key + "/exports"
        im = Image.new("RGB", (320, 96), "red")
        im.paste("blue", (160, 0, 320, 96))
        self.clip = dict(id="base", kind="image", url=self.png("a", im), duration=1, fit="cover")
        self.body = dict(width=160, height=96, fps=20, clips=[self.clip])

    def png(self, key, image):
        name = key * 32 + ".png"
        image.save(self.output / name)
        return "/outputs/" + name

    def tools(self):
        try:
            return render.tools()
        except ValueError as exc:
            self.skipTest(str(exc))

    async def ffmpeg(self, *args):
        return await render._process([self.tools()[0], "-v", "error", *args], 20)

    async def movie(self, body, project=False):
        self.tools()
        if project:
            response = await self.client.post("/api/exports", json=body, headers=self.headers)
            self.assertEqual(response.status, 202, await response.text())
            job = await response.json()
            async with asyncio.timeout(30):
                while job["status"] in {"queued", "running"}:
                    await asyncio.sleep(.02)
                    job = await (await self.client.get("/api/exports/" + job["id"])).json()
            self.assertEqual(job["status"], "done", job.get("error"))
            path = self.output / job["url"][1:]
        else:
            path = self.root / "reference.mp4"
            await render._render(render._plan(body, self.root, self.output), {}, path, self.tools())
        raw = await self.ffmpeg("-i", str(path), "-pix_fmt", "rgb24", "-f", "rawvideo", "-")
        stride = 160*96*3
        return path, [Image.frombytes("RGB", (160, 96), raw[i:i+stride]) for i in range(0, len(raw), stride)]

    async def frame(self, index, body):
        self.tools()
        response = await self.client.post(f"/api/frames?index={index}", json=body, headers=self.headers)
        if response.status != 200:
            self.fail(await response.text())
        self.assertEqual(response.content_type, "image/png")
        with Image.open(io.BytesIO(await response.read())) as image:
            self.assertEqual((image.format, image.size), ("PNG", (160, 96)))
            return image.convert("RGB")

    def similar(self, actual, expected, index):
        diff = ImageStat.Stat(ImageChops.difference(actual, expected))
        self.assertLess(max(diff.mean), 6, (index, diff.mean))

    async def test_invalid_frame_and_range_queries(self):
        with patch("render.tools", return_value=("mock", "mock")):
            for query in ("", "?index=-1", "?index=1.5", "?index=1&index=0", "?index=20", "?index=bad"):
                res = await self.client.post("/api/frames"+query, json=self.body)
                self.assertEqual(res.status, 400)
                self.assertTrue((await res.json())["error"])
            for area in (None, dict(first=0, end=21), dict(first=5, end=5), dict(first=True, end=10)):
                res = await self.client.post("/api/exports", json=dict(self.body, workArea=area))
                self.assertEqual(res.status, 400)
            missing = await self.client.post("/api/frames?index=1", json=self.body,
                                             headers={"X-Yukii-Project": "0"*32})
            self.assertEqual(missing.status, 404)

    async def test_active_limit_disconnect_and_no_history(self):
        entered, stopped = asyncio.Event(), asyncio.Event()

        async def slow(*args, **kw):
            entered.set()
            try:
                await asyncio.sleep(20)
            finally:
                stopped.set()

        url = "/api/frames?index=0"
        with patch("render.tools", return_value=("mock", "mock")), patch("render._render", slow):
            task = asyncio.create_task(self.client.post(url, json=self.body, headers=self.headers))
            await asyncio.wait_for(entered.wait(), 3)
            self.assertEqual((await (await self.client.get(self.history)).json())["active"], 1)
            self.assertEqual((await self.client.post(url, json=self.body)).status, 429)
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
            await asyncio.wait_for(stopped.wait(), 3)
            async with asyncio.timeout(3):
                while (await (await self.client.get(self.history)).json())["active"]:
                    await asyncio.sleep(.02)
        self.assertEqual((await (await self.client.get(self.history)).json())["exports"], [])
        self.assertFalse(list((self.output/"exports").iterdir()))

    async def test_composite_png_and_transition_range_match_full_export(self):
        buf = io.BytesIO()
        Image.new("RGBA", (160, 21), "lime").save(buf, "PNG")
        strip = render.CAPTION_URI + base64.b64encode(buf.getvalue()).decode()
        first = dict(self.clip, duration=.8, fadeIn=.25, camera=[
            dict(t=0, x=0, y=.5, zoom=1), dict(t=1, x=1, y=.5, zoom=1.2)])
        second = dict(self.clip, id="second", url=self.png("b", Image.new("RGB", (160, 96), "white")),
                      duration=.6, fadeOut=.25, transition=dict(type="dissolve", duration=.3))
        layer = dict(id="pip", kind="image", url=self.png("c", Image.new("RGBA", (48, 48), (0, 255, 0, 180))),
                     at=.35, duration=.45, x=0, y=1, scale=.5, opacity=.85, fadeIn=.25)
        cue = dict(id="cue", text="标题", start=.55, end=.7, position="top", style="plain")
        body = dict(self.body, clips=[first, second], overlays=[layer], captions=[cue], captionImages=[strip])
        _, full = await self.movie(body)
        self.assertEqual(len(full), 22)
        for i in (0, 2, 7, 9, 10, 11, 13, 14, 15, 16, 21):
            self.similar(await self.frame(i, body), full[i], i)
        self.assertEqual(await (await self.client.get(self.history)).json(), dict(active=0, exports=[]))
        area = dict(body, workArea=dict(first=9, end=16))
        _, frames = await self.movie(area, project=True)
        self.assertEqual(len(frames), 7)
        for i, frame in enumerate(frames, 9):
            self.similar(frame, full[i], i)
        export, = (await (await self.client.get(self.history)).json())["exports"]
        self.assertEqual(export["sequence"], {k: v for k, v in area.items() if k != "captionImages"})

    async def test_real_video_single_frame_last_and_wipe(self):
        name = "d"*32 + ".mp4"
        await self.ffmpeg("-f", "lavfi", "-i", "testsrc2=s=160x96:r=10:d=1",
                          "-c:v", "libx264", str(self.output/name))
        clip = dict(id="m", url="/outputs/"+name, kind="video", speed=.5, start=.1, duration=1.4,
                    transition=dict(type="wipeleft", duration=.4))
        body = dict(self.body, clips=[self.clip, clip])
        _, full = await self.movie(body)
        self.assertEqual(len(full), 40)
        for i in (12, 14, 18, 20, 39):
            self.similar(await self.frame(i, body), full[i], i)
        _, last = await self.movie(dict(body, workArea=dict(first=39, end=40)))
        self.assertEqual(len(last), 1)
        self.similar(last[0], full[39], 39)

    async def test_late_camera_frame_uses_local_clock_and_skips_prior_inputs(self):
        # A broken earlier file would fail if the extractor probed or decoded
        # the whole timeline. The last shot pans from upper left to lower right.
        bad = "e"*32 + ".mp4"
        (self.output/bad).write_bytes(b"unreadable video")
        previous = dict(id="prev", url="/outputs/"+bad, kind="video", duration=300)
        im = Image.new("RGB", (160, 96), "red")
        im.paste("lime", (80, 48, 160, 96))
        camera = [dict(t=0, x=0, y=0, zoom=2), dict(t=1, x=1, y=1, zoom=2)]
        shot = dict(self.clip, duration=300, camera=camera, url=self.png("c", im))
        body = dict(self.body, clips=[previous, shot], fps=60)
        first = await self.frame(18000, body)
        last = await self.frame(35999, body)
        self.assertGreater(first.getpixel((80, 48))[0], 240)
        self.assertGreater(last.getpixel((80, 48))[1], 240)

    async def test_range_mix_remains_aligned_at_29fps(self):
        name, asset = "e"*32 + ".mp4", "f"*64
        await self.ffmpeg("-f", "lavfi", "-i", "color=red:r=29:s=160x96:d=2",
                          "-f", "lavfi", "-i", "sine=f=444:r=48000:d=2",
                          "-c:v", "libx264", "-c:a", "aac", str(self.output/name))
        await self.ffmpeg("-f", "lavfi", "-i", "sine=f=835:r=48000:d=1", str(self.root/"assets"/(asset+".wav")))
        clip = dict(id="m", kind="video", url="/outputs/"+name, duration=2, fadeOut=.25)
        audio = dict(id="music", kind="audio", url="/api/assets/"+asset, at=.7, duration=.8, fadeIn=.2)
        body = dict(self.body, fps=29, clips=[clip], audio=[audio])
        first, end = 17, 51
        async def decode(seq):
            path, frames = await self.movie(seq)
            raw = await self.ffmpeg("-i", str(path), "-ar", "48000", "-ac", "1", "-f", "s16le", "-")
            return memoryview(raw).cast("h"), len(frames)
        original, _ = await decode(body)
        actual, count = await decode(dict(body, workArea=dict(first=first, end=end)))
        self.assertEqual(count, end-first)
        expected = original[round(first*48000/29):round(end*48000/29)]
        # AAC adds trailing padding. Ignore encoder edges, compare the actual
        # mixed waveform at the expected absolute sample, not just its RMS.
        self.assertLess(abs(len(actual)-len(expected)), 1025)
        for offset in (3000, 16000, 36000):
            rms = math.sqrt(sum((actual[i]-expected[i])**2 for i in range(offset, offset+4000))/4000)
            self.assertLess(rms, 300, (offset, rms))
