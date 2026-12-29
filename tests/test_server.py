from pathlib import Path
import asyncio
import tempfile
import unittest
from unittest.mock import patch

from aiohttp.test_utils import TestClient, TestServer
from PIL import Image
from server import create_app, parameters


class FakeEngine:
    def generate(self, model, progress, **args):
        if args["seed"] == 1:
            raise ValueError("test failure")
        progress(.5)
        return Image.new("RGB", (args["width"], args["height"]), "green")


class JobTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.out = Path(tmp.name)
        self.enterContext(patch("server.scan", return_value=[
            dict(id="local", path="private", name="test", ready=True),
            dict(id="locked", path="private", reason="unsupported", ready=False)]))
        self.enterContext(patch("server.gpu_info", return_value={}))
        self.body = dict(model_id="local", prompt="山间小屋")
        self.client = await self.start()

    async def start(self):
        client = TestClient(TestServer(create_app([], self.out, FakeEngine())))
        await client.start_server()
        self.addAsyncCleanup(client.close)
        return client

    async def wait(self, key):
        for _ in range(100):
            r = await self.client.get("/api/jobs/" + key)
            job = await r.json()
            if job["status"] in ("done", "error"):
                return job
            await asyncio.sleep(.03)
        self.fail("worker stalled")

    async def test_job_and_restart(self):
        res = await self.client.post("/api/jobs", json=self.body)
        self.assertEqual(202, res.status)
        job = await self.wait((await res.json())["id"])
        self.assertEqual("done", job["status"])
        with Image.open(self.out / (job["id"] + ".png")) as im:
            self.assertIn(self.body["prompt"], im.info["YukiiFrame"])
        await self.client.close()
        client = await self.start()
        history = await (await client.get("/api/jobs")).json()
        self.assertEqual(history["jobs"], [job])
        self.assertEqual((await client.get(job["image_url"])).content_type, "image/png")

    async def test_recover_after_error(self):
        with self.assertLogs("yukii", level="ERROR"):
            a = await self.client.post("/api/jobs", json=dict(self.body, seed=1))
            b = await self.client.post("/api/jobs", json=self.body)
            self.assertEqual((await self.wait((await a.json())["id"]))["status"], "error")
            self.assertEqual((await self.wait((await b.json())["id"]))["status"], "done")

    async def test_reject_invalid(self):
        for fields in [dict(seed=True), dict(steps=0), dict(prompt="  "), dict(width=500),
                       dict(height=4096), dict(model_id="locked"), dict(model_id="../bad")]:
            r = await self.client.post("/api/jobs", json=dict(self.body, **fields))
            self.assertEqual(r.status, 400)
        for headers in [{"Origin":"https://example.org"}, {"Host":"example.org"}]:
            r = await self.client.post("/api/jobs", json=self.body, headers=headers)
            self.assertEqual(r.status, 403)
        self.assertNotIn("private", await (await self.client.get("/api/models")).text())
        self.assertEqual((await self.client.get("/server.py")).status, 404)
