"""Compare replacement shots on the full, work-area and single-frame clocks."""
import base64
import io
from pathlib import Path
import tempfile
import unittest

from PIL import Image

import render


class CutawayTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.output = self.root / "outputs"
        self.output.mkdir()
        self.movie = self.root / "result.mp4"
        base = self.png("a", Image.new("RGB", (160, 96), "red"))
        still = self.png("b", Image.new("RGB", (64, 96), "blue"))
        self.main = dict(id="base", kind="image", url=base, duration=1)
        self.body = dict(width=160, height=96, fps=20, clips=[self.main])
        self.shot = dict(id="shot", kind="image", url=still, at=.16, duration=.51)

    def png(self, key, image):
        name = key * 32 + ".png"
        image.save(self.output / name)
        return "/outputs/" + name

    async def test_adjacent_replacements_share_a_half_frame_after_rate_change(self):
        left = dict(self.shot, at=2/60, duration=3/60)
        right = dict(left, at=5/60, id="right", url=self.main["url"])
        for shots in ([left, right], [right, left]):
            self.assertEqual(render._cutaway_frames(left, shots, 30), (1, 2))
            self.assertEqual(render._cutaway_frames(right, shots, 30), (2, 4))
            result = await self.decode(dict(self.body, fps=30, cutaways=shots), index=2)
            self.assertGreater(result.getpixel((10, 10))[0], 245)

    def tools(self):
        try:
            return render.tools()
        except ValueError as exc:
            self.skipTest(str(exc))

    async def ffmpeg(self, *args):
        return await render._process([self.tools()[0], "-v", "error", *args], 20)

    async def decode(self, body, index=None):
        plan = render._plan(body, self.root, self.output)
        if index is not None:
            png = await render._render(plan, None, self.movie, self.tools(), index=index)
            with Image.open(io.BytesIO(png)) as image:
                return image.convert("RGB")
        await render._render(plan, {}, self.movie, self.tools())
        raw = await self.ffmpeg("-i", str(self.movie), "-pix_fmt", "rgb24", "-f", "rawvideo", "-")
        stride = 160 * 96 * 3
        return [Image.frombytes("RGB", (160, 96), raw[i:i+stride]) for i in range(0, len(raw), stride)]

    def check_pixel(self, image, expected, xy=(80, 48), delta=10):
        for channel, value in zip(image.getpixel(xy), expected):
            self.assertAlmostEqual(channel, value, delta=delta, msg=(xy, image.getpixel(xy), expected))

    def test_invalid_source_or_wrong_kind(self):
        for shot in (dict(self.shot, url="https://example.com/input.png"),
                     dict(self.shot, kind="video", sourceDuration=1), dict(self.shot, fit="blur")):
            with self.subTest(shot=shot), self.assertRaises(ValueError):
                render._plan(dict(self.body, cutaways=[shot]), self.root, self.output)
        missing = dict(self.shot, url="/outputs/"+"f"*32+".png")
        with self.assertRaises(FileNotFoundError):
            render._plan(dict(self.body, cutaways=[missing]), self.root, self.output)

    async def test_cover_contain_touching_edges_hidden_and_truncated_tail(self):
        missing = "/outputs/" + "f"*32 + ".png"
        shots = [dict(self.shot, id="beyond", at=2, url=missing),
                 dict(self.shot, id="end", at=.67, duration=.8, fit="contain"),
                 dict(self.shot, id="off", at=0, duration=.12, disabled=True, url=missing),
                 self.shot]
        body = dict(self.body, cutaways=shots)
        frames = await self.decode(body)
        self.assertEqual(len(frames), 20)
        for n, image in enumerate(frames):
            self.check_pixel(image, (255, 0, 0) if n < 3 else (0, 0, 255))
            side = (255, 0, 0) if n < 3 else (0, 0, 255) if n < 13 else (0, 0, 0)
            self.check_pixel(image, side, (8, 48))
        for n in (2, 3, 13, 19):
            self.check_pixel(await self.decode(body, n), frames[n].getpixel((8, 48)), (8, 48))

    async def test_overlapping_fades_reveal_main_transition_below_pip_and_captions(self):
        next_clip = dict(self.main, id="second", duration=.6, transition=dict(type="dissolve", duration=.2),
                         url=self.png("c", Image.new("RGB", (160, 96), "lime")))
        pip = dict(id="pip", kind="image", url=self.png("d", Image.new("RGB", (48, 48), "white")),
                   opacity=1, at=.25, duration=.5, x=1, y=0, scale=.5)
        cue = dict(id="title", text="标题", start=.45, end=.55, position="top", style="plain")
        strip = io.BytesIO()
        Image.new("RGBA", (160, 21), "yellow").save(strip, "PNG")
        shot = dict(self.shot, at=.27, duration=.5, fadeIn=.4, fadeOut=.35)
        body = dict(self.body, clips=[dict(self.main, duration=.6), next_clip], cutaways=[shot],
                    overlays=[pip], captions=[cue],
                    captionImages=[render.CAPTION_URI + base64.b64encode(strip.getvalue()).decode()])
        frames = await self.decode(body)
        self.assertEqual(len(frames), 20)
        for i in range(5, 15):
            green = max(0, min(1, (i-8)/4))
            t = (i-5)/20
            alpha = min(1, t/.4, (.5-t)/.35)
            want = (255*(1-green)*(1-alpha), 255*green*(1-alpha), 255*alpha)
            self.check_pixel(frames[i], want)
            self.check_pixel(frames[i], (255, 255, 255), (140, 36))
            self.check_pixel(frames[i], (255, 255, 0 if 9 <= i < 11 else 255), (140, 8))
            if i in (6, 10, 14):
                self.check_pixel(await self.decode(body, i), want)

    async def test_last_frame_at_sixty_fps(self):
        shot = dict(self.shot, at=59/60, duration=1/60)
        body = dict(self.body, fps=60, cutaways=[shot])
        frames = await self.decode(body)
        self.assertEqual(len(frames), 60)
        self.check_pixel(frames[58], (255, 0, 0))
        self.check_pixel(frames[59], (0, 0, 255))
        self.check_pixel(await self.decode(body, 59), (0, 0, 255))
        only, = await self.decode(dict(body, workArea=dict(first=59, end=60)))
        self.check_pixel(only, (0, 0, 255))

    async def test_transparent_png_flattens_to_black_only_on_replacement_track(self):
        # The hidden green pixels must not leak through when dropping alpha.
        image = Image.new("RGBA", (160, 96), (0, 255, 0, 0))
        image.paste((0, 0, 255, 128), (48, 0, 112, 96))
        image.paste((255, 255, 255, 255), (112, 0, 160, 96))
        url = self.png("d", image)
        shot = dict(self.shot, url=url, at=0, duration=.5, fadeIn=.2)
        pip = dict(id="pip", kind="image", url=url, at=.5, duration=.5,
                   x=.5, y=.5, scale=1, opacity=1)
        body = dict(self.body, cutaways=[shot], overlays=[pip])
        frames = await self.decode(body)
        # Halfway through the fade, mix the entire black-backed image with red.
        self.check_pixel(frames[2], (128, 0, 0), (20, 48))
        self.check_pixel(frames[2], (128, 0, 64))
        only, = await self.decode(dict(body, workArea=dict(first=6, end=7)))
        contain = dict(body, cutaways=[dict(shot, fit="contain")])
        for frame in (frames[6], only, await self.decode(contain, 6)):
            self.check_pixel(frame, (0, 0, 0), (20, 48))
            self.check_pixel(frame, (0, 0, 128))
            self.check_pixel(frame, (255, 255, 255), (136, 48))
        # The very same PNG used as picture-in-picture keeps its native alpha.
        self.check_pixel(frames[12], (255, 0, 0), (20, 48))
        self.check_pixel(frames[12], (127, 0, 128))

    async def test_video_sampling_matches_source_for_png_work_area_and_full_movie(self):
        name = "c"*32 + ".mp4"
        await self.ffmpeg("-f", "lavfi", "-i",
                          "nullsrc=s=160x96:r=10:d=4,geq=lum='32+90*mod(N,3)':cb=128:cr=128",
                          "-c:v", "libx264", "-crf", "0", str(self.output/name))
        for speed, start in ((.25, 1.35), (1.5, .1), (4, .125)):
            shot = dict(self.shot, kind="video", url="/outputs/"+name, at=.171, start=start,
                        duration=.51, speed=speed, sourceDuration=4)
            body = dict(self.body, cutaways=[shot])
            frames = await self.decode(body)
            area = await self.decode(dict(body, workArea=dict(first=4, end=14)))
            self.assertEqual((len(frames), len(area)), (20, 10))
            for n in range(3, 14):
                with self.subTest(n=n, speed=speed):
                    source_frame = int((start + (n-3)/20 * speed) * 10 + 1e-8)
                    want = ((16+90*(source_frame%3))*255/219,)*3
                    self.check_pixel(frames[n], want)
                    if n >= 4:
                        self.check_pixel(area[n-4], want)
                    if n in (3, 7, 13):
                        self.check_pixel(await self.decode(body, n), want)
            self.check_pixel(frames[14], (255, 0, 0))

    async def test_replacement_never_changes_main_or_mixed_sound(self):
        main, shot = "c"*32 + ".mp4", "d"*32 + ".mp4"
        for name, freq in ((main, 420), (shot, 1020)):
            await self.ffmpeg("-f", "lavfi", "-i", "color=red:s=160x96:r=20:d=1",
                              "-f", "lavfi", "-i", f"sine=f={freq}:r=48000:d=1",
                              "-c:v", "libx264", "-c:a", "aac", str(self.output/name))
        assets = self.root / "assets"
        assets.mkdir()
        audio = "e"*64
        await self.ffmpeg("-f", "lavfi", "-i", "sine=f=660:r=48000:d=1", str(assets/(audio+".wav")))
        body = dict(self.body, clips=[dict(self.main, kind="video", url="/outputs/"+main)],
                    audio=[dict(id="bed", kind="audio", url="/api/assets/"+audio, at=.2, duration=.6)])
        async def sound(seq):
            await self.decode(seq)
            return await self.ffmpeg("-i", str(self.movie), "-ac", "1", "-ar", "8000", "-f", "s16le", "-")
        original = await sound(body)
        self.assertGreater(max(memoryview(original).cast("h")), 1000)
        replacement = dict(self.shot, kind="video", url="/outputs/"+shot, sourceDuration=1, speed=.5)
        self.assertEqual(await sound(dict(body, cutaways=[replacement])), original)
