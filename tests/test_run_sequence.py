"""Durable SVD continuations through the runs API, with no GPU or codec."""
import asyncio
from pathlib import Path
import tempfile
from threading import Event
import time
import unittest
from unittest.mock import Mock, patch
import uuid

from aiohttp.test_utils import TestClient, TestServer
from PIL import Image

from server import create_app


SIZE = (64, 36)
SEEDS = (2**31 - 2, 2**31 - 1, 0)
CROP = dict(x=.25, y=.8, zoom=2)


def frame(seed, index):
    # A sharp, single-pixel marker catches altered channels and lossy recovery.
    image = Image.new("RGB", SIZE, (seed % 256, index, 51))
    image.putpixel((index, 13), (20, 231, 88))
    return image


class RunSequenceTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name).resolve()
        self.library = root / "library"
        self.output = root / "outputs"
        self.parts = self.library / "runs"
        self.enterContext(patch.dict("os.environ", YUKII_RUNTIME=""))
        self.enterContext(patch("server.scan", return_value=[
            dict(id="svd", name="test video", capability="video", ready=True)]))
        self.enterContext(patch("server.cuda_problem", return_value=""))
        self.enterContext(patch("server.gpu_info", return_value={}))
        self.enterContext(patch("video_engine.SIZE", SIZE))
        self.enterContext(patch("render.tools", return_value=("ffmpeg", "ffprobe")))
        self.enterContext(patch("render.encode_video", self.encode))
        self.calls, self.movies = [], []
        self.blocked = Event()
        await self.start()

    async def start(self):
        # A fresh engine and Studio each time. Only files can carry frames across.
        video = Mock(generate=self.generate)
        app = create_app([], self.output, engine=Mock(), library=self.library, video=video)
        self.client = TestClient(TestServer(app))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)
        async with asyncio.timeout(5):
            while not (await self.get("/api/models"))["models"][0]["ready"]:
                await asyncio.sleep(.01)

    def generate(self, *, seed, image, progress, **options):
        self.calls.append((seed, image.mode, image.tobytes(), options.get("image_crop")))
        progress(.1)
        if seed == self.hold:
            self.blocked.set()
            # Model step callbacks must interrupt on graceful shutdown.
            for _ in range(500):
                time.sleep(.02)
                progress(.5)
            raise TimeoutError("segment was not interrupted")
        return [frame(seed, i) for i in range(14)]

    def encode(self, ffmpeg, frames, path, fps):
        self.movies.append([im.tobytes() for im in frames])
        path.write_bytes(b"not a decodable video")

    async def get(self, url):
        response = await self.client.get(url)
        self.assertEqual(response.status, 200, await response.text())
        return await response.json()

    async def post(self, url, data=None, status=200):
        response = await self.client.post(url, json=data or {})
        self.assertEqual(response.status, status, await response.text())
        return await response.json()

    async def wait_for(self, status):
        async with asyncio.timeout(5):
            while True:
                run = await self.get(self.url)
                if run["status"] == status:
                    return run
                await asyncio.sleep(.02)

    async def pause_before_last(self, count):
        self.hold = SEEDS[count - 1]
        asset = "a" * 64
        Image.new("RGB", (24, 20), "orange").save(self.library / "assets" / (asset + ".png"))
        doc = dict(schema=2, nodes=[
            dict(id="still", type="asset", asset=dict(kind="image", url="/api/assets/" + asset)),
            dict(id="movie", type="gen", video=True, model="svd", steps=4, seed=SEEDS[0],
                 image_crop=CROP, segments=count, versions=[])],
            edges=[{"from": "still", "to": "movie", "port": "image"}])
        project = await self.post("/api/projects", dict(title="续拍", document=doc), 201)
        body = dict(id=uuid.uuid4().hex, project_id=project["id"], version=project["version"], steps=["movie"])
        self.url = "/api/runs/" + body["id"]
        await self.post("/api/runs", body, 202)
        self.assertTrue(await asyncio.to_thread(self.blocked.wait, 5), self.calls)
        running = await self.get(self.url)
        self.assertEqual((running["status"], running["available"]), ("running", count - 1))
        prefix = running["steps"][0]["results"]
        await asyncio.wait_for(self.client.close(), 5)
        self.hold = None
        await self.start()
        paused = await self.get(self.url)
        self.assertEqual(paused["status"], "paused")
        self.assertEqual(paused["steps"][0]["results"], prefix)
        self.assertEqual([call[0] for call in self.calls], list(SEEDS[:count]))
        self.assertEqual(len(list(self.parts.glob("*.rgb"))), count - 1)
        return prefix

    async def test_restart_resumes_exact_rgb_and_preserves_completed_jobs(self):
        prefix = await self.pause_before_last(3)
        submission = prefix[0]["job"]["submission_id"]
        for index, length in enumerate((14, 13)):
            path = self.parts / f"{submission}.{index}.rgb"
            self.assertEqual(path.read_bytes(), b"".join(self.movies[index][-length:]))
        await self.post(self.url + "/resume")
        done = await self.wait_for("done")
        self.assertEqual(done["available"], 3)
        results = done["steps"][0]["results"]
        self.assertEqual(results[:2], prefix)
        jobs = [r["job"] for r in results]
        self.assertEqual([j["submission_index"] for j in jobs], [0, 1, 2])
        self.assertEqual([j["segments"] for j in jobs], [1, 2, 3])
        self.assertEqual([j["frames"] for j in jobs], [14, 27, 40])
        self.assertEqual([j["segment_seed"] for j in jobs], list(SEEDS))
        self.assertEqual({j["submission_id"] for j in jobs}, {submission})
        self.assertEqual({j["seed"] for j in jobs}, {SEEDS[0]})
        self.assertEqual([c[0] for c in self.calls], [*SEEDS, SEEDS[-1]])
        self.assertEqual([c[3] for c in self.calls], [CROP, None, None, None])
        self.assertEqual(self.calls[-1][1:3], ("RGB", frame(SEEDS[1], 13).tobytes()))
        expected = [frame(seed, i).tobytes() for n, seed in enumerate(SEEDS) for i in range(int(n > 0), 14)]
        self.assertEqual(self.movies, [expected[:14], expected[:27], expected])
        await self.client.close()
        self.assertFalse(list(self.parts.glob("*.rgb")))
        await self.start()
        self.assertEqual((await self.get(self.url))["steps"][0]["results"], results)

    async def test_cancel_paused_run_removes_checkpoint_but_keeps_take(self):
        prefix = await self.pause_before_last(2)
        cancelled = await self.post(self.url + "/cancel")
        self.assertEqual(cancelled["status"], "cancelled")
        self.assertEqual(cancelled["steps"][0]["results"], prefix)
        self.assertFalse(list(self.parts.glob("*.rgb")))
        await self.post(self.url + "/resume", status=409)
        self.assertEqual(len(self.calls), 2)

    async def test_missing_checkpoint_fails_without_regenerating_or_decoding(self):
        prefix = await self.pause_before_last(2)
        part, = self.parts.glob("*.rgb")
        part.unlink()
        with self.assertLogs("yukii.runs", level="ERROR"):
            await self.post(self.url + "/resume")
            failed = await self.wait_for("failed")
        self.assertIn("续拍帧缺失", failed["error"])
        self.assertEqual(failed["steps"][0]["results"], prefix)
        self.assertEqual(len(self.calls), 2)
