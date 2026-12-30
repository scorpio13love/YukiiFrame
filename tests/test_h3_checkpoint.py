"""Exercise H3 recovery with real MJPEG/PCM parts and a stand-in sampler."""
import asyncio
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from PIL import Image

from engine import GenerationCancelled
import h3_checkpoint
import h3_video
from inference_control import Activity
import render


class CheckpointTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.cache = self.root / "checkpoints"
        self.work = self.root / "stage"
        self.work.mkdir()
        self.source = Image.new("RGB", (384, 224), "red")
        self.end = Image.new("RGB", (384, 224), "blue")
        self.source.save(self.work / "first.png")
        self.end.save(self.work / "last.png")
        self.weights = self.root / "base"
        self.weights.write_bytes(b"first")
        self.model = dict(id="base", h3_checkpoint_dir=self.cache, cli=str(self.weights),
                          parts={k: str(self.weights) for k in h3_video._PARTS})
        self.job = dict(seed=99, prompt="private text", segments=3, frames=13, segment_frames=5,
                        steps=2, turbo=False, width=384, height=224, fps=24)
        self.out = self.root / "out.mp4"
        self.calls = []
        self.interrupt = None

    def fixtures(self):
        try:
            ffmpeg, self.probe = render.tools()
        except ValueError:
            self.skipTest("FFmpeg required")
        self.fixture = self.root / "clip.avi"
        subprocess.run([ffmpeg, "-v", "error", "-f", "lavfi", "-i",
                        "color=c=green:size=384x224:rate=24:d=0.2",
                        "-f", "lavfi", "-i", "anullsrc=r=32000:cl=stereo:d=0.20833",
                        "-c:v", "mjpeg", "-threads", "1", "-c:a", "pcm_s16le",
                        str(self.fixture)], check=True, timeout=30)
        self.enterContext(patch.object(h3_video, "_run", side_effect=self.sample))

    def sample(self, work, cmd, segment, progress, *, index, segments):
        self.calls.append(index)
        self.assertEqual(segment["seed"], 99 + index)
        self.assertEqual("--end-img" in cmd, index == 2 and self.end is not None)
        self.assertEqual("-i" in cmd, index > 0 or self.source is not None)
        self.assertEqual((work / "first.png").exists(), "-i" in cmd)
        if index:
            with Image.open(work / "first.png") as image:
                self.assertGreater(image.getpixel((0, 0))[1], 100)
        if self.interrupt == index:
            (work / "clip.avi").write_bytes(b"partial")
            raise GenerationCancelled()
        shutil.copyfile(self.fixture, work / "clip.avi")

    def generate(self, progress=lambda _: None, **extra):
        self.calls.clear()
        h3_video.generate(dict(self.model, **extra), self.job.copy(), self.source,
                          progress, self.out, 5, end_image=self.end)

    def test_text_only_resumes_using_previous_segment_not_a_fake_reference(self):
        self.fixtures()
        self.source = self.end = None
        self.interrupt = 1
        with self.assertRaises(GenerationCancelled):
            self.generate()
        self.assertEqual(self.calls, [0, 1])
        self.interrupt = None
        self.generate()
        self.assertEqual(self.calls, [1, 2])
        self.assertTrue(self.out.is_file())
        self.assertEqual(list(self.cache.iterdir()), [])

    def test_cancel_restart_and_publish(self):
        self.fixtures()
        self.interrupt = 1
        with self.assertRaises(GenerationCancelled):
            self.generate()
        self.assertEqual(self.calls, [0, 1])
        self.assertFalse(self.out.exists())
        self.assertEqual(len(list(self.cache.iterdir())), 1)
        self.interrupt = None
        ticks, commit = [], []
        self.generate(ticks.append, h3_commit=commit)
        self.assertEqual(self.calls, [1, 2])
        self.assertEqual(ticks[1], 1 / 3)
        self.assertEqual(ticks, sorted(ticks))
        self.assertEqual(len(list(self.cache.iterdir())), 3)
        self.assertEqual(len(commit), 1)
        first_result = self.out.read_bytes()
        # Simulate death between staging and the server's final publish.
        self.out.unlink()
        self.generate()
        self.assertEqual(self.calls, [])
        self.assertEqual(first_result, self.out.read_bytes())
        self.assertEqual(list(self.cache.iterdir()), [])

    def test_corrupted_middle_after_encode_failure(self):
        self.fixtures()
        with patch.object(h3_video, "_encode", side_effect=RuntimeError), self.assertRaises(RuntimeError):
            self.generate()
        self.assertEqual(len(list(self.cache.iterdir())), 3)
        next(self.cache.glob("*-1-*.avi")).write_bytes(b"truncated")
        self.generate()
        self.assertEqual(self.calls, [1, 2])
        self.assertEqual(list(self.cache.iterdir()), [])

    def test_invalid_media_and_failed_checkpoint_write(self):
        self.fixtures()
        cache = h3_checkpoint.Checkpoints(self.model, self.job, self.work)
        with self.assertRaisesRegex(RuntimeError, "校验失败"):
            cache.save(self.fixture, 0, self.probe, 22, (384, 224))
        with patch("os.fsync", side_effect=OSError), self.assertRaisesRegex(RuntimeError, "保存"):
            cache.save(self.fixture, 0, self.probe, 5, (384, 224))
        self.assertEqual(list(self.cache.iterdir()), [])

    def test_recipe_and_cleanup(self):
        def key(**options):
            return h3_checkpoint.Checkpoints(self.model, dict(self.job, **options), self.work).key
        original = key()
        self.assertEqual(original, key(id="new-job"))
        for options in (dict(seed=100), dict(steps=3), dict(prompt="modified"), dict(segments=4),
                        dict(width=224), dict(image_crop=dict(x=0)), dict(end_image_crop=dict(y=1))):
            self.assertNotEqual(key(**options), original)
        self.end.save(self.work / "first.png")
        self.assertNotEqual(key(), original)
        self.source.save(self.work / "first.png")
        (self.work / "last.png").unlink()
        self.assertNotEqual(key(), original)
        self.end.save(self.work / "last.png")
        self.assertEqual(key(), original)
        self.weights.write_bytes(b"updated")
        self.assertNotEqual(key(), original)
        sentinel = self.cache / "unrelated"
        sentinel.touch()
        (self.cache / "h3-aaa_b111.tmp").touch()
        expired = self.cache / (original + "-0-" + "a"*64 + ".avi")
        expired.touch()
        os.utime(expired, (1, 1))
        key()
        self.assertEqual(list(self.cache.iterdir()), [sentinel])


class LiveActivityTests(unittest.IsolatedAsyncioTestCase):
    async def test_checkpoint_counts_on_job(self):
        job = dict(steps=2, h3=True, segments=3)
        activity = Activity(job, lambda: None)
        await asyncio.to_thread(activity.h3_checkpoint, 2, 1)
        self.assertEqual((job["h3_completed"], job["h3_resumed"]), (2, 1))
