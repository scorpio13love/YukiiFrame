import asyncio
import base64
import io
import json
import math
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
from PIL import Image

import projects
import render


def cue(key, start, end, position="bottom"):
    return dict(id=key, start=start, end=end, text="对白 · ' [a] 你好\n世界", style="plain", position=position)


def strip(size, color=(255, 255, 255), mode="RGBA", fmt="PNG", animated=False):
    image = Image.new(mode, size, color)
    if mode == "RGBA":
        width, height = size
        image.paste((*color, 0), (width // 3, 0, 2 * width // 3, height))
        image.paste((*color, 128), (2 * width // 3, 0, width, height))
    buf = io.BytesIO()
    options = {"save_all": True, "append_images": [Image.new(mode, size)]} if animated else {}
    image.save(buf, format=fmt, **options)
    return render.CAPTION_URI + base64.b64encode(buf.getvalue()).decode()


class TestRender(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.output = self.root / "outputs"
        self.assets = self.root / "assets"
        self.assets.mkdir()
        app = web.Application()
        projects.install(app, self.root)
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

    async def test_fade_validation_uses_original_duration_and_video_gain(self):
        with patch("render.tools") as tools:
            for kind, suffix in (("video", "mp4"), ("audio", "wav"), ("image", "png")):
                asset = {"video": "a", "audio": "b", "image": "c"}[kind] * 64
                (self.assets / f"{asset}.{suffix}").write_bytes(b"media")
                track = "audio" if kind == "audio" else "clips"
                clip = dict(kind=kind, url="/api/assets/" + asset, duration=.07)
                for field in ("fadeIn", "fadeOut"):
                    for value in (-.01, None, True, ".01", float("inf"), float("nan")):
                        body = {**self.body, track: [{**clip, field: value}]}
                        self.assertEqual((await self.client.post("/api/exports", json=body)).status, 400)
                # 70 ms snaps up to 2/24 s but does not permit 80 ms of fades.
                bad = {**self.body, track: [dict(clip, fadeIn=.04, fadeOut=.04)]}
                self.assertEqual((await self.client.post("/api/exports", json=bad)).status, 400)
                good = {**self.body, track: [dict(clip, fadeIn=.04, fadeOut=.03)]}
                self.assertEqual(render._plan(good, self.root, self.output)[3][-1]["fades"], (.04, .03))
                if kind == "video":
                    for volume in (-.001, 1.0000001, 2, True, None, "0", float("nan")):
                        body = dict(self.body, clips=[dict(clip, volume=volume)])
                        self.assertEqual((await self.client.post("/api/exports", json=body)).status, 400)
                if kind == "audio":
                    body = dict(self.body, audio=[dict(clip, volume=2)])
                    self.assertEqual(render._plan(body, self.root, self.output)[3][-1]["volume"], 2)
            tools.assert_not_called()

    async def test_real_fades_gain_retiming_and_independent_subtitles(self):
        try:
            ffmpeg, _ = render.tools()
        except ValueError as exc:
            self.skipTest(str(exc))

        async def run(*args):
            return await asyncio.to_thread(subprocess.check_output, [ffmpeg, "-v", "error", *args],
                                           creationflags=render.FLAGS, timeout=30)

        video, audio = "a" * 64, "b" * 64
        await run("-f", "lavfi", "-i", "color=lime:s=160x96:r=20:d=3",
                  "-f", "lavfi", "-i", "sine=f=440:r=48000:d=3", "-c:v", "libx264",
                  "-c:a", "aac", str(self.assets / f"{video}.mp4"))
        await run("-f", "lavfi", "-i", "sine=f=880:r=48000:d=1", str(self.assets / f"{audio}.wav"))
        clip = dict(kind="video", url="/api/assets/" + video, duration=.5)
        clips = [
            dict(self.image_clip, duration=1, fadeIn=.125, fadeOut=.325),
            dict(clip, start=.1, duration=1, speed=2, volume=.5, fadeIn=.5, fadeOut=.25),
            dict(clip, muted=True, volume=1, fadeIn=.2, fadeOut=.2),
            dict(clip, volume=0), clip,
            # A 124 ms cut snaps to 100 ms. At the central frame the two
            # gains overlap, and a full-length fade-out begins before t=0.
            dict(clip, duration=.124, fadeIn=.062, fadeOut=.062),
            dict(clip, duration=.076, muted=True),
            dict(clip, duration=.124, fadeOut=.124),
        ]
        overlay = dict(kind="audio", url="/api/assets/" + audio, at=.25, start=.1, speed=.5,
                       duration=.5, volume=.4, fadeIn=.25, fadeOut=.25)
        body = dict(self.body, fps=20, clips=clips, audio=[overlay],
                    captions=[cue("text", 0, .3, "top")], captionImages=[strip((160, 21))])
        target = self.root / "fades.mp4"
        await render._render(render._plan(body, self.root, self.output), {}, target, render.tools())
        raw = await run("-i", str(target), "-pix_fmt", "rgb24", "-f", "rawvideo", "-")
        stride = 160 * 96 * 3
        self.assertEqual(len(raw), 76 * stride)
        frame = 0
        for clip, count in zip(clips, (20, 20, 10, 10, 10, 2, 2, 2)):
            channel = 0 if clip["kind"] == "image" else 1
            for index in range(count):
                gain = 1
                if clip.get("fadeIn"):
                    gain = min(gain, index / 20 / clip["fadeIn"])
                if clip.get("fadeOut"):
                    gain = min(gain, (count-index) / 20 / clip["fadeOut"])
                pixel = frame * stride + (48 * 160 + 80) * 3
                self.assertAlmostEqual(raw[pixel + channel], 255 * gain, delta=9, msg=frame)
                frame += 1
        # The first picture is black, but the subtitle is at full opacity.
        text = (8 * 160 + 8) * 3
        self.assertGreater(min(raw[text:text+3]), 230)
        pcm = await run("-i", str(target), "-ac", "1", "-ar", "8000", "-f", "s16le", "-")
        samples = memoryview(pcm).cast("h")

        def rms(at, radius=200):
            center = round(at * 8000)
            values = samples[center-radius:center+radius]
            self.assertEqual(len(values), radius * 2)
            return math.sqrt(sum(v*v for v in values) / len(values))

        reference = rms(3.25)
        self.assertGreater(reference, 1000)
        for at, expected in ((.15, 0), (.375, .2), (.5, .38), (.625, .2), (.85, 0),
                             (1.125, .125), (1.375, .375), (1.6, .5), (1.875, .25),
                             (2.25, 0), (2.75, 0)):
            self.assertAlmostEqual(rms(at) / reference, expected, delta=.04, msg=at)
        for at in (3.525, 3.575, 3.75):
            self.assertAlmostEqual(rms(at, 80) / reference, .403, delta=.07, msg=at)

    async def test_invalid_caption_images_and_counts(self):
        size = (160, 21)
        valid = strip(size)
        captions = [cue("one", 0, .5)]
        raw = base64.b64decode(valid[len(render.CAPTION_URI):])
        damaged = raw[:-16] + b"\x00\x01\x02\x03" + raw[-12:]
        wrong = [
            None, valid, [], [valid, valid], [123], [valid.replace("png", "jpeg")],
            [strip(size, mode="RGB")], [strip(size, mode="RGB", fmt="JPEG")],
            [strip((160, 22))], [strip(size, animated=True)],
            [render.CAPTION_URI + "***"], [valid[:-8]],
            [render.CAPTION_URI + base64.b64encode(damaged).decode()],
            [render.CAPTION_URI + base64.b64encode(raw + b"end").decode()],
            [render.CAPTION_URI + base64.b64encode(raw + raw).decode()],
        ]
        with patch("render.tools") as tools:
            for images in wrong:
                res = await self.client.post("/api/exports", json=dict(
                    self.body, captions=captions, captionImages=images))
                self.assertEqual(res.status, 400)
            for extra in (dict(captions=captions), dict(captionImages=[valid]),
                          dict(captions=[cue("out", 2, 3)], captionImages=["bad"]),
                          dict(captions=[cue("one", 0, .2), cue("two", .1, .3)], captionImages=[valid]*2)):
                self.assertEqual((await self.client.post("/api/exports", json={**self.body, **extra})).status, 400)
            tools.assert_not_called()
        with self.assertRaisesRegex(ValueError, "1 MiB"):
            render._caption_png(render.CAPTION_URI + "A" * 1500000, size)

    async def test_caption_dimensions_and_frame_clipping(self):
        captions = [cue("a", 0, .1), cue("b", .1, .2), cue("tail", .2, 1), cue("later", 1, 2)]
        hidden = dict(self.body, captions=captions, captionsHidden=True)
        self.assertEqual(render._plan(hidden, self.root, self.output)[-1], [])
        with self.assertRaises(ValueError):
            render._plan(dict(hidden, captionImages=["bad"]), self.root, self.output)
        for width, height, size in ((3840, 2160, (1280, 158)), (2160, 3840, (720, 282))):
            body = dict(self.body, captions=captions, captionImages=[strip(size)] * 4,
                        width=width, height=height, fps=4)
            track = render._plan(body, self.root, self.output)[-1]
            self.assertEqual([(first, end) for first, end, _, _ in track], [(0, 1), (1, 2)])

    async def test_real_maximum_caption_count_one_per_frame(self):
        try:
            binaries = render.tools()
        except ValueError as exc:
            self.skipTest(str(exc))
        colors = [strip((160, 21), color) for color in ((0, 255, 0), (0, 0, 255))]
        body = dict(self.body, fps=20, clips=[dict(self.image_clip, duration=3.2)],
                    captions=[cue(str(i), i/20, (i+1)/20, "top") for i in range(64)],
                    captionImages=colors*32)
        target = self.root / "all-cues.mp4"
        await render._render(render._plan(body, self.root, self.output), {}, target, binaries)
        pixels = await asyncio.to_thread(subprocess.check_output, [
            binaries[0], "-v", "error", "-i", str(target), "-vf", "crop=2:2:10:10",
            "-pix_fmt", "rgb24", "-f", "rawvideo", "-"
        ], creationflags=render.FLAGS, timeout=30)
        self.assertEqual(len(pixels), 64 * 12)
        for i in range(64):
            self.assertGreater(pixels[i * 12 + 1 + i % 2], 220, i)

    async def test_real_caption_burn_timing_alpha_and_history(self):
        try:
            ffmpeg, ffprobe = render.tools()
        except ValueError as exc:
            self.skipTest(str(exc))

        async def run(*args):
            return await asyncio.to_thread(subprocess.check_output, args, creationflags=render.FLAGS, timeout=30)

        width, height = 320, 200
        Image.new("RGB", (width, height), "red").save(self.output / self.image)
        audio = "b" * 64
        await run(ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=f=440:r=48000:d=1",
                  str(self.assets / f"{audio}.wav"))
        colors = [(0, 255, 0), (0, 0, 255), (255, 255, 255), (0, 255, 255), (0, 0, 0)]
        sequence = dict(width=width, height=height, fps=50,
                        clips=[self.image_clip, dict(self.image_clip, id="second")],
                        audio=[dict(kind="audio", url="/api/assets/" + audio, duration=1)],
                        captions=[cue("a", .14, .26, "top"), cue("b", .26, .43, "middle"),
                                  cue("c", .45, .75), cue("d", .75, 1.3, "top"), cue("e", 1.3, 1.5)])
        images = [strip((width, 44), color) for color in colors]
        project = await (await self.client.post("/api/projects", json={
            "title": "字幕", "document": {"nodes": [], "timeline": sequence}})).json()
        res = await self.client.post("/api/exports", json=dict(sequence, captionImages=images),
                                     headers={"X-Yukii-Project": project["id"]})
        self.assertEqual(res.status, 202, await res.text())
        job = await res.json()
        async with asyncio.timeout(30):
            while job["status"] in ("queued", "running"):
                await asyncio.sleep(.05)
                job = await (await self.client.get("/api/exports/" + job["id"])).json()
        self.assertEqual(job["status"], "done", job["error"])
        history = await (await self.client.get("/api/projects/" + project["id"] + "/exports")).json()
        self.assertEqual(history["exports"][0]["sequence"], sequence)
        target = self.output / "exports" / (job["id"] + ".mp4")
        self.assertEqual(list(target.parent.iterdir()), [target])
        info = json.loads(await run(ffprobe, "-v", "error", "-show_entries", "stream=nb_frames,duration",
                                    "-of", "json", str(target)))
        self.assertEqual(int(info["streams"][0]["nb_frames"]), 50)
        for stream in info["streams"]:
            self.assertAlmostEqual(float(stream["duration"]), 1, delta=.01)
        pcm = await run(ffmpeg, "-v", "error", "-i", str(target), "-ac", "1", "-ar", "8000", "-f", "s16le", "-")
        samples = memoryview(pcm).cast("h")
        for start in (0, 7200):
            self.assertGreater(max(map(abs, samples[start:start + 800])), 500)
        raw = await run(ffmpeg, "-v", "error", "-i", str(target), "-pix_fmt", "rgb24", "-f", "rawvideo", "-")
        self.assertEqual(len(raw), width * height * 3 * 50)
        red = (255, 0, 0)
        intervals = [(7, 13, 22), (13, 22, 100), (23, 38, 178), (38, 50, 22)]
        for frame in range(50):
            for y in (22, 65, 100, 140, 178):
                color = next((colors[i] for i, (a, b, row) in enumerate(intervals)
                              if a <= frame < b and row == y), red)
                blend = tuple((a + b) // 2 for a, b in zip(red, color))
                for x, expected in ((8, color), (160, red), (310, blend)):
                    p = ((frame * height + y) * width + x) * 3
                    actual = tuple(raw[p:p+3])
                    self.assertLess(max(abs(a-b) for a, b in zip(actual, expected)), 22,
                                    (frame, x, y, actual, expected))

    async def test_split_video_preserves_sampling_clock_until_edited(self):
        try:
            ffmpeg, _ = render.tools()
        except ValueError as exc:
            self.skipTest(str(exc))
        name = "b" * 32 + ".mp4"
        await render._process([ffmpeg, "-nostdin", "-v", "error", "-f", "lavfi", "-i",
                               "testsrc2=s=160x96:r=5:d=5.4", "-c:v", "libx264",
                               "-threads", "1", str(self.output / name)], 15)
        movie = dict(kind="video", url="/outputs/" + name, duration=5.4)
        left = dict(movie, duration=2.8)
        right = dict(movie, start=2.8, duration=2.6)

        def plan(*clips):
            return render._plan(dict(self.body, clips=[self.image_clip, *clips]), self.root, self.output)

        async def decode(target, *clips):
            output = self.root / target
            await render._render(plan(*clips), {}, output, render.tools())
            return await render._process([ffmpeg, "-v", "error", "-i", str(output), "-an",
                                          "-pix_fmt", "gray", "-f", "rawvideo", "-"], 15)

        whole = await decode("whole.mp4", movie)
        split = await decode("split.mp4", left, right)
        self.assertEqual(len(whole), round(5.9 * 24) * 160 * 96)
        self.assertTrue(whole == split, "An edit-free split changed the decoded frames")
        for edit in (dict(fadeIn=.4), dict(fit="cover"), dict(speed=.5), dict(start=2.75),
                     dict(muted=True), dict(volume=.7)):
            records = plan(left, dict(right, **edit))[3]
            self.assertEqual(render._continuous_ranges(records, 3, 24)[1], 3)
        records = plan(dict(left, fadeIn=.3), dict(right, fadeOut=.2))[3]
        spans, count = render._continuous_ranges(records, 3, 24)
        self.assertEqual(count, 2)
        self.assertEqual(spans[1]["fades"], (.3, .2))
        self.assertEqual(len(records), 3)
        self.assertEqual(records[1]["source_duration"], 2.8)

    async def test_source_frame_ranges_do_not_borrow_the_next_picture(self):
        try:
            binaries = render.tools()
        except ValueError as exc:
            self.skipTest(str(exc))
        # At 7 fps a single source frame may occupy either three or four
        # project frames. Reverse order prevents adjacent cuts from merging.
        name = "d" * 32 + ".mp4"
        colors = [10 + 18 * i for i in range(14)]
        frames = [Image.new("RGB", (160, 96), (color,) * 3) for color in colors]
        render.encode_video(binaries[0], frames, self.output / name, 7)
        edges = [math.ceil(i * 1_000_000 / 7) for i in range(15)]
        clips = [dict(kind="video", url="/outputs/" + name, start=edges[i] / 1e6,
                      duration=(edges[i + 1] - edges[i]) / 1e6) for i in reversed(range(14))]
        plan = render._plan(dict(self.body, clips=clips), self.root, self.output)
        target = self.output / "ranges.mp4"
        await render._render(plan, {}, target, binaries)
        pixels = await render._process([binaries[0], "-v", "error", "-i", str(target), "-an",
                                        "-vf", "crop=8:8", "-pix_fmt", "rgb24", "-f", "rawvideo", "-"], 15)
        raw = pixels[::8 * 8 * 3]
        self.assertEqual(len(raw), 48)
        for i, color in enumerate(reversed(colors)):
            for value in raw[round(i * 24 / 7):round((i + 1) * 24 / 7)]:
                self.assertAlmostEqual(value, color, delta=5, msg=f"Wrong source in shot {i}")

    async def test_normal_speed_selection_keeps_picture_and_sound_at_the_in_point(self):
        try:
            binaries = render.tools()
        except ValueError as exc:
            self.skipTest(str(exc))
        name = "e" * 32 + ".mp4"
        # Green and diagnostic noise occupy the same second. Reorder excerpts
        # so seeking one second early would invert both sound checks.
        await render._process([
            binaries[0], "-v", "error", "-f", "lavfi", "-i",
            "color=red:s=160x96:r=7:d=3,drawbox=color=lime:t=fill:enable='between(t,1,1.99)'",
            "-f", "lavfi", "-i",
            "anoisesrc=r=48000:d=3:a=0.25:s=42,volume=0:enable='lt(t,1)+gte(t,2)'",
            "-c:v", "libx264", "-threads", "1", "-c:a", "aac", str(self.output / name)
        ], 20)
        clips = [dict(kind="video", url="/outputs/" + name, start=t, duration=.25)
                 for t in (2.25, 1.25, 1.25, .25)]
        plan = render._plan(dict(self.body, clips=clips), self.root, self.output)
        movie = self.root / "edits.mp4"
        await render._render(plan, {}, movie, binaries)
        audio = await render._process([binaries[0], "-v", "error", "-i", str(movie), "-vn",
                                       "-ar", "48000", "-ac", "1", "-f", "s16le", "-"], 20)
        samples = memoryview(audio).cast("h")
        self.assertGreaterEqual(len(samples), 48000)
        for i, green in enumerate((False, True, True, False)):
            data = samples[i * 12000 + 2000:i * 12000 + 10000]
            self.assertEqual(max(map(abs, data)) > 400, green)
            dest = self.root / f"preview-{i}.png"
            png = await render._render(plan, {}, dest, binaries, index=i * 6)
            with Image.open(io.BytesIO(png)) as image:
                r, g, _ = image.convert("RGB").getpixel((80, 48))
                self.assertEqual(g > r, green)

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

    async def test_transition_frame_grid_and_continuous_ranges(self):
        key = "e" * 32 + ".mp4"
        (self.output / key).touch()
        video = dict(kind="video", url="/outputs/" + key, duration=.62, start=0)
        overlap = dict(type="dissolve", duration=.15)
        clips = [video, dict(video, start=.62, transition=overlap), dict(video, start=1.24)]
        plan = render._plan(dict(self.body, clips=clips), self.root, self.output)
        records = plan[3]
        self.assertEqual([c["first"] for c in records], [0, 11, 26])
        self.assertEqual([c["overlap"] for c in records], [0, 4, 0])
        self.assertEqual(plan[5], 41 / 24)
        combined, count = render._continuous_ranges(records, 3, 24)
        self.assertEqual(count, 2)
        self.assertEqual(combined[1]["overlap"], 4)
        self.assertEqual(combined[1]["duration"], 30 / 24)
        with patch("render.tools") as tools:
            for invalid in ([dict(video, transition=overlap)], [video, dict(video, transition=None)],
                            [video, dict(video, transition=dict(overlap, type="fade"))]):
                res = await self.client.post("/api/exports", json=dict(self.body, clips=invalid))
                self.assertEqual(res.status, 400)
            tools.assert_not_called()

    async def test_camera_validation_and_independent_motion_clocks(self):
        key = "c" * 32 + ".mp4"
        (self.output / key).touch()
        video = dict(kind="video", url="/outputs/" + key, duration=1, fit="cover")
        point = dict(t=0, x=.5, y=.25, zoom=2)
        motion = [point, dict(point, t=1, x=1)]
        with patch("render.tools") as tools:
            for fields in (dict(camera=None), dict(camera=[]), dict(camera=motion, fit="contain"),
                           dict(camera=[dict(point, zoom=4.1)]), dict(camera=[dict(point, y=True)])):
                res = await self.client.post("/api/exports", json=dict(self.body, clips=[dict(video, **fields)]))
                self.assertEqual(res.status, 400)
            tools.assert_not_called()
        moving = dict(video, camera=motion)
        for a, b in ((video, moving), (moving, video), (moving, moving)):
            body = dict(self.body, clips=[a, dict(b, start=1)])
            records = render._plan(body, self.root, self.output)[3]
            self.assertEqual(render._continuous_ranges(records, 2, 24)[1], 2)

    async def test_real_blur_matches_svd_conditioning_image(self):
        from PIL import ImageChops, ImageStat
        from video_engine import first_frame
        try:
            tools = render.tools()
        except ValueError as exc:
            self.skipTest(str(exc))
        src = Image.new("RGB", (576, 576), "white")
        for y in range(0, 576, 32):
            src.paste((52, 126, 186), (0, y, 576, y + 16))
        src.paste("red", (0, 0, 576, 40))
        src.paste("blue", (0, 536, 576, 576))
        src.save(self.output / self.image)
        reference = first_frame(src, "contain")
        body = dict(width=1024, height=576, fps=10, clips=[dict(self.image_clip, fit="blur")])
        target = self.root / "framed.mp4"
        await render._render(render._plan(body, self.root, self.output), {}, target, tools)
        raw = await render._process([tools[0], "-v", "error", "-i", str(target),
                                     "-pix_fmt", "rgb24", "-f", "rawvideo", "-"], 20)
        stride = 1024 * 576 * 3
        self.assertEqual(len(raw), 5 * stride)
        for pixels in (raw[:stride], raw[-stride:]):
            actual = Image.frombytes("RGB", reference.size, pixels)
            diff = ImageChops.difference(actual, reference)
            for box in ((0, 0, 224, 576), (224, 0, 800, 576), (800, 0, 1024, 576)):
                self.assertLess(max(ImageStat.Stat(diff.crop(box)).mean), 6)
            self.assertLess(max(ImageStat.Stat(actual.crop((32, 32, 192, 544))).stddev), 5)

    async def test_real_blur_retimed_video_dissolve_and_thin_photo(self):
        try:
            tools = render.tools()
        except ValueError as exc:
            self.skipTest(str(exc))

        async def run(*args):
            return await render._process([tools[0], "-v", "error", *args], 20)

        Image.new("RGB", (8192, 2), "red").save(self.output / self.image)
        name = "e" * 32 + ".mp4"
        await run("-f", "lavfi", "-i", "color=blue:s=64x96:r=20:d=1,"
                  "drawbox=x=0:y=72:w=64:h=24:c=lime:t=fill",
                  "-f", "lavfi", "-i", "sine=f=440:r=48000:d=1",
                  "-c:v", "libx264", "-c:a", "aac", str(self.output / name))
        still = dict(self.image_clip, fit="blur")
        video = dict(kind="video", url="/outputs/" + name, speed=2, duration=.5, fit="blur",
                     transition=dict(type="dissolve", duration=.2))
        body = dict(self.body, fps=20, clips=[still, video])
        target = self.root / "blur.mp4"
        await render._render(render._plan(body, self.root, self.output), {}, target, tools)
        raw = await run("-i", str(target), "-pix_fmt", "rgb24", "-f", "rawvideo", "-")
        stride = 160 * 96 * 3
        self.assertEqual(len(raw), 16 * stride)
        for n in range(16):
            ratio = max(0, min(1, (n - 6) / 4))
            for x, y, channel, level in ((8, 20, 2, 132), (80, 20, 2, 255), (80, 84, 1, 255)):
                pos = n * stride + (160 * y + x) * 3
                self.assertAlmostEqual(raw[pos], 132 * (1 - ratio), delta=16)
                self.assertAlmostEqual(raw[pos + channel], level * ratio, delta=16)
        samples = memoryview(await run("-i", str(target), "-ac", "1", "-ar", "8000",
                                       "-f", "s16le", "-")).cast("h")
        self.assertLess(max(samples[400:1800]), 100)
        self.assertGreater(max(samples[4400:5600]), 1000)

    async def test_real_camera_interpolation_and_static_corners(self):
        try:
            tools = render.tools()
        except ValueError as exc:
            self.skipTest(str(exc))
        # Red and green independently encode source pixel coordinates.
        im = Image.new("RGB", (224, 112))
        im.putdata([(x, 2*y, 32) for y in range(112) for x in range(224)])
        im.save(self.output / self.image)
        a, b, c = (dict(t=0, x=0, y=0, zoom=1, ease=[0, 1]), dict(t=.35, x=1, y=.25, zoom=4),
                   dict(t=1, x=.2, y=1, zoom=2))
        still = dict(self.image_clip, fit="cover", duration=.15, camera=[dict(c, t=0, x=1)])
        clips = [still, dict(still, camera=[a, b, c], duration=1.05),
                 dict(still, camera=[a, b, c], duration=.05)]
        plan = render._plan(dict(self.body, fps=20, clips=clips), self.root, self.output)
        target = self.root / "camera.mp4"
        await render._render(plan, {}, target, tools)
        data = await render._process([tools[0], "-v", "error", "-i", str(target), "-pix_fmt",
                                      "rgb24", "-f", "rawvideo", "-"], 20)
        stride = 160 * 96 * 3
        self.assertEqual(len(data), 25 * stride)
        for n in range(25):
            if n < 3:
                x, y, zoom = 1, 1, 2
            elif n == 24:
                x, y, zoom = 0, 0, 1
            else:
                t = (n - 3) / 20
                left, right = (a, b) if t <= b["t"] else (b, c)
                p = (t - left["t"]) / (right["t"] - left["t"])
                if left is a:
                    p = p * p * (3 - 2 * p)
                x, y, zoom = [left[k]*(1-p) + right[k]*p for k in ("x", "y", "zoom")]
            scale = max(160/224, 96/112) * zoom
            for col, row in [(8, 8), (80, 48), (151, 87)]:
                offset = n * stride + (160*row + col) * 3
                sx = ((224*scale - 160)*x + col + .5) / scale - .5
                sy = ((112*scale - 96)*y + row + .5) / scale - .5
                self.assertAlmostEqual(data[offset], sx, delta=9, msg=(n, col))
                self.assertAlmostEqual(data[offset+1], 2*sy, delta=9, msg=(n, row))

    async def test_real_camera_retimed_video_transition_and_hold(self):
        try:
            tools = render.tools()
        except ValueError as exc:
            self.skipTest(str(exc))

        async def run(*args):
            return await render._process([tools[0], "-v", "error", *args], 20)

        name = "c" * 32 + ".mp4"
        await run("-f", "lavfi", "-i", "color=red:s=320x96:r=11:d=1.2,"
                  "drawbox=x=160:y=0:w=160:h=96:c=blue:t=fill",
                  "-f", "lavfi", "-i", "sine=f=440:r=48000:d=1.2", "-c:v", "libx264",
                  "-c:a", "aac", str(self.output / name))
        # A 2x retime reaches EOF after .6 s. Camera motion continues over
        # the last source frame, including the outgoing dissolve.
        video = dict(kind="video", url="/outputs/" + name, speed=2, duration=1.05, fit="cover",
                     camera=[dict(t=0, x=0, y=.5, zoom=1), dict(t=1, x=1, y=.5, zoom=1)])
        still = dict(self.image_clip, fit="cover", transition=dict(type="dissolve", duration=.2))
        body = dict(self.body, fps=20, clips=[video, still],
                    captions=[cue("fixed", .9, 1, "top")], captionImages=[strip((160, 21))])
        target = self.root / "video.mp4"
        await render._render(render._plan(body, self.root, self.output), {}, target, tools)
        raw = await run("-i", str(target), "-pix_fmt", "rgb24", "-f", "rawvideo", "-")
        stride = 160 * 96 * 3
        self.assertEqual(len(raw), 27 * stride)
        for n in range(27):
            offset = n * stride + (8 * 160 + 8) * 3
            self.assertEqual(min(raw[offset:offset+3]) > 220, 18 <= n < 20)
            for x in (4, 28, 76, 124, 156):
                blue = max(0, min(1, (21-n)/4)) if x >= 160-8*n else 0
                pixel = n * stride + (48 * 160 + x) * 3
                self.assertAlmostEqual(raw[pixel+2], 255 * blue, delta=16, msg=(n, x))
        pcm = await run("-i", str(target), "-ac", "1", "-ar", "8000", "-f", "s16le", "-")
        samples = memoryview(pcm).cast("h")
        self.assertGreater(max(samples[1600:3200]), 1000)
        self.assertLess(max(samples[6400:8000]), 100)

    async def test_real_camera_panorama_and_long_filter_graph(self):
        try:
            tools = render.tools()
        except ValueError as exc:
            self.skipTest(str(exc))
        im = Image.new("RGB", (8192, 32), "lime")
        im.paste("red", (0, 0, 20, 32))
        im.paste("blue", (8172, 0, 8192, 32))
        im.save(self.output / self.image)
        keys = [dict(t=i/7, x=i/7, y=1-i/7, zoom=4-i%3) for i in range(8)]
        clips = [dict(self.image_clip, fit="cover", duration=.4, camera=keys) for _ in range(5)]
        plan = render._plan(dict(self.body, width=64, height=160, fps=20, clips=clips),
                            self.root, self.output)
        target = self.root / "panorama.mp4"
        await render._render(plan, {}, target, tools)
        raw = await render._process([tools[0], "-v", "error", "-i", str(target),
                                     "-pix_fmt", "rgb24", "-f", "rawvideo", "-"], 20)
        stride = 64 * 160 * 3
        self.assertEqual(len(raw), 40 * stride)
        for n in range(40):
            channel = 0 if n % 8 == 0 else (2 if n % 8 == 7 else 1)
            self.assertGreater(raw[n * stride + (80 * 64 + 32) * 3 + channel], 225, n)

    async def test_real_transitions_frames_and_linear_sound(self):
        try:
            ffmpeg, probe = render.tools()
        except ValueError as exc:
            self.skipTest(str(exc))

        async def run(*args):
            return await render._process([ffmpeg, "-v", "error", *args], 20)

        shots = []
        for key, color, freq, rate in (("a", "red", 440, 7), ("b", "blue", 880, 24)):
            name = key * 32 + ".mp4"
            await run("-f", "lavfi", "-i", f"color={color}:s=160x96:r={rate}:d=1",
                      "-f", "lavfi", "-i", f"sine=f={freq}:r=48000:d=1",
                      "-c:v", "libx264", "-c:a", "aac", str(self.output / name))
            shots.append(dict(kind="video", url="/outputs/" + name, start=0, duration=1))
        red, blue = shots
        sound = "d" * 64
        await run("-f", "lavfi", "-i", "sine=f=1320:r=48000:d=1", str(self.assets / f"{sound}.wav"))
        overlay = dict(kind="audio", url="/api/assets/" + sound, at=1.35, duration=.3)
        clips = [red, dict(blue, transition=dict(type="dissolve", duration=.4)),
                 dict(red, transition=dict(type="wipeleft", duration=.4)),
                 dict(blue, transition=dict(type="wiperight", duration=.4)),
                 dict(self.image_clip, fit="cover", duration=.25),
                 dict(blue, muted=True, duration=.25, transition=dict(type="dissolve", duration=.1))]
        body = dict(self.body, clips=clips, fps=20, audio=[overlay],
                    captions=[cue("title", 1.35, 1.65, "top")], captionImages=[strip((160, 21))])
        target = self.root / "cross.mp4"
        await render._render(render._plan(body, self.root, self.output), {}, target, render.tools())
        info = json.loads(await render._process([probe, "-v", "error", "-of", "json",
            "-show_entries", "stream=duration:format=duration", str(target)], 20))
        self.assertAlmostEqual(float(info["format"]["duration"]), 3.2, delta=.025)
        for stream in info["streams"]:
            self.assertAlmostEqual(float(stream["duration"]), 3.2, delta=.025)
        raw = await run("-i", str(target), "-pix_fmt", "rgb24", "-f", "rawvideo", "-")
        stride = 160 * 96 * 3
        self.assertEqual(len(raw), 64 * stride)

        def rgb(n, x, y=48):
            offset = n * stride + (160 * y + x) * 3
            return raw[offset:offset+3]

        for n in range(64):
            self.assertEqual(min(rgb(n, 8, 8)) > 220, 27 <= n < 33, n)
            for x in range(10, 160, 20):
                if n < 24:
                    amount = max(0, min(1, (n-12)/8))
                elif n < 36:
                    amount = float(x < 160 - (n-24) * 20)
                elif n < 56:
                    amount = float(x < (n-36) * 20)
                else:
                    amount = max(0, min(1, (n-59)/2))
                r, g, b = rgb(n, x)
                self.assertAlmostEqual(r, 255 * (1-amount), delta=13, msg=(n, x))
                self.assertAlmostEqual(b, 255 * amount, delta=13, msg=(n, x))
                self.assertLess(g, 14)
        pcm = await run("-i", str(target), "-ac", "1", "-ar", "8000", "-f", "s16le", "-")
        samples = memoryview(pcm).cast("h")

        def level(t, frequency):
            center = round(t * 8000)
            window = samples[center-200:center+200]
            step = 2 * math.pi * frequency / 8000
            return math.hypot(*(sum(v * trig(i * step) for i, v in enumerate(window))
                                for trig in (math.cos, math.sin)))

        for freq, start, end in [(440, .6, 1), (880, 1.2, 1.6), (440, 1.8, 2.2)]:
            full = level(start-.1, freq)
            incoming = 880 if freq == 440 else 440
            after = level(end+.05, incoming)
            self.assertGreater(full, 100000)
            self.assertGreater(after, 100000)
            for k in range(1, 4):
                self.assertAlmostEqual(level(start+k*.1, freq) / full, 1-k/4, delta=.05)
                self.assertAlmostEqual(level(start+k*.1, incoming) / after, k/4, delta=.05)
            self.assertLess(level(end+.05, freq) / full, .04)
        self.assertGreater(level(1.5, 1320), 100000)
        self.assertLess(level(1.3, 1320), 10000)
        self.assertLess(level(1.7, 1320), 10000)

    async def test_transition_final_frame_and_variable_rate(self):
        try:
            ffmpeg, _ = render.tools()
        except ValueError as exc:
            self.skipTest(str(exc))
        # 10 fps followed by 20 fps. A white flash marks only the last frame.
        name = "d" * 32 + ".mp4"
        await render._process([ffmpeg, "-v", "error", "-f", "lavfi", "-i",
            "color=black:s=160x96:r=20:d=1", "-vf",
            "drawbox=c=white:t=fill:enable='eq(n,19)',select='gte(n,10)+not(mod(n,2))'",
            "-fps_mode", "vfr", "-c:v", "libx264", str(self.output / name)], 20)
        source = dict(kind="video", url="/outputs/" + name)
        clips = [dict(self.image_clip, fit="cover"),
                 dict(source, duration=1, transition=dict(type="dissolve", duration=.2)),
                 dict(self.image_clip, fit="cover", duration=.15),
                 # Just one pure frame remains after this two-frame overlap.
                 dict(source, start=.85, duration=.15, transition=dict(type="wipeleft", duration=.1))]
        plan = render._plan(dict(self.body, fps=20, clips=clips), self.root, self.output)
        target = self.root / "last.mp4"
        await render._render(plan, {}, target, render.tools())
        decoded = await render._process([ffmpeg, "-v", "error", "-i", str(target), "-pix_fmt",
                                         "rgb24", "-f", "rawvideo", "-"], 20)
        stride = 160 * 96 * 3
        self.assertEqual(len(decoded), 30 * stride)
        # Green is zero in both red and black, including the blended frames.
        self.assertEqual([i for i, green in enumerate(decoded[1::stride]) if green > 220], [25, 29])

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
