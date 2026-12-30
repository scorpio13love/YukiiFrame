"""Exercise the actual HTTP queue without CUDA, model files or an external CLI."""
import asyncio
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event
import unittest
from unittest.mock import Mock, patch

from aiohttp.test_utils import TestClient, TestServer
from PIL import Image

import h3_params
from inference_control import GpuWait, h3_budget
from server import create_app, parameters


class Contract(unittest.TestCase):
    def test_budget_reserve_and_profiles(self):
        for free, profile, expected in ((10000, "lean", 4), (9100, "balanced", 6),
                                       (16384, "auto", 7), (6550, "auto", 4),
                                       (5120, "auto", 3), (512, "auto", 1), (None, "auto", 4)):
            self.assertEqual(h3_budget(dict(free_mb=free), profile), expected)
        gpu = dict(total_mb=16384, free_mb=6144, utilization=45)
        self.assertIsNone(GpuWait(5120).sample(gpu))
        self.assertEqual(GpuWait().sample(gpu)["reason"], "memory")

    def test_validation(self):
        base = dict(model_id="h3", h3=True, image=True, prompt="海浪", turbo=True)
        for fields in (dict(prompt=" "), dict(prompt="<lora:test:1>"), dict(steps=6),
                       dict(video_size="1024x576"), dict(segments=2), dict(image_fit="cover"),
                       dict(frames=14), dict(fps=7), dict(turbo=1), dict(noise_aug_strength=0)):
            with self.subTest(fields=fields), self.assertRaises(ValueError):
                parameters(dict(base, **fields), True)
        args = parameters(base, True)
        self.assertEqual((args["width"], args["height"], args["steps"], args["frames"]), (384, 224, 8, 22))
        with self.assertRaises(ValueError):
            h3_params.validate_binding(dict(kind="H3-Video", turbo_available=False), base)
        with self.assertRaises(ValueError):
            h3_params.validate_binding(dict(kind="SVD"), base)


class Queue(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        root = Path(self.enterContext(TemporaryDirectory()))
        self.library = root / "library"
        self.output = root / "outputs"
        self.model = dict(id="h3", kind="H3-Video", name="FL2VA", capability="video",
                          ready=True, turbo_available=True, turbo_path="private", cli="private")
        self.enterContext(patch.dict("os.environ", YUKII_RUNTIME=""))
        self.enterContext(patch("server.scan", return_value=[self.model]))
        self.cuda = self.enterContext(patch("server.cuda_problem", return_value="no torch"))
        self.gpu = self.enterContext(patch("server.gpu_info", return_value=dict(
            total_mb=16384, free_mb=6656, utilization=12)))
        self.image = Mock(loaded_id="base")
        self.video = Mock(loaded_id="svd")
        self.called = Event()
        self.release = Event()
        self.runtime = self.enterContext(patch("providers.h3_video.generate", side_effect=self.generate))
        self.client = await self.open()
        self.addCleanup(self.release.set)
        asset = "a" * 64
        Image.new("RGB", (512, 512)).save(self.library / "assets" / (asset + ".png"))
        self.body = dict(model_id="h3", image="/api/assets/" + asset, h3=True,
                         prompt="海浪", frames=22, turbo=True, steps=8, seed=2352)

    async def open(self):
        app = create_app([], self.output, self.image, self.library, self.video)
        client = TestClient(TestServer(app))
        await client.start_server()
        self.addAsyncCleanup(client.close)
        return client

    def generate(self, model, job, source, progress, target, budget):
        self.called.set()
        while not self.release.wait(.01):
            progress(.25)
        target.write_bytes(b"test clip")

    async def submit(self):
        res = await self.client.post("/api/jobs", json=self.body)
        self.assertEqual(res.status, 202, await res.text())
        return "/api/jobs/" + (await res.json())["id"]

    async def wait(self, url, status):
        async with asyncio.timeout(5):
            while True:
                job = await (await self.client.get(url)).json()
                if job["status"] == status:
                    return job
                self.assertIn(job["status"], ("running", "queued"), job)
                await asyncio.sleep(.01)

    async def test_switch_publish_restart(self):
        models = (await (await self.client.get("/api/models")).json())["models"]
        self.assertEqual(models[0]["provider"], "sd.cpp-h3-video")
        self.assertTrue(models[0]["turbo_available"])
        self.assertNotIn("private", str(models))
        self.cuda.assert_not_called()
        url = await self.submit()
        self.assertTrue(await asyncio.to_thread(self.called.wait, 5))
        self.image.unload.assert_called()
        self.video.unload.assert_called()
        state = await (await self.client.get("/api/inference")).json()
        self.assertEqual(state["active"]["budget_gib"], 5)
        self.assertFalse(list(self.output.glob("*.mp4")))
        self.release.set()
        job = await self.wait(url, "done")
        self.assertEqual(job["frames"], 22)
        self.assertEqual(job["prompt"], "海浪")
        self.assertNotIn("private", str(job))
        self.assertNotIn("budget_gib", job)
        await self.client.close()
        self.client = await self.open()
        restored = await self.wait(url, "done")
        self.assertTrue(restored["turbo"])
        self.assertNotIn("motion_bucket_id", restored)
        self.assertEqual(await (await self.client.get(job["video_url"])).read(), b"test clip")

    async def test_cancellation_cleans_staging(self):
        url = await self.submit()
        self.assertTrue(await asyncio.to_thread(self.called.wait, 5))
        await self.client.post(url + "/cancel", json={})
        await self.wait(url, "cancelled")
        self.assertFalse(list(self.output.glob("*.mp4")))
        self.assertFalse(list(self.output.glob("*.input.png")))

    async def test_no_svd_batch_and_no_silent_fallback(self):
        for suffix in ("/motion", "/sequence", "/batch"):
            res = await self.client.post("/api/jobs" + suffix, json=dict(self.body, count=2))
            self.assertEqual(res.status, 400)
        self.model["turbo_available"] = False
        res = await self.client.post("/api/jobs", json=self.body)
        self.assertEqual(res.status, 400)
        self.runtime.assert_not_called()
