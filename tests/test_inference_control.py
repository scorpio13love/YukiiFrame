"""No CUDA required. Exercise settings and release ordering through the real queue."""
import asyncio
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event
import time
import unittest
from unittest.mock import patch

from aiohttp.test_utils import TestClient, TestServer
from PIL import Image

import inference_control
from server import Studio, create_app
from video_engine import VideoEngine


class HeldEngine:
    loaded_path = None

    def __init__(self):
        self.events = []
        self.finish = Event()
        self.release = Event()
        self.release.set()

    def generate(self, model, progress, **args):
        self.events.append("start")
        self.loaded_path = Path(model["path"])
        progress(.1)
        # The pipeline may use fewer actual timesteps than the request.
        inference_control.report_step(progress, .52, 0, 2)
        if not self.finish.wait(10):
            raise TimeoutError
        inference_control.report_step(progress, .94, 1, 2)
        progress(1)
        self.events.append("finish")
        return Image.new("RGB", (256, 256))

    def unload(self):
        self.events.append("releasing")
        if not self.release.wait(10):
            raise TimeoutError
        self.loaded_path = None
        self.events.append("released")
        return True


class InferenceTests(unittest.IsolatedAsyncioTestCase):
    endpoint = "/api/inference"
    body = {"model_id": "sd", "prompt": "a long pier", "steps": 8, "width": 256, "height": 256}

    async def asyncSetUp(self):
        self.enterContext(patch.dict("os.environ", YUKII_RUNTIME="", YUKII_SVD_CHUNK="auto"))
        self.gpu = self.enterContext(patch("server.gpu_info", return_value={"name": "test GPU"}))
        self.enterContext(patch("server.scan", return_value=[
            dict(id="sd", name="Test", ready=True, path="unpublished-model-path")
        ]))
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.library = self.root / "library"
        self.engine = HeldEngine()
        self.client = await self.start()

    async def start(self):
        self.video = VideoEngine()
        with patch("server.Studio", side_effect=self.capture):
            app = create_app([], self.root / "out", self.engine, self.library, self.video)
        client = TestClient(TestServer(app))
        await client.start_server()
        self.addAsyncCleanup(client.close)
        self.addCleanup(self.engine.finish.set)
        self.addCleanup(self.engine.release.set)
        return client

    def capture(self, *args):
        self.studio = Studio(*args)
        return self.studio

    async def state(self):
        response = await self.client.get(self.endpoint)
        self.assertEqual(response.status, 200)
        return await response.json()

    async def configure(self, profile="lean", idle=1, status=200):
        response = await self.client.post(self.endpoint, json=dict(profile=profile, idle_minutes=idle))
        self.assertEqual(response.status, status)
        return await response.json()

    async def submit(self):
        response = await self.client.post("/api/jobs", json=self.body)
        self.assertEqual(response.status, 202)
        return "/api/jobs/" + (await response.json())["id"]

    async def wait_for(self, predicate):
        for _ in range(300):
            if predicate():
                return
            await asyncio.sleep(.01)
        self.fail("worker did not reach the expected state")

    async def test_settings_persist_locally_with_no_project_or_job(self):
        state = await self.state()
        self.assertIsNone(state["active"])
        self.assertFalse(state["loaded"])
        self.assertIsNone(state["release_in"])
        self.assertEqual((state["profile"], state["idle_minutes"]), ("auto", 5))
        await self.configure("balanced", 15)
        self.assertEqual(self.gpu.call_count, 1)
        config = json.loads((self.library / "inference.json").read_text())
        self.assertEqual(config, {"profile": "balanced", "idle_minutes": 15})
        self.assertFalse(list((self.library / "projects").iterdir()))
        await self.client.close()
        self.client = await self.start()
        self.assertEqual((await self.state())["profile"], "balanced")
        self.assertEqual(self.video._profile, "balanced")
        self.assertEqual((await self.state())["idle_minutes"], 15)
        with patch.dict("os.environ", YUKII_SVD_CHUNK="7"):
            self.assertEqual((await self.state())["override"], 7)
            await self.configure("lean", 0, 409)
            self.assertEqual((await self.configure("balanced", 0))["idle_minutes"], 0)

    async def test_invalid_settings_and_atomic_write_failure(self):
        for value in (1, [], {}, {"idle_minutes": 5, "profile": "auto", "path": "private"}):
            self.assertEqual((await self.client.post(self.endpoint, json=value)).status, 400)
        for value in (True, -1, 3, 1.0, "5", None):
            await self.configure("lean", value, 400)
        for profile in ("", "default", [], None):
            await self.configure(profile, 5, 400)
        await self.configure("lean", 0)
        with patch("inference_control.save", side_effect=OSError("private path")):
            self.assertNotIn("private", str(await self.configure("balanced", 5, 500)))
        self.assertEqual(self.video._profile, "lean")
        self.assertEqual((await self.state())["idle_minutes"], 0)
        await self.client.close()
        (self.library / "inference.json").write_text('{"profile": "bad"}')
        with self.assertLogs("yukii", "WARNING"):
            self.client = await self.start()
        self.assertEqual((await self.state())["profile"], "auto")

    async def test_live_steps_queue_position_cancellation_and_sidecar(self):
        first = await self.submit()
        await self.wait_for(lambda: self.studio.activity and self.studio.activity.step == 1)
        second, third = await self.submit(), await self.submit()
        state = await self.state()
        self.assertNotIn("unpublished", str(state))
        self.assertNotIn("pier", str(state))
        self.assertEqual(state["queued"], 2)
        self.assertEqual(state["loaded_ids"], ["sd"])
        self.assertIsNone(state["release_in"])
        active = state["active"]
        self.assertEqual((active["stage"], active["step"], active["steps"]), ("sampling", 1, 2))
        self.assertEqual((await (await self.client.get(third)).json())["activity"]["ahead"], 2)
        await self.configure(status=409)
        self.assertEqual((await self.client.post("/api/unload", json={})).status, 409)
        await self.client.post(second + "/cancel", json={})
        self.assertEqual((await (await self.client.get(third)).json())["activity"]["ahead"], 1)
        await self.client.post(first + "/cancel", json={})
        self.assertEqual((await self.state())["active"]["stage"], "cancelling")
        self.engine.finish.set()
        await self.wait_for(lambda: not self.studio.pending and not self.studio.activity)
        self.assertEqual((await (await self.client.get(first)).json())["status"], "cancelled")
        job = await (await self.client.get(third)).json()
        self.assertEqual(job["steps"], 8)
        self.assertNotIn("activity", job)
        self.assertNotIn("activity", (self.root / "out" / (job["id"] + ".json")).read_text())
        self.assertEqual(self.engine.events, ["start", "start", "finish"])
        self.assertIsNone((await self.state())["active"])

    async def test_idle_release_is_serialized_with_new_work(self):
        self.engine.finish.set()
        await self.configure(idle=0)
        await self.submit()
        await self.wait_for(lambda: "finish" in self.engine.events and not self.studio.activity)
        self.assertIsNone((await self.state())["release_in"])
        state = await self.configure(idle=1)
        self.assertTrue(0 < state["release_in"] <= 60)
        self.engine.release.clear()
        self.studio.idle_since = time.monotonic() - 65
        self.studio.wake.set()
        await self.wait_for(lambda: "releasing" in self.engine.events)
        self.assertTrue((await self.state())["releasing"])
        await self.configure(status=409)
        await self.submit()
        state = await self.state()
        self.assertEqual(state["queued"], 1)
        self.assertIsNone(state["active"])
        self.engine.release.set()
        await self.wait_for(lambda: not self.studio.pending and not self.studio.activity)
        self.assertEqual(self.engine.events, ["start", "finish", "releasing", "released", "start", "finish"])
        self.assertGreater((await self.state())["release_in"], 0)

    async def test_simultaneous_manual_unloads_share_one_release(self):
        self.engine.release.clear()
        async def release():
            result = await self.client.post("/api/unload", json={})
            return await result.json()
        first = asyncio.create_task(release())
        await self.wait_for(lambda: "releasing" in self.engine.events)
        second = asyncio.create_task(release())
        await asyncio.sleep(.06)
        self.assertFalse(second.done())
        self.engine.release.set()
        self.assertEqual(await asyncio.gather(first, second), [{"released": True}] * 2)
        self.assertEqual(self.engine.events, ["releasing", "released"])
        self.assertIsNone((await self.state())["release_in"])

    async def test_editor_only_never_applies_or_writes_settings(self):
        await self.client.close()
        with patch.dict("os.environ", YUKII_RUNTIME="editor"):
            self.client = await self.start()
            self.assertEqual((await self.client.get(self.endpoint)).status, 403)
            await self.configure(status=403)
        self.assertFalse((self.library / "inference.json").exists())
