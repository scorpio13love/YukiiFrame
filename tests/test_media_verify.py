import asyncio
import hashlib
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
import wave

from PIL import Image

import media_verify as audit
import render


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


class VerificationTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.png = self.root / "photo.png"
        Image.new("RGB", (32, 24), "orange").save(self.png)
        self.video = self.root / "clip.mp4"
        self.audio = self.root / "sound.wav"

    async def make(self, path, *args):
        try:
            ffmpeg = render.tools()[0]
        except ValueError as exc:
            self.skipTest(str(exc))
        await asyncio.to_thread(subprocess.run, [
            ffmpeg, "-nostdin", "-v", "error", *args, "-threads", "1", str(path),
        ], check=True, timeout=20, creationflags=render.FLAGS)

    async def test_digest_precedes_decode_and_detects_late_changes(self):
        self.assertEqual(await audit.verify(self.png, "image", digest(self.png)), "verified")
        self.assertEqual(await audit.verify(self.png, "image", None), "decoded")
        self.video.write_bytes(b"x" * (2**20 + 5))
        original = digest(self.video)
        with self.video.open("r+b") as stream:
            stream.seek(-1, 2)
            stream.write(b"y")
        with patch.object(render, "tools", side_effect=AssertionError("should not decode")):
            self.assertEqual(await audit.verify(self.video, "video", original), "changed")
            self.video.write_bytes(b"")
            self.assertEqual(await audit.verify(self.video, "video", original), "changed")
            self.assertEqual(await audit.verify(self.video, "video", None), "broken")

    async def test_image_checks_pixels_and_animation_tail(self):
        with patch.object(audit, "MAX_PIXELS", 100):
            self.assertEqual(await audit.verify(self.png, "image", None), "unsupported")
        self.png.write_bytes(self.png.read_bytes()[:-16])
        self.assertEqual(await audit.verify(self.png, "image", digest(self.png)), "broken")
        gif = self.root / "animation.gif"
        first, last = [Image.new("RGB", (80, 56), c) for c in ("red", "blue")]
        first.save(gif, save_all=True, append_images=[last], duration=100)
        self.assertEqual(await audit.verify(gif, "image", None), "decoded")
        with patch.object(audit, "MAX_FRAMES", 1):
            self.assertEqual(await audit.verify(gif, "image", None), "unsupported")
        gif.write_bytes(gif.read_bytes()[:-32])
        with Image.open(gif) as image:
            image.load()  # A thumbnail of the first frame still works.
        self.assertEqual(await audit.verify(gif, "image", digest(gif)), "broken")

    async def test_file_disappeared_or_replaced(self):
        with self.assertRaises(OSError):
            await audit.verify(self.video, "video", None)
        with self.assertRaises(OSError):
            await audit.verify(self.root, "image", None)

        def replace(path, stop):
            path.write_bytes(b"new")
            return "decoded"

        with patch.object(audit, "_image", replace), self.assertRaises(OSError):
            await audit.verify(self.png, "image", digest(self.png))

    async def test_missing_tools_or_decoder(self):
        with patch.object(audit.features, "check", return_value=False):
            self.assertEqual(await audit.verify(self.png, "image", digest(self.png)), "unsupported")
        with patch.object(render, "tools", side_effect=ValueError):
            self.assertEqual(await audit.verify(self.png, "video", None), "unsupported")
        with patch.object(render, "tools", return_value=(str(self.root / "missing"), "probe")):
            self.assertEqual(await audit.verify(self.png, "audio", None), "unsupported")

    async def test_real_video_with_audio_late_corruption(self):
        await self.make(self.video, "-f", "lavfi", "-i", "testsrc2=size=128x72:rate=12:duration=2",
                        "-f", "lavfi", "-i", "sine=duration=2", "-c:v", "libx264", "-c:a", "aac",
                        "-movflags", "+faststart")
        original = digest(self.video)
        self.assertEqual(await audit.verify(self.video, "video", original), "verified")
        with self.video.open("r+b") as stream:
            stream.truncate(self.video.stat().st_size * 9 // 10)
        self.assertEqual(await audit.verify(self.video, "video", original), "changed")
        self.assertEqual(await audit.verify(self.video, "video", None), "broken")
        self.assertEqual(await audit.verify(self.video, "video", digest(self.video)), "broken")

    async def test_real_silent_movie_audio_and_fake_media(self):
        await self.make(self.video, "-f", "lavfi", "-i", "color=s=64x36:r=7:d=2", "-c:v", "libx264")
        self.assertEqual(await audit.verify(self.video, "video", None), "decoded")
        self.assertEqual(await audit.verify(self.video, "audio", None), "broken")
        await self.make(self.audio, "-f", "lavfi", "-i", "sine=duration=1", "-c:a", "pcm_s16le")
        self.assertEqual(await audit.verify(self.audio, "audio", digest(self.audio)), "verified")
        self.assertEqual(await audit.verify(self.audio, "video", None), "broken")
        self.audio.write_bytes(self.audio.read_bytes()[:-4096])
        self.assertEqual(await audit.verify(self.audio, "audio", None), "broken")
        with wave.open(str(self.audio), "wb") as empty:
            empty.setparams((1, 2, 44100, 0, "NONE", "none"))
        self.assertEqual(await audit.verify(self.audio, "audio", digest(self.audio)), "broken")
        self.video.write_bytes(b"\0\0\0\x14ftypisom\0\0\0\x01isom")
        self.assertEqual(await audit.verify(self.video, "video", digest(self.video)), "broken")
        self.assertEqual(await audit.verify(self.png, "video", None), "broken")

    async def test_timeout_and_cancel_reap_decoder_and_restrict_input(self):
        started = asyncio.Event()
        children = []
        spawn = asyncio.create_subprocess_exec

        async def block(*args, **kwargs):
            self.assertIn("-xerror", args)
            self.assertIn("empty_output_stream", args)
            self.assertEqual(args[args.index("-protocol_whitelist") + 1], "file")
            self.assertNotIn("image2", args[args.index("-format_whitelist") + 1])
            self.assertIn("0:a?", args)
            self.assertIn("0:V", args)
            child = await spawn(sys.executable, "-c", "import time; time.sleep(15)", **kwargs)
            children.append(child)
            started.set()
            return child

        with patch.object(render, "tools", return_value=("ffmpeg", "ffprobe")), \
                patch("asyncio.create_subprocess_exec", side_effect=block):
            with patch.object(audit, "TIMEOUT", .5):
                self.assertEqual(await audit.verify(self.png, "video", None), "timeout")
            self.assertIsNotNone(children[0].returncode)
            started.clear()
            task = asyncio.create_task(audit.verify(self.png, "video", None))
            await asyncio.wait_for(started.wait(), 4)
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
            self.assertIsNotNone(children[1].returncode)
