"""Durable canvas runs through the HTTP API and real image/sidecar storage."""
import asyncio
import io
import json
import tempfile
import unittest
import uuid
from pathlib import Path
from threading import Event
from unittest.mock import Mock, patch

from aiohttp import ClientSession
from aiohttp.test_utils import TestClient, TestServer
from PIL import Image

import runs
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
        self.root = Path(temp.name).resolve()
        self.engine = ControlledEngine()
        await self.start()
        self.project = await self.post("/api/projects", dict(title="后台生成", document=shared_canvas()), 201)
        self.project_url = "/api/projects/" + self.project["id"]
        self.body = dict(id=uuid.uuid4().hex, project_id=self.project["id"], version=self.project["version"],
                         steps=["base", "dawn", "dusk"])
        self.url = "/api/runs/" + self.body["id"]

    async def start(self, video=None):
        app = create_app([], self.root / "outputs", self.engine, library=self.root / "library", video=video)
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
        self.assertEqual(paused["pause_reason"], "restart")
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

    async def test_manual_pause_persists_and_retries_only_unpublished_work(self):
        self.engine.hold = 22
        await self.submit()
        await self.started(22)
        for bad in ([], {"reason": "manual"}):
            await self.post(self.url + "/pause", bad, 400)
        await self.post("/api/runs/" + uuid.uuid4().hex + "/pause", {}, 404)
        stopping = await self.post(self.url + "/pause", {}, 200)
        self.assertEqual((stopping["status"], stopping["pause_reason"]), ("pausing", "manual"))
        paused = await self.wait_for("paused")
        self.assertEqual(paused["available"], 1)
        self.assertEqual(await self.post(self.url + "/pause", {}), paused)
        await self.post(self.url + "/collect", {}, 409)
        await self.client.close()
        self.engine.release.set()
        await self.start()
        summary, = (await self.get("/api/runs"))["runs"]
        self.assertEqual((summary["status"], summary["pause_reason"]), ("paused", "manual"))
        self.assertEqual(await self.get(self.url), paused)
        self.assertNotIn("pause_reason", await self.post(self.url + "/resume", {}))
        done = await self.wait_for("done")
        self.assertNotIn("pause_reason", done)
        self.assertEqual(done["steps"][0]["results"], paused["steps"][0]["results"])
        self.assertEqual([call[0] for call in self.engine.calls], [11, 22, 22, 33])
        await self.post(self.url + "/pause", {}, 409)

    async def test_recovery_of_interrupted_pause_and_legacy_record(self):
        self.engine.hold = 11
        await self.submit()
        await self.started(11)
        await self.post(self.url + "/pause", {})
        await self.wait_for("paused")
        await self.client.close()
        path = self.root / "library" / "runs" / (self.body["id"] + ".json")
        record = json.loads(path.read_text(encoding="utf8"))
        self.assertEqual(record.pop("pause_reason"), "manual")
        for status, reason in (("pausing", "manual"), ("paused", "restart"), ("running", "restart")):
            path.write_text(json.dumps(dict(record, status=status)), encoding="utf8")
            await self.start()
            restored = await self.get(self.url)
            self.assertEqual((restored["status"], restored["pause_reason"]), ("paused", reason))
            await self.client.close()
        self.assertEqual(len(self.engine.calls), 1)

    async def test_double_write_failure_does_not_strand_pausing_record(self):
        self.engine.hold = 22
        await self.submit()
        await self.started(22)
        write = runs.Runs._write
        failed_attempts = []

        def disk_full(manager, record):
            if record["status"] != "pausing":
                failed_attempts.append(record["status"])
                raise OSError("test disk full")
            write(manager, record)

        with self.assertLogs("yukii.runs", level="ERROR"), patch.object(runs.Runs, "_write", disk_full):
            await self.post(self.url + "/pause", {})
            failed = await self.wait_for("failed")
        self.assertEqual(len(failed_attempts), 2)
        self.assertIn("磁盘", failed["error"])
        self.assertNotIn("pause_reason", failed)
        self.assertEqual(failed["available"], 1)
        self.engine.release.set()
        await self.post(self.url + "/resume", {})
        done = await self.wait_for("done")
        self.assertEqual(done["steps"][0]["results"], failed["steps"][0]["results"])
        self.assertEqual([call[0] for call in self.engine.calls], [11, 22, 22, 33])

    async def test_pause_dequeues_without_interrupting_other_foreground_job(self):
        self.engine.hold = 33
        foreground = await self.post("/api/jobs", dict(model_id="local", prompt="hold", seed=33,
                                                       width=256, height=256, steps=2))
        await self.started(33)
        await self.submit()
        async with asyncio.timeout(4):
            while not (await self.get("/api/inference"))["queued"]:
                await asyncio.sleep(.01)
        await self.post(self.url + "/pause", {})
        info = await self.get("/api/inference")
        self.assertEqual((info["queued"], info["active"]["id"]), (0, foreground["id"]))
        self.assertEqual((await self.wait_for("paused"))["available"], 0)
        other = await self.post("/api/runs", dict(self.body, id=uuid.uuid4().hex, steps=["base"]), 202)
        await self.post(self.url + "/resume", {}, 409)
        self.engine.release.set()
        self.url = "/api/runs/" + other["id"]
        await self.wait_for("done")
        job = await self.get("/api/jobs/" + foreground["id"])
        self.assertEqual(job["status"], "done")
        self.assertEqual([call[0] for call in self.engine.calls], [33, 11])

    async def test_cancel_overrides_concurrent_pauses_while_worker_drains(self):
        def hold(seed, progress, **kwargs):
            self.engine.started[seed].set()
            self.engine.release.wait(8)
            progress(.1)
            raise AssertionError("worker should interrupt at callback")

        self.engine.generate = hold
        await self.submit()
        await self.started(11)
        try:
            responses = await asyncio.gather(*(self.post(self.url + "/pause", {}) for _ in range(2)))
            for result in responses:
                self.assertEqual((result["status"], result["pause_reason"]), ("pausing", "manual"))
            for action in ("resume", "collect"):
                await self.post(self.url + "/" + action, {}, 409)
            await self.post("/api/runs", dict(self.body, id=uuid.uuid4().hex), 409)
            cancelling = await self.post(self.url + "/cancel", {})
            self.assertEqual(cancelling["status"], "cancelling")
            self.assertNotIn("pause_reason", cancelling)
            await self.post(self.url + "/pause", {}, 409)
        finally:
            self.engine.release.set()
        self.assertEqual((await self.wait_for("cancelled"))["available"], 0)

    async def test_pause_after_publication_and_interrupted_state_recovery(self):
        published, release = asyncio.Event(), asyncio.Event()
        execute = runs.Runs._execute

        async def hold(*args):
            await execute(*args)
            published.set()
            await release.wait()

        self.body["steps"] = ["base"]
        with patch.object(runs.Runs, "_execute", hold):
            try:
                await self.submit()
                await asyncio.wait_for(published.wait(), 5)
                reply = await self.post(self.url + "/pause", {})
                self.assertEqual(reply["status"], "done")
                self.assertNotIn("pause_reason", reply)
            finally:
                release.set()
        await self.client.close()
        path = self.root / "library" / "runs" / (self.body["id"] + ".json")
        record = json.loads(path.read_text(encoding="utf8"))
        record.update(status="pausing", pause_reason="manual")
        path.write_text(json.dumps(record), encoding="utf8")
        await self.start()
        self.assertEqual(await self.get(self.url), reply)

    async def test_h3_background_result_round_trips_across_restart_without_svd_defaults(self):
        await self._h3_background()

    async def test_segmented_h3_is_one_background_job_with_a_durable_tail(self):
        await self._h3_background(chain=True)

    async def test_h3_text_only_background_preserves_linked_prompt_after_restart(self):
        await self._h3_background(text_only=True)

    async def _h3_background(self, chain=False, text_only=False):
        await self.client.close()
        models = [dict(id="local", name="still", capability="image", ready=True),
                  dict(id="h3", name="H3", kind="H3-Video", capability="video",
                       ready=True, turbo_available=True)]
        self.enterContext(patch("server.scan", return_value=models))
        self.enterContext(patch("server.gpu_info", return_value=dict(
            total_mb=16000, free_mb=12000, utilization=0)))
        calls = []

        def generate(model, job, source, progress, target, budget, end_image=None):
            calls.append((source.getpixel((0, 0)) if source else None, job["prompt"], job["width"], job["height"],
                          end_image.getpixel((0, 0)) if end_image else None))
            progress(.5)
            target.write_bytes(b"fixture")

        self.enterContext(patch("h3_video.generate", generate))
        await self.start()
        doc = shared_canvas()
        doc["nodes"].append(dict(id="motion", type="gen", video=True, h3=True, model="h3",
                                 seed=42, steps=8, turbo=True, frames=22, fps=24, video_size="224x384",
                                 prompt=" 海风 ", versions=[]))
        controls = {}
        if chain:
            png = io.BytesIO()
            Image.new("RGB", (100, 100), COLORS[22]).save(png, "PNG")
            tail = await (await self.client.post("/api/assets", data=png.getvalue())).json()
            controls = dict(segments=3, image_crop=dict(x=.1, y=.4, zoom=2), end_image=tail["url"])
            doc["nodes"][-1].update(controls, video_size="384x640")
        if text_only:
            doc["edges"].append({"from": "base-text", "to": "motion", "port": "text"})
        else:
            doc["edges"].append({"from": "base-result", "to": "motion", "port": "image"})
        project = await self.post("/api/projects", dict(title="H3", document=doc), 201)
        self.body.update(project_id=project["id"], version=project["version"], steps=["base", "motion"])
        await self.submit()
        done = await self.wait_for("done")
        first, video = [step["results"][0] for step in done["steps"]]
        params = video["params"]
        if not text_only:
            controls["url"] = first["job"]["image_url"]
        self.assertEqual(video["job"]["mode"], "txt2vid" if text_only else "img2vid")
        self.assertEqual(params, dict(model_id="h3", seed=42, steps=8, h3=True, prompt="base" if text_only else "海风",
                                      turbo=True, frames=22, fps=24, video_size="384x640" if chain else "224x384",
                                      **controls))
        self.assertEqual(len(done["steps"][1]["results"]), 1)
        self.assertEqual(video["job"]["segment_frames"], 22)
        self.assertEqual(video["job"]["frames"], 64 if chain else 22)
        self.assertTrue(video["job"]["video_url"].endswith(".mp4"))
        if chain:
            self.assertEqual(video["job"]["segments"], 3)
        else:
            self.assertNotIn("segments", video["job"])
        await self.client.close()
        await self.start()
        self.assertEqual(await self.get(self.url), done)
        self.assertEqual(calls, [(None, "base", 224, 384, None) if text_only
                                 else (COLORS[11], "海风", 384, 640, COLORS[22]) if chain
                                 else (COLORS[11], "海风", 224, 384, None)])

    async def test_manual_pause_prunes_unpublished_rgb_then_continues_exact_tail(self):
        await self.client.close()
        self.enterContext(patch("server.scan", return_value=[
            dict(id="svd", name="test", capability="video", ready=True)]))
        self.enterContext(patch("server.cuda_problem", return_value=""))
        self.enterContext(patch("video_engine.SIZE", (64, 36)))
        self.enterContext(patch("render.tools", return_value=("ffmpeg", "ffprobe")))
        self.enterContext(patch("render.encode_video", lambda ff, frames, path, fps: path.write_bytes(b"clip")))
        staged, release = Event(), Event()
        calls = []
        checkpoint = runs.checkpoint

        def hold(directory, job, frames):
            checkpoint(directory, job, frames)
            if job["segments"] == 2 and not staged.is_set():
                staged.set()
                release.wait(8)

        def generate(seed, image, progress, **kwargs):
            calls.append((seed, image.getpixel((0, 0))))
            progress(.5)
            return [Image.new("RGB", (64, 36), (seed, i, 1)) for i in range(14)]

        self.enterContext(patch("runs.checkpoint", hold))
        await self.start(video=Mock(generate=generate))
        async with asyncio.timeout(5):
            while not (await self.get("/api/models"))["models"][0]["ready"]:
                await asyncio.sleep(.01)
        library = self.root / "library"
        parts = library / "runs"
        asset = "a" * 64
        Image.new("RGB", (64, 36), "orange").save(library / "assets" / (asset + ".png"))
        doc = dict(schema=2, nodes=[
            dict(id="still", type="asset", asset=dict(kind="image", url="/api/assets/" + asset)),
            dict(id="movie", type="gen", video=True, model="svd", steps=4, seed=42, segments=3, versions=[])],
            edges=[{"from": "still", "to": "movie", "port": "image"}])
        project = await self.post("/api/projects", dict(title="续拍", document=doc), 201)
        self.body.update(project_id=project["id"], version=project["version"], steps=["movie"])
        try:
            await self.submit()
            self.assertTrue(await asyncio.to_thread(staged.wait, 5), calls)
            self.assertEqual(len(list(parts.glob("*.rgb"))), 2)
            self.assertEqual((await self.get("/api/inference"))["queued"], 1)
            await self.post(self.url + "/pause", {})
            self.assertEqual((await self.get("/api/inference"))["queued"], 0)
        finally:
            release.set()
        paused = await self.wait_for("paused")
        self.assertEqual(paused["available"], 1)
        part, = parts.glob("*.rgb")
        self.assertTrue(part.name.endswith(".0.rgb"))
        await self.post(self.url + "/resume", {})
        done = await self.wait_for("done")
        results = done["steps"][0]["results"]
        self.assertEqual(results[:1], paused["steps"][0]["results"])
        self.assertEqual([r["job"]["frames"] for r in results], [14, 27, 40])
        self.assertEqual([seed for seed, _ in calls], [42, 43, 43, 44])
        self.assertEqual([pixel for _, pixel in calls[1:]], [(42, 13, 1), (42, 13, 1), (43, 13, 1)])
        self.assertFalse(list(parts.glob("*.rgb")))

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
