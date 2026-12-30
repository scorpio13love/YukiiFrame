"""Decode short H.264 exports to verify picture-in-picture compositing."""
import base64
import io
from pathlib import Path
import tempfile
import unittest

from PIL import Image

import render


class LayerTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.output = self.root / "outputs"
        self.output.mkdir()
        self.base = self.png("a", Image.new("RGB", (160, 96), "black"))
        self.still = self.png("b", Image.new("RGB", (64, 64), "white"))
        self.clip = dict(id="main", kind="image", url=self.base, duration=1)
        self.body = dict(width=160, height=96, fps=20, clips=[self.clip])
        self.movie = self.root / "movie.mp4"
        self.layer = dict(id="top", kind="image", url=self.still, start=0, duration=.5, at=.2,
                          x=1, y=0, scale=.5, opacity=1)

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

    async def frames(self, layers, **changes):
        body = dict(self.body, overlays=layers, **changes)
        plan = render._plan(body, self.root, self.output)
        await render._render(plan, {}, self.movie, self.tools())
        raw = await self.ffmpeg("-i", str(self.movie), "-f", "rawvideo", "-pix_fmt", "rgb24", "-")
        stride = 160 * 96 * 3
        return [Image.frombytes("RGB", (160, 96), raw[i:i+stride]) for i in range(0, len(raw), stride)]

    def color(self, image, xy, expected, delta=12):
        for actual, want in zip(image.getpixel(xy), expected):
            self.assertAlmostEqual(actual, want, delta=delta, msg=(xy, image.getpixel(xy), expected))

    def test_invalid_layer_sources(self):
        for changes in [dict(kind="video"), dict(url="https://example.org/a.png"),
                        dict(url="/outputs/../x.png"), dict(opacity=1.5), dict(at=-1)]:
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                render._plan(dict(self.body, overlays=[dict(self.layer, **changes)]), self.root, self.output)
        with self.assertRaises(FileNotFoundError):
            missing = dict(self.layer, url="/outputs/" + "f"*32 + ".png")
            render._plan(dict(self.body, overlays=[missing]), self.root, self.output)

    async def test_png_alpha_position_order_and_exclusive_stop(self):
        png = Image.new("RGBA", (48, 48), (255, 0, 0, 128))
        png.paste((0, 0, 0, 0), (0, 0, 24, 48))
        top = dict(self.layer, url=self.png("c", png), opacity=.5, at=.125, duration=.375)
        lower = dict(self.layer, id="bottom", at=.05, duration=.65)
        frames = await self.frames([lower, top])
        self.assertEqual(len(frames), 20)
        for i, image in enumerate(frames):
            # A square fits inside 80x48 at x=112, y=0 without letterboxing.
            self.color(image, (103, 24), (0, 0, 0))
            self.color(image, (144, 55), (0, 0, 0))
            white = (255,)*3 if 1 <= i < 14 else (0,)*3
            self.color(image, (120, 24), white)
            self.color(image, (148, 24), (255, 191, 191) if 3 <= i < 10 else white)

    async def test_fractional_fades_and_offscreen_tail(self):
        layer = dict(self.layer, x=.25, y=.75, opacity=.8, at=.075, duration=.75, fadeIn=.25, fadeOut=.2)
        end = dict(self.layer, id="end", at=.95, duration=4)
        later = dict(self.layer, id="later", at=2)
        frames = await self.frames([layer, end, later])
        self.assertEqual(len(frames), 20)
        for i, image in enumerate(frames):
            seconds = i / 20 - .075
            opacity = .8 * max(0, min(1, seconds/.25, (.75-seconds)/.2))
            self.color(image, (52, 60), (255*opacity,)*3, delta=7)
            self.color(image, (132, 24), (255,)*3 if i == 19 else (0,)*3)

    async def test_rational_frame_edges_and_twelve_layers(self):
        layers = [dict(self.layer, id=str(n), opacity=0, duration=1) for n in range(11)]
        layers.append(dict(self.layer, at=1/3, duration=1/3))
        frames = await self.frames(layers, fps=24)
        self.assertEqual(len(frames), 24)
        for i, image in enumerate(frames):
            self.color(image, (128, 16), (255,)*3 if 8 <= i < 16 else (0,)*3)

    async def test_video_track_audio_mute_hidden_and_primary_clock(self):
        source = "c"*32 + ".mp4"
        await self.ffmpeg("-f", "lavfi", "-i", "color=red:s=160x96:r=20:d=1",
                          "-f", "lavfi", "-i", "sine=f=420:r=48000:d=1",
                          "-c:v", "libx264", "-c:a", "aac", str(self.output / source))
        url = "/outputs/" + source
        overlay = dict(self.layer, url=url, kind="video", track=0, start=.2, at=.25, duration=.5)
        main = dict(self.clip, kind="video", url=url)
        async def volume():
            pcm = await self.ffmpeg("-i", str(self.movie), "-ac", "1", "-ar", "8000", "-f", "s16le", "-")
            sound = memoryview(pcm).cast("h")
            return [max(map(abs, sound[a:b])) for a,b in ((320,1200),(2800,5200),(6600,7450))]
        for track in ({"muted": True}, {"muted": False}, {"muted": False, "hidden": True}):
            frames = await self.frames([overlay], videoTracks=[track])
            self.color(frames[8], (120, 28), (0,0,0) if track.get("hidden") else (255,0,0))
            before, mid, after = await volume()
            self.assertLess(max(before, after), 50)
            if track["muted"] or track.get("hidden"):
                self.assertLess(mid, 50)
            else:
                self.assertGreater(mid, 1000)
        await self.frames([], clips=[main], mainMuted=True)
        self.assertLess(max(await volume()), 50)
        await self.frames([], clips=[main], mainMuted=False)
        self.assertGreater(min(await volume()), 1000)

    async def test_main_audio_and_sound_track_unchanged(self):
        source, sound = "c"*32 + ".mp4", "d"*64
        assets = self.root / "assets"
        assets.mkdir()
        await self.ffmpeg("-f", "lavfi", "-i", "color=red:s=160x96:r=20:d=1",
                          "-f", "lavfi", "-i", "sine=f=420:r=48000:d=1",
                          "-c:v", "libx264", "-c:a", "aac", str(self.output / source))
        await self.ffmpeg("-f", "lavfi", "-i", "sine=f=920:r=48000:d=0.4", str(assets / (sound + ".wav")))
        main = dict(self.clip, kind="video", url="/outputs/" + source)
        audio = dict(kind="audio", url="/api/assets/" + sound, at=.2, duration=.4)
        async def mix(layers):
            await self.frames(layers, clips=[main], audio=[audio])
            return await self.ffmpeg("-i", str(self.movie), "-ac", "1", "-ar", "8000", "-f", "s16le", "-")
        original = await mix([])
        self.assertGreater(max(memoryview(original).cast("h")), 1000)
        actual = await mix([dict(self.layer, kind="video", url=main["url"], start=.4)])
        self.assertEqual(actual, original)

    async def test_video_trim_frame_sampling_and_no_layer_sound(self):
        name = "d"*32 + ".mp4"
        await self.ffmpeg("-f", "lavfi", "-i", "color=red:s=96x48:r=10:d=1,"
                          "drawbox=c=blue:t=fill:enable='gte(t,0.3)'",
                          "-f", "lavfi", "-i", "sine=f=840:r=48000:d=1",
                          "-c:v", "libx264", "-c:a", "aac", str(self.output / name))
        video = dict(self.layer, url="/outputs/"+name, kind="video", start=.135, at=.075,
                     sourceDuration=1, x=.5, y=1)
        frames = await self.frames([video])
        self.assertEqual(len(frames), 20)
        for i, image in enumerate(frames):
            # At .20s the source clock is .26; at .25s it has reached .31.
            expected = (0, 0, 0)
            if 2 <= i < 12:
                expected = (255, 0, 0) if i < 5 else (0, 0, 255)
            self.color(image, (80, 76), expected)
            self.color(image, (80, 47), (0, 0, 0))
        pcm = await self.ffmpeg("-i", str(self.movie), "-ac", "1", "-ar", "8000", "-f", "s16le", "-")
        self.assertLess(max(memoryview(pcm).cast("h")), 50)
        with self.assertRaisesRegex(ValueError, "入点"):
            await self.frames([dict(video, start=2, sourceDuration=3)])

    async def test_transition_and_camera_below_layer_and_caption_above(self):
        video = dict(self.clip, duration=.6, fit="cover",
                     camera=[dict(t=0, x=0, y=0, zoom=1), dict(t=1, x=1, y=1, zoom=2)])
        second = dict(self.clip, id="next", duration=.6, url=self.still,
                      transition=dict(type="dissolve", duration=.2))
        layer = dict(self.layer, url=self.png("c", Image.new("RGB", (48, 48), "red")))
        buf = io.BytesIO()
        Image.new("RGBA", (160, 21), "lime").save(buf, format="PNG")
        caption = dict(id="title", start=.5, end=.6, position="top", text="标题", style="plain")
        frames = await self.frames([layer], clips=[video, second], captions=[caption],
                                   captionImages=[render.CAPTION_URI + base64.b64encode(buf.getvalue()).decode()])
        self.assertEqual(len(frames), 20)
        for i in range(8, 13):
            self.color(frames[i], (80, 40), ((i-8)*255/4,)*3)
            self.color(frames[i], (140, 32), (255, 0, 0))
            self.color(frames[i], (140, 8), (0, 255, 0) if 10 <= i < 12 else (255, 0, 0))
