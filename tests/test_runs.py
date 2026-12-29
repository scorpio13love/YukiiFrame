"""Durable canvas runs through the HTTP API and real image/sidecar storage."""
import asyncio
import io
import tempfile
import unittest
import uuid
from pathlib import Path
from threading import Event
from unittest.mock import patch

from aiohttp import ClientSession
from aiohttp.test_utils import TestClient, TestServer
from PIL import Image

from server import create_app


COLORS = {11: (10, 120, 230), 22: (200, 30, 10), 33: (30, 200, 10)}


def shared_canvas():
    doc = dict(schema=2, nodes=[], edges=[], groups=[], assets=[], timeline=None, pending={})

    def edge(source, target, port):
        doc["edges"].append({"id": uuid.uuid4().hex, "from": source, "to": target, "port": port})

    for i, (key, seed) in enumerate((("base", 11), ("dusk", 33), ("dawn", 22))):
        y = i * 450
        doc["nodes"].extend([
            dict(id=key + "-text", type="text", prompt=key, x=0, y=y),
            dict(id=key, type="gen", model="local", seed=seed, steps=4, strength=.65,
                 size="256x256", versions=[], x=350, y=y),
            dict(id=key + "-result", type="result", pinned=None, x=740, y=y),
        ])
        edge(key + "-text", key, "text")
        edge(key, key + "-result", "result")
        if key != "base":
            edge("base-result", key, "image")
    return doc


class ControlledEngine:
    def __init__(self):
        self.calls = []
        self.hold = self.fail_once = None
        self.started = {seed: Event() for seed in COLORS}
        self.release = Event()

    def generate(self, model, progress, *, seed, prompt, width, height, image=None, **kwargs):
        pixel = image.getpixel((0, 0)) if image is not None else None
        self.calls.append((seed, prompt, pixel))
        self.started[seed].set()
        progress(.25)
        if seed == self.hold:
            # A real pipeline also checks cancellation at the next step.
            for _ in range(500):
                if self.release.wait(.02):
                    break
                progress(.5)
            else:
                raise TimeoutError("test did not release the blocked step")
        if seed == self.fail_once:
            self.fail_once = None
            raise ValueError("transient test error")
        progress(.9)
        return Image.new("RGB", (width, height), COLORS[seed])

    def unload(self):
        return False


class RunTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.enterContext(patch.dict("os.environ", YUKII_RUNTIME=""))
        self.enterContext(patch("server.scan", return_value=[
            dict(id="local", path="private", name="test", capability="image", ready=True),
            dict(id="offline", path="other", name="offline", capability="image",
                 ready=False, reason="测试模型尚未就绪"),
        ]))
        self.enterContext(patch("server.gpu_info", return_value={}))
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.engine = ControlledEngine()
        await self.start()
        self.project = await self.post("/api/projects", dict(title="后台生成", document=shared_canvas()), 201)
        self.project_url = "/api/projects/" + self.project["id"]
        self.body = dict(id=uuid.uuid4().hex, project_id=self.project["id"], version=self.project["version"],
                         steps=["base", "dawn", "dusk"])
        self.url = "/api/runs/" + self.body["id"]

    async def start(self):
        app = create_app([], self.root / "outputs", self.engine, library=self.root / "library")
        self.client = TestClient(TestServer(app, host="127.0.0.1"))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)
        self.addCleanup(self.engine.release.set)

    async def get(self, url):
        response = await self.client.get(url)
        self.assertEqual(response.status, 200, await response.text())
        return await response.json()

    async def post(self, url, data, *statuses):
        response = await self.client.post(url, json=data)
        self.assertIn(response.status, statuses or (200, 202), await response.text())
        return await response.json()

    async def submit(self):
        run = await self.post("/api/runs", self.body, 202)
        self.assertEqual(run["id"], self.body["id"])
        self.assertEqual([step["id"] for step in run["steps"]], self.body["steps"])
        self.assertFalse(run["collected"])

    async def wait_for(self, status):
        for _ in range(250):
            run = await self.get(self.url)
            if run["status"] == status:
                return run
            await asyncio.sleep(.03)
        self.fail(f"expected {status}, got {run}")

    async def started(self, seed):
        self.assertTrue(await asyncio.to_thread(self.engine.started[seed].wait, 5), self.engine.calls)

    async def collect(self, run):
        # Simulate a client saving G.record's versions before acknowledging.
        await self.post(self.url + "/collect", {}, 409)
        self.assertFalse((await self.get(self.url))["collected"])
        project = await self.get(self.project_url)
        doc = project["document"]
        nodes = {node["id"]: node for node in doc["nodes"]}
        for step in run["steps"]:
            for result in step["results"]:
                job = result["job"]
                asset = dict(id=job["id"], kind="image", url=job["image_url"], name=job["prompt"])
                doc["assets"].append(asset)
                nodes[step["id"]]["versions"].append(dict(asset, params=result["params"]))
        self.assertEqual(len(doc["assets"]), run["available"])
        response = await self.client.put(self.project_url, json=project)
        self.assertEqual(response.status, 200, await response.text())
        collected = await self.post(self.url + "/collect", {})
        self.assertTrue(collected["collected"])
        self.assertEqual(collected["available"], run["available"])
        self.assertTrue((await self.post(self.url + "/collect", {}))["collected"])
        await self.post(self.url + "/resume", {}, 409)

    async def test_offline_frozen_graph_and_duplicate_requests(self):
        self.engine.hold = 11
        async with ClientSession() as frontend:
            async with frontend.post(self.client.make_url("/api/runs"), json=self.body) as response:
                self.assertEqual(response.status, 202, await response.text())
                run = await response.json()
        await self.started(11)
        duplicate = await self.post("/api/runs", self.body)
        self.assertEqual(run["id"], duplicate["id"])
        await self.post("/api/runs", dict(self.body, id=uuid.uuid4().hex), 409)
        await self.post("/api/runs", dict(self.body, steps=["base"]), 409)
        await self.post("/api/runs", dict(self.body, version=self.body["version"] + 1), 409)
        await self.post(self.url + "/collect", {}, 409)
        # Edit a future prompt and disconnect both children on the live canvas.
        doc = self.project["document"]
        next(n for n in doc["nodes"] if n["id"] == "dawn-text")["prompt"] = "changed"
        doc["edges"] = [e for e in doc["edges"] if e["port"] != "image"]
        response = await self.client.put(self.project_url, json=self.project)
        self.assertEqual(response.status, 200, await response.text())
        self.engine.release.set()
        # No browser, polling or further API traffic drives either child.
        await self.started(33)
        done = await self.wait_for("done")
        self.assertEqual(self.engine.calls, [(11, "base", None), (22, "dawn", COLORS[11]),
                                             (33, "dusk", COLORS[11])])
        self.assertEqual(done["available"], 3)
        self.assertFalse(done["collected"])
        self.assertEqual([s["id"] for s in done["steps"]], self.body["steps"])
        self.assertEqual((await self.get(self.project_url))["document"], doc)
        base_url = done["steps"][0]["results"][0]["job"]["image_url"]
        for step, seed in zip(done["steps"], (11, 22, 33)):
            self.assertEqual((step["status"], step["completed"]), ("done", 1))
            result, = step["results"]
            job, params = result["job"], result["params"]
            self.assertEqual((job["status"], job["seed"], params["seed"]), ("done", seed, seed))
            self.assertEqual(params["prompt"], step["id"])
            if seed != 11:
                self.assertEqual(params["url"], base_url)
            response = await self.client.get(job["image_url"])
            self.assertEqual(response.content_type, "image/png")
            with Image.open(io.BytesIO(await response.read())) as image:
                self.assertEqual(image.getpixel((0, 0)), COLORS[seed])
        await self.collect(done)
        await self.client.close()
        await self.start()
        restored = await self.get(self.url)
        self.assertTrue(restored["collected"])
        self.assertEqual(restored["status"], "done")
        self.assertEqual(len(self.engine.calls), 3)

    async def test_resume_failed_step_keeps_successful_prefix(self):
        self.engine.fail_once = 22
        with self.assertLogs("yukii", level="ERROR"):
            await self.submit()
            failed = await self.wait_for("failed")
        self.assertEqual(failed["available"], 1)
        self.assertFalse(failed["collected"])
        self.assertEqual((await self.post("/api/runs", self.body))["status"], "failed")
        await self.post(self.url + "/resume", {})
        done = await self.wait_for("done")
        self.assertEqual(done["steps"][0]["results"], failed["steps"][0]["results"])
        self.assertEqual(done["available"], 3)
        self.assertEqual([call[0] for call in self.engine.calls], [11, 22, 22, 33])
        self.assertEqual((await self.post("/api/runs", self.body))["status"], "done")
        # No active-project lock remains. A different plan must still not
        # be allowed to reuse this request ID and claim its receipt.
        await self.post("/api/runs", dict(self.body, steps=["base"]), 409)
        await self.post("/api/runs", dict(self.body, version=self.body["version"] + 1), 409)
        self.assertEqual(len((await self.get("/api/runs"))["runs"]), 1)

    async def test_invalid_plan_never_starts_a_partial_run(self):
        for steps in ([], ["base", "base"], ["dawn", "base"], ["base", "missing"]):
            with self.subTest(steps=steps):
                await self.post("/api/runs", dict(self.body, steps=steps), 400)
        await self.post("/api/runs", dict(self.body, version=self.body["version"] + 1), 409)
        self.assertEqual((await self.get("/api/runs"))["runs"], [])
        self.assertEqual((await self.get("/api/jobs"))["jobs"], [])
        self.assertEqual(self.engine.calls, [])

    async def test_unavailable_final_model_rejects_entire_plan(self):
        nodes = self.project["document"]["nodes"]
        next(n for n in nodes if n["id"] == "dusk")["model"] = "offline"
        response = await self.client.put(self.project_url, json=self.project)
        self.assertEqual(response.status, 200, await response.text())
        current = await response.json()
        rejection = await self.post("/api/runs", dict(self.body, version=current["version"]), 400)
        self.assertIn("测试模型尚未就绪", rejection["error"])
        self.assertEqual((await self.get("/api/runs"))["runs"], [])
        self.assertEqual((await self.get("/api/jobs"))["jobs"], [])
        self.assertEqual(self.engine.calls, [])

    async def test_missing_saved_receipt_cannot_silently_rerun_completed_generator(self):
        self.engine.hold = 22
        await self.submit()
        await self.started(22)
        running = await self.wait_for("running")
        first = running["steps"][0]["results"][0]["job"]["id"]
        await asyncio.wait_for(self.client.close(), 5)
        self.engine.release.set()
        (self.root / "outputs" / (first + ".json")).unlink()
        await self.start()
        await self.post(self.url + "/resume", {}, 409)
        self.assertEqual([call[0] for call in self.engine.calls], [11, 22])

    async def test_restart_pauses_unfinished_plan_until_resume(self):
        self.engine.hold = 22
        await self.submit()
        await self.started(22)
        running = await self.wait_for("running")
        self.assertEqual(running["available"], 1)
        await asyncio.wait_for(self.client.close(), 5)
        self.engine.release.set()
        await self.start()
        paused = await self.get(self.url)
        self.assertEqual(paused["status"], "paused")
        self.assertEqual(paused["steps"][0]["results"], running["steps"][0]["results"])
        self.assertEqual((await self.post("/api/runs", self.body))["status"], "paused")
        summary, = (await self.get("/api/runs"))["runs"]
        self.assertEqual((summary["id"], summary["status"], summary["available"]), (paused["id"], "paused", 1))
        self.assertEqual([call[0] for call in self.engine.calls], [11, 22])
        await self.post(self.url + "/resume", {})
        done = await self.wait_for("done")
        self.assertEqual(done["steps"][0]["results"], paused["steps"][0]["results"])
        self.assertEqual(done["available"], 3)
        self.assertEqual([call[0] for call in self.engine.calls], [11, 22, 22, 33])

    async def test_cancel_preserves_finished_versions_only(self):
        self.engine.hold = 22
        await self.submit()
        await self.started(22)
        stopping = await self.post(self.url + "/cancel", {})
        self.assertIn(stopping["status"], ("cancelling", "cancelled"))
        cancelled = await self.wait_for("cancelled")
        self.assertEqual(cancelled["available"], 1)
        self.assertEqual([len(s["results"]) for s in cancelled["steps"]], [1, 0, 0])
        self.assertEqual([call[0] for call in self.engine.calls], [11, 22])
        await self.collect(cancelled)

    async def test_cannot_collect_empty_cancelled_plan(self):
        self.engine.hold = 11
        await self.submit()
        await self.started(11)
        await self.post(self.url + "/cancel", {})
        self.assertEqual((await self.wait_for("cancelled"))["available"], 0)
        await self.post(self.url + "/collect", {}, 409)
