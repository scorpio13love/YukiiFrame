from pathlib import Path
import asyncio
import base64
import io
import tempfile
import unittest
from unittest.mock import patch

from aiohttp.test_utils import TestClient, TestServer
from PIL import Image
from server import create_app


class FakeEngine:
    def unload(self):
        return False

    def generate(self, model, progress, **args):
        if args["seed"] == 1:
            raise ValueError("test failure")
        progress(.5)
        if "image" in args:
            return args["image"]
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

    async def test_img2img(self):
        buf = io.BytesIO()
        Image.new("RGB", (400, 300), "blue").save(buf, format="PNG")
        uri = "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()
        res = await self.client.post("/api/jobs", json=dict(self.body, image=uri))
        job = await self.wait((await res.json())["id"])
        self.assertEqual("img2img", job["mode"])
        self.assertNotIn("image", job)
        for url, size in [(job["image_url"], (512, 512)), (job["input_url"], (400, 300))]:
            response = await self.client.get(url)
            self.assertEqual(200, response.status)
            with Image.open(io.BytesIO(await response.read())) as im:
                self.assertEqual(size, im.size)
        for image, strength in [(uri, 1.1), ("bad", .5), ("data:image/png;base64,AA==", .5)]:
            res = await self.client.post("/api/jobs", json=dict(self.body, image=image, strength=strength))
            self.assertEqual(400, res.status)

    async def test_unload_idle(self):
        res = await self.client.post("/api/unload", json={})
        self.assertEqual(await res.json(), {"released": False})
