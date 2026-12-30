"""Exercise the serial worker against scripted device samples, without CUDA or FFmpeg."""
import asyncio
from collections import deque
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event
import unittest
from unittest.mock import Mock, patch
from uuid import uuid4

from aiohttp.test_utils import TestClient, TestServer
from PIL import Image

from inference_control import GpuWait
from server import create_app


BUSY = dict(name="GPU", total_mb=16384, free_mb=12000, utilization=98)
CLEAR = dict(BUSY, free_mb=13000, utilization=18)
PREFS = dict(profile="auto", idle_minutes=5)
INFERENCE = "/api/inference"
JOBS = "/api/jobs"
SIZE = (64, 36)


class DeviceSampleTest(unittest.TestCase):
    def test_memory_only_wait_does_not_require_low_utilization(self):
        gate = GpuWait()
        self.assertEqual(gate.sample(dict(CLEAR, free_mb=6000))["reason"], "memory")
        self.assertEqual(gate.sample(dict(CLEAR, utilization=80))["reason"], "recovering")
        self.assertIsNone(gate.sample(dict(CLEAR, utilization=80)))

    def test_missing_required_measurement_is_not_a_clear_sample(self):
        gate = GpuWait()
        self.assertEqual(gate.sample(BUSY)["reason"], "busy")
        self.assertEqual(gate.sample(CLEAR)["clear_samples"], 1)
        partial = dict(CLEAR, utilization=None)
        checking = gate.sample(partial)
        self.assertEqual((checking["reason"], checking["clear_samples"]), ("checking", 0))
        self.assertEqual(gate.sample(CLEAR)["reason"], "recovering")
        self.assertIsNone(gate.sample(CLEAR))

    def test_partial_monitoring_still_protects_available_metric(self):
        self.assertEqual(GpuWait().sample({"utilization": 85})["reason"], "busy")
        self.assertEqual(GpuWait().sample(dict(total_mb=4096, free_mb=3276))["reason"], "memory")
        self.assertIsNone(GpuWait().sample(dict(total_mb=4096, free_mb=3277)))
        self.assertIsNone(GpuWait().sample(dict(total_mb=4096, free_mb=False, utilization=101)))


class GPUWaitTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.library = self.root / "library"
        self.output = self.root / "outputs"
        self.device = BUSY
        self.samples = deque()
        self.calls = []
        self.enterContext(patch.dict("os.environ", YUKII_RUNTIME="", YUKII_SVD_CHUNK="auto"))
        self.enterContext(patch("server.scan", return_value=[
            dict(id="svd", name="video", capability="video", ready=True),
            dict(id="sd", name="image", capability="image", ready=True)]))
        self.enterContext(patch("server.cuda_problem", return_value=""))
        self.enterContext(patch("server.GPU_WAIT_INTERVAL", .025))
        self.gpu = self.enterContext(patch("server.gpu_info", side_effect=self.sample))
        self.enterContext(patch("video_engine.SIZE", SIZE))
        self.enterContext(patch("render.tools", return_value=("encoder", "probe")))
        self.enterContext(patch("render.encode_video", lambda _, frames, path, fps: path.write_bytes(b"ok")))
        self.image = Mock(loaded_path=None, unload=Mock(return_value=False),
                          generate=Mock(return_value=Image.new("RGB", (256, 256))))
        self.video = Mock(loaded_path=None, unload=Mock(return_value=False), generate=self.generate)
        await self.start()
        asset = "a" * 64
        Image.new("RGB", SIZE, "orange").save(self.library / "assets" / (asset + ".png"))
        self.body = dict(model_id="svd", image="/api/assets/" + asset, seed=42, steps=4)

    async def start(self):
        app = create_app([], self.output, self.image, self.library, self.video)
        self.client = TestClient(TestServer(app))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)
        async with asyncio.timeout(5):
            while not (await self.get("/api/models"))["models"][0]["ready"]:
                await asyncio.sleep(.01)

    def sample(self):
        return (self.samples.popleft() if self.samples else self.device).copy()

    def generate(self, *, seed, progress, **kwargs):
        self.calls.append(seed)
        progress(.5)
        return [Image.new("RGB", SIZE)] * 14

    async def get(self, url):
        response = await self.client.get(url)
        self.assertEqual(response.status, 200, await response.text())
        return await response.json()

    async def post(self, url, data=None, status=200):
        response = await self.client.post(url, json={} if data is None else data)
        self.assertEqual(response.status, status, await response.text())
        return await response.json()

    async def submit(self):
        return JOBS + "/" + (await self.post(JOBS, self.body, 202))["id"]

    async def until(self, url, status, reason=None):
        async with asyncio.timeout(5):
            while True:
                item = await self.get(url)
                activity = item.get("activity", {})
                if item["status"] == status and (not reason or (
                        activity.get("stage") == "waiting_gpu" and
                        activity["gpu_wait"]["reason"] == reason)):
                    return item
                self.assertIn(item["status"], ("queued", "running"), item)
                await asyncio.sleep(.005)

    async def test_active_and_job_wait_until_two_consecutive_clear_samples(self):
        url = await self.submit()
        job = await self.until(url, "running", "busy")
        state = await self.get(INFERENCE)
        self.assertTrue(state["gpu_guard"])
        active = state["active"]
        self.assertEqual((active["stage"], active["id"]), ("waiting_gpu", job["id"]))
        wait = job["activity"]["gpu_wait"]
        self.assertEqual(active["gpu_wait"], wait)
        for key in ("free_mb", "total_mb", "utilization"):
            self.assertEqual(wait[key], BUSY[key])
        self.assertEqual((wait["required_mb"], wait["clear_samples"], wait["required_samples"]),
                         (8192, 0, 2))
        self.assertFalse(self.calls)
        # One good sample followed by the hysteresis band must reset recovery.
        self.samples.extend([CLEAR, dict(CLEAR, utilization=71), dict(CLEAR, utilization=70), CLEAR])
        self.device = BUSY
        done = await self.until(url, "done")
        self.assertFalse(self.samples)
        self.assertEqual(self.calls, [42])
        self.assertNotIn("activity", done)
        self.assertNotIn("gpu_wait", done)
        self.assertIsNone((await self.get(INFERENCE))["active"])

    async def test_initial_thresholds_and_small_device(self):
        self.device = dict(BUSY, utilization=85, free_mb=8191)
        url = await self.submit()
        await self.until(url, "running", "both")
        self.device = dict(CLEAR, free_mb=8191)
        await self.until(url, "running", "memory")
        self.assertFalse(self.calls)
        self.device = dict(CLEAR, free_mb=8192)
        await self.until(url, "done")
        self.device = dict(BUSY, total_mb=5000, free_mb=3999, utilization=10)
        url = await self.submit()
        job = await self.until(url, "running", "memory")
        self.assertEqual(job["activity"]["gpu_wait"]["required_mb"], 4000)
        self.device = dict(self.device, free_mb=4000)
        await self.until(url, "done")
        # A fresh job may start on the first sample below 85%, even above 70%.
        self.device = BUSY
        self.samples.append(dict(CLEAR, utilization=84, free_mb=8192))
        await self.until(await self.submit(), "done")
        self.assertFalse(self.samples)
        self.assertEqual(self.calls, [42] * 3)

    async def test_fifo_and_one_shot_override(self):
        first = await self.submit()
        await self.until(first, "running", "busy")
        second = await self.submit()
        self.assertEqual((await self.get(second))["activity"]["ahead"], 1)
        await self.post(second + "/start-now", status=409)
        await self.post(JOBS + "/" + uuid4().hex + "/start-now", status=404)
        await self.post(first + "/start-now", {"gpu_guard": False}, 400)
        self.assertFalse(self.calls)
        self.assertEqual(await self.post(first + "/start-now"), {"started": True})
        await self.until(first, "done")
        await self.until(second, "running", "busy")
        await self.post(first + "/start-now", status=409)
        self.assertTrue((await self.get(INFERENCE))["gpu_guard"])
        self.assertEqual(self.calls, [42])
        await self.post(second + "/cancel", status=202)
        await self.until(second, "cancelled")
        await self.post(second + "/start-now", status=409)
        self.assertEqual(self.calls, [42])

    async def test_every_segment_and_motion_take_is_checked(self):
        for endpoint, extra in [("sequence", {}), ("motion", dict(axis="seed", values=[42, 43]))]:
            with self.subTest(endpoint):
                self.calls.clear()
                jobs = (await self.post(JOBS + "/" + endpoint, dict(self.body, count=2, **extra), 202))["jobs"]
                first, second = [JOBS + "/" + j["id"] for j in jobs]
                await self.until(first, "running", "busy")
                await self.post(first + "/start-now")
                await self.until(first, "done")
                await self.until(second, "running", "busy")
                self.assertEqual(self.calls, [42])
                await self.post(second + "/cancel", status=202)
                await self.until(second, "cancelled")
                self.assertEqual(self.calls, [42])
                self.assertTrue((self.output / (jobs[0]["id"] + ".mp4")).is_file())
                self.assertFalse((self.output / (jobs[1]["id"] + ".mp4")).exists())

    async def test_cancel_does_not_wait_for_a_slow_driver_recheck(self):
        blocked, release = Event(), Event()

        def sample():
            if not self.samples:
                blocked.set()
                release.wait(8)
            return self.sample()

        self.samples.append(BUSY)
        self.gpu.side_effect = sample
        try:
            url = await self.submit()
            self.assertTrue(await asyncio.to_thread(blocked.wait, 3))
            await self.until(url, "running", "busy")
            await self.post(url + "/cancel", status=202)
            await self.until(url, "cancelled")
            self.assertFalse(self.calls)
        finally:
            release.set()

    async def test_image_jobs_skip_guard_and_shutdown_interrupts_wait(self):
        job = await self.post(JOBS, dict(model_id="sd", prompt="lake", width=256, height=256), 202)
        await self.until(JOBS + "/" + job["id"], "done")
        self.image.generate.assert_called_once()
        with patch("server.GPU_WAIT_INTERVAL", 30):
            await self.until(await self.submit(), "running", "busy")
            await asyncio.wait_for(self.client.close(), 3)
        self.assertFalse(self.calls)

    async def test_missing_telemetry_does_not_deadlock(self):
        for self.device in ({}, dict(name="no GPU", total_mb=0, free_mb=0)):
            await self.until(await self.submit(), "done")
        self.device = BUSY
        url = await self.submit()
        await self.until(url, "running", "busy")
        self.device = {}
        await self.until(url, "done")
        self.assertEqual(self.calls, [42] * 3)

    async def test_cached_model_can_free_memory_before_recheck(self):
        self.device = dict(CLEAR, free_mb=1024)
        self.video.loaded_path = Path("cached-svd")

        def release():
            self.video.loaded_path = None
            self.device = CLEAR
            return True

        self.video.unload.side_effect = release
        await self.until(await self.submit(), "done")
        self.video.unload.assert_called()
        self.assertEqual(self.calls, [42])

    async def test_settings_legacy_requests_validation_and_disable_persist(self):
        self.assertTrue((await self.post(INFERENCE, PREFS))["gpu_guard"])
        for bad in (0, 1, "false", [], None, {}):
            await self.post(INFERENCE, dict(PREFS, gpu_guard=bad), 400)
        await self.post(INFERENCE, dict(PREFS, unknown=False), 400)
        self.assertTrue((await self.get(INFERENCE))["gpu_guard"])
        self.assertFalse((await self.post(INFERENCE, dict(PREFS, gpu_guard=False)))["gpu_guard"])
        await self.client.close()
        await self.start()
        self.assertFalse((await self.get(INFERENCE))["gpu_guard"])
        self.assertFalse((await self.post(INFERENCE, PREFS))["gpu_guard"])
        await self.until(await self.submit(), "done")
        self.assertEqual(self.calls, [42])

    async def test_background_run_waits_before_starting_video(self):
        mark = dict(first=1, last=5, index=5, start=.125, end=1.25, originNodeId="source")
        doc = dict(schema=2, nodes=[
            dict(id="still", type="asset", asset=dict(kind="image", url=self.body["image"]),
                 frameSource=dict(assetId="movie-1", time=1.125, selection=mark)),
            dict(id="movie", type="gen", video=True, model="svd", steps=4, seed=42, versions=[])],
            edges=[{"from": "still", "to": "movie", "port": "image"}])
        project = await self.post("/api/projects", dict(title="Lake", document=doc), 201)
        body = dict(id=uuid4().hex, project_id=project["id"], version=project["version"], steps=["movie"])
        await self.post("/api/runs", body, 202)
        async with asyncio.timeout(5):
            while not (active := (await self.get(INFERENCE))["active"]):
                await asyncio.sleep(.01)
        await self.until(JOBS + "/" + active["id"], "running", "busy")
        self.assertFalse(self.calls)
        # Both tail frames have identical PNG contents. Rewiring the live
        # project must not change the in-flight run's saved source range.
        updated = project["document"]
        updated["nodes"].append(dict(id="other", type="asset", asset=dict(kind="image", url=self.body["image"]),
                                     frameSource=dict(assetId="movie-2", time=1.125,
                                                      selection=dict(mark, start=.5, originNodeId="second"))))
        updated["edges"][0]["from"] = "other"
        response = await self.client.put("/api/projects/" + project["id"], json=project)
        self.assertEqual(response.status, 200, await response.text())
        version = (await response.json())["version"]
        self.device = CLEAR
        done = await self.until("/api/runs/" + body["id"], "done")
        self.assertEqual(done["available"], 1)
        self.assertEqual(done["steps"][0]["sourceCut"], dict(assetId="movie-1", start=.125, end=1.25,
                                                              originNodeId="source"))
        self.assertNotIn("sourceCut", done["steps"][0]["results"][0]["params"])
        self.assertEqual(self.calls, [42])
        second = dict(body, id=uuid4().hex, version=version)
        await self.post("/api/runs", second, 202)
        rerun = await self.until("/api/runs/" + second["id"], "done")
        self.assertEqual(rerun["steps"][0]["sourceCut"], dict(assetId="movie-2", start=.5, end=1.25,
                                                                originNodeId="second"))
        self.assertEqual(rerun["steps"][0]["results"][0]["params"], done["steps"][0]["results"][0]["params"])
        self.assertEqual(self.calls, [42, 42])
