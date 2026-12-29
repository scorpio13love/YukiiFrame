from pathlib import Path
import asyncio
import base64
import io
import json
import subprocess
import tempfile
from threading import Barrier, Event
import unittest
from unittest.mock import Mock, patch

from aiohttp.test_utils import TestClient, TestServer
from PIL import Image
import render
from server import WEB, WEB_FILES, create_app, cuda_problem, decode_input, parameters
from video_engine import VideoEngine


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
        self.enterContext(patch.dict("os.environ", YUKII_RUNTIME=""))
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.out = Path(tmp.name)
        self.enterContext(patch("server.scan", return_value=[
            dict(id="local", path="private", name="test", ready=True),
            dict(id="svd", path="private", name="test video", ready=True, capability="video"),
            dict(id="locked", path="private", reason="unsupported", ready=False)]))
        self.enterContext(patch("server.gpu_info", return_value={}))
        self.enterContext(patch("server.cuda_problem", return_value=""))
        self.body = dict(model_id="local", prompt="山间小屋")
        self.engine = Mock(wraps=FakeEngine())
        self.video = Mock()
        self.video.unload.return_value = False
        self.client = await self.start()

    async def start(self):
        client = TestClient(TestServer(create_app([], self.out, self.engine, video=self.video)))
        await client.start_server()
        self.addAsyncCleanup(client.close)
        return client

    async def wait(self, key):
        for _ in range(300):
            r = await self.client.get("/api/jobs/" + key)
            job = await r.json()
            if job["status"] in ("done", "error", "cancelled"):
                return job
            await asyncio.sleep(.03)
        self.fail("worker stalled")

    async def test_editor_files_match_container_allowlist_and_routes(self):
        rules = (WEB.parent / ".dockerignore").read_text(encoding="utf-8").splitlines()
        assets = {line[5:] for line in rules if line.startswith("!web/") and line != "!web/"}
        self.assertEqual(set(WEB_FILES), assets)
        self.assertEqual(len(WEB_FILES), len(assets))
        for name in WEB_FILES:
            response = await self.client.get("/" + name)
            self.assertEqual(response.status, 200, name)
            self.assertEqual(await response.read(), (WEB / name).read_bytes())
        for name in ("server.py", "studioXjs", "archive-preview.js.map", "unknown.css"):
            self.assertEqual((await self.client.get("/" + name)).status, 404)

    async def test_health_exposes_no_local_state(self):
        res = await self.client.get("/api/health")
        self.assertEqual(res.status, 200)
        self.assertEqual(await res.json(), {"service": "YukiiFrame", "status": "ok"})
        for headers in ({"Host": "external.example"}, {"Origin": "https://external.example"}):
            self.assertEqual((await self.client.get("/api/health", headers=headers)).status, 403)
        self.assertEqual((await self.client.get("/.local/models.json")).status, 404)
        self.assertEqual((await self.client.get("/.git/config")).status, 404)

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

    async def submit_key(self, **changes):
        response = await self.client.post("/api/jobs", json={**self.body, **changes})
        self.assertEqual(response.status, 202, await response.text())
        return (await response.json())["id"]

    async def cancel(self, key, expected):
        response = await self.client.post(f"/api/jobs/{key}/cancel", json={})
        self.assertEqual(response.status, expected, await response.text())
        return await response.json()

    async def test_submission_validation_single_and_duplicates(self):
        token = "ab09" * 8
        url = "/api/jobs/submissions/" + token
        for invalid in (None, True, 123, [], {}, token.upper(), token[1:], token + "a", token + "\n",
                        "z" * 32, "../" + token):
            for path in ("/api/jobs", "/api/jobs/batch"):
                res = await self.client.post(path, json=dict(self.body, submission_id=invalid, count=2))
                self.assertEqual(res.status, 400, invalid)
                self.assertIn("submission_id", (await res.json())["error"])
        self.assertEqual((await self.client.get(url)).status, 404)
        self.assertEqual((await self.client.post(url + "/cancel", json={})).status, 404)
        self.engine.generate.assert_not_called()
        # Invalid parameters do not reserve the identifier.
        res = await self.client.post("/api/jobs", json=dict(self.body, submission_id=token, seed=-1))
        self.assertEqual(res.status, 400)
        key = await self.submit_key(submission_id=token, submission_index=3)
        self.assertNotEqual(key, token)
        done = await self.wait(key)
        self.assertEqual((done["status"], done["submission_id"], done["submission_index"]), ("done", token, 0))
        self.assertEqual(json.loads((self.out / f"{key}.json").read_bytes()), done)
        self.assertEqual(list(self.out.glob(token + ".*")), [])
        self.assertEqual(await (await self.client.get(url)).json(), {"jobs": [done]})
        for endpoint in ("/api/jobs", "/api/jobs/batch"):
            res = await self.client.post(endpoint, json=dict(self.body, submission_id=token, count=2))
            self.assertEqual(res.status, 409)
        self.engine.generate.assert_called_once()
        old = await self.wait(await self.submit_key())
        self.assertNotIn("submission_id", old)
        self.assertNotIn("submission_index", old)

    async def test_submission_duplicate_during_concurrent_image_decode(self):
        token = "c" * 32
        body = dict(self.body, count=3, seed=10, image="fixture", submission_id=token)
        barrier = Barrier(2)

        def decode(_):
            # Both requests pass the initial lookup before either can enqueue.
            barrier.wait(timeout=5)
            return Image.new("RGB", (32, 16))

        with patch("server.decode_input", side_effect=decode):
            responses = await asyncio.gather(*(
                self.client.post("/api/jobs/batch", json=body) for _ in range(2)))
        self.assertEqual(sorted(r.status for r in responses), [202, 409])
        accepted = (await next(r for r in responses if r.status == 202).json())["jobs"]
        self.assertEqual([j["submission_index"] for j in accepted], [0, 1, 2])
        self.assertTrue(all(j["submission_id"] == token for j in accepted))
        await self.wait(accepted[-1]["id"])
        self.assertEqual(self.engine.generate.call_count, 3)
        history = (await (await self.client.get("/api/jobs")).json())["jobs"]
        self.assertCountEqual([j["id"] for j in history], [j["id"] for j in accepted])

    async def test_submission_recovery_preserves_gaps_and_order_in_editor(self):
        token = "f" * 32
        url = "/api/jobs/submissions/" + token
        body = dict(self.body, submission_id=token, seed=0, count=4)
        # FakeEngine fails seed 1, so only positions 0, 2 and 3 survive a restart.
        with self.assertLogs("yukii", level="ERROR"):
            response = await self.client.post("/api/jobs/batch", json=body)
            jobs = (await response.json())["jobs"]
            await self.wait(jobs[-1]["id"])
        live = (await (await self.client.get(url)).json())["jobs"]
        self.assertEqual([j["status"] for j in live], ["done", "error", "done", "done"])
        self.assertEqual((await (await self.client.post(url + "/cancel", json={})).json())["jobs"], live)
        await self.client.close()
        restored = [j for j in live if j["status"] == "done"]
        for runtime in ("", "editor"):
            with patch.dict("os.environ", YUKII_RUNTIME=runtime):
                client = await self.start()
                self.assertEqual(await (await client.get(url)).json(), {"jobs": restored})
                if not runtime:
                    self.assertEqual((await client.post("/api/jobs/batch", json=body)).status, 409)
                await client.close()
        self.assertEqual(self.engine.generate.call_count, 4)

    async def test_submission_cancel_preserves_done_and_unrelated_jobs(self):
        token = "d" * 32
        url = "/api/jobs/submissions/" + token
        started, advance = Event(), Event()

        def generate(model, progress, **args):
            if args["seed"] == 11:
                started.set()
                self.assertTrue(advance.wait(5))
            return FakeEngine().generate(model, progress, **args)

        self.engine.generate.side_effect = generate
        try:
            body = dict(self.body, submission_id=token, count=4, seed=10)
            res = await self.client.post("/api/jobs/batch", json=body)
            original = (await res.json())["jobs"]
            self.assertTrue(await asyncio.to_thread(started.wait, 3))
            other = await self.submit_key(seed=14, submission_id="e" * 32)
            for _ in range(2):
                res = await self.client.post(url + "/cancel", json={})
                self.assertEqual(res.status, 200)
                jobs = (await res.json())["jobs"]
                self.assertEqual([j["id"] for j in jobs], [j["id"] for j in original])
                self.assertEqual([j["status"] for j in jobs], ["done", "running", "cancelled", "cancelled"])
                self.assertEqual([j["cancel_requested"] for j in jobs], [False, True, True, True])
        finally:
            advance.set()
        self.assertEqual((await self.wait(other))["status"], "done")
        jobs = (await (await self.client.get(url)).json())["jobs"]
        self.assertEqual([j["status"] for j in jobs], ["done", "cancelled", "cancelled", "cancelled"])
        self.assertEqual([call.kwargs["seed"] for call in self.engine.generate.call_args_list], [10, 11, 14])

    async def test_batch_order_seed_wrap_and_history(self):
        seeds = [2147483645, 2147483646, 2147483647, 0]
        res = await self.client.post("/api/jobs/batch", json=dict(self.body, count=4, seed=seeds[0]))
        self.assertEqual(res.status, 202, await res.text())
        jobs = (await res.json())["jobs"]
        self.assertEqual([job["seed"] for job in jobs], seeds)
        self.assertEqual(len({job["id"] for job in jobs}), 4)
        for job in jobs:
            self.assertEqual((job["status"], job["mode"]), ("queued", "txt2img"))
            self.assertNotIn("count", job)
            done = await self.wait(job["id"])
            self.assertEqual(done["status"], "done")
            self.assertEqual(done["seed"], job["seed"])
            with Image.open(self.out / (job["id"] + ".png")) as im:
                self.assertEqual(json.loads(im.info["YukiiFrame"]), done)
        self.assertEqual([call.kwargs["seed"] for call in self.engine.generate.call_args_list], seeds)
        await self.client.close()
        client = await self.start()
        history = (await (await client.get("/api/jobs")).json())["jobs"]
        self.assertEqual({job["id"]: job["seed"] for job in history},
                         {job["id"]: job["seed"] for job in jobs})

    async def test_batch_invalid_never_enqueues(self):
        buf = io.BytesIO()
        Image.new("RGB", (16, 16)).save(buf, format="PNG")
        uri = "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()
        cases = [self.body, *(dict(self.body, count=value) for value in (None, True, 1, 5, 2.0, "2"))]
        for fields in (dict(seed=True), dict(seed=2147483648), dict(prompt=" "), dict(image="bad"),
                       dict(image=uri, strength=.01), dict(model_id="locked"),
                       dict(model_id="svd", image=uri), dict(model_id="unknown")):
            cases.append(dict(self.body, count=2, **fields))
        for body in cases:
            response = await self.client.post("/api/jobs/batch", json=body)
            self.assertEqual(response.status, 400, body)
            self.assertIn("error", await response.json())
        self.assertEqual(await (await self.client.get("/api/jobs")).json(), {"jobs": []})
        self.engine.generate.assert_not_called()
        self.video.generate.assert_not_called()

    async def test_competing_batches_capacity_and_individual_cancel(self):
        started, advance = Event(), Event()

        def generate(model, progress, **args):
            if args["seed"] == 10:
                started.set()
                self.assertTrue(advance.wait(5))
            return FakeEngine().generate(model, progress, **args)

        self.engine.generate.side_effect = generate
        try:
            active = await self.submit_key(seed=10)
            self.assertTrue(await asyncio.to_thread(started.wait, 3))
            singles = [await self.submit_key(seed=i) for i in (11, 12, 13)]
            # Five slots left. Only one three-image request can be accepted.
            responses = await asyncio.gather(*(
                self.client.post("/api/jobs/batch", json=dict(self.body, count=3, seed=seed))
                for seed in (20, 30)))
            self.assertEqual(sorted(r.status for r in responses), [202, 429])
            accepted = (await next(r for r in responses if r.status == 202).json())["jobs"]
            ids = [job["id"] for job in accepted]
            self.assertEqual(len(ids), 3)
            self.assertEqual((await self.cancel(ids[1], 200))["status"], "cancelled")
            res = await self.client.post("/api/jobs/batch", json=dict(self.body, count=3, seed=40))
            self.assertEqual(res.status, 202)
            more = [job["id"] for job in (await res.json())["jobs"]]
            self.assertEqual((await self.client.post("/api/jobs", json=self.body)).status, 429)
            history = (await (await self.client.get("/api/jobs")).json())["jobs"]
            self.assertCountEqual([job["id"] for job in history], [active, *singles, *ids, *more])
        finally:
            advance.set()
        self.assertEqual((await self.wait(more[-1]))["status"], "done")
        self.assertEqual([call.kwargs["seed"] for call in self.engine.generate.call_args_list],
                         [10, 11, 12, 13, accepted[0]["seed"], accepted[2]["seed"], 40, 41, 42])
        self.assertEqual(list(self.out.glob(ids[1] + ".*")), [])

    async def test_batch_img2img_rolls_back_failed_publication(self):
        buf = io.BytesIO()
        Image.new("RGB", (40, 30), "blue").save(buf, format="PNG")
        uri = "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()
        body = dict(self.body, count=2, seed=10, image=uri, strength=.4)
        replace = Path.replace
        failed = []

        def fail_first_record(path, target):
            if target.parent == self.out and target.suffix == ".json" and not failed:
                failed.append(target.stem)
                raise OSError("disk full")
            return replace(path, target)

        with (patch.object(Path, "replace", fail_first_record),
              patch("server.decode_input", wraps=decode_input) as decode,
              self.assertLogs("yukii", level="ERROR")):
            res = await self.client.post("/api/jobs/batch", json=body)
            self.assertEqual(res.status, 202, await res.text())
            first, second = (await res.json())["jobs"]
            done = await self.wait(second["id"])
            decode.assert_called_once_with(uri)
        self.assertEqual(failed, [first["id"]])
        self.assertEqual((await self.wait(first["id"]))["status"], "error")
        self.assertEqual(list(self.out.rglob(first["id"] + ".*")), [])
        self.assertEqual((done["status"], done["mode"], done["strength"]), ("done", "img2img", .4))
        self.assertNotIn("image", done)
        for field in ("image_url", "input_url"):
            response = await self.client.get(done[field])
            self.assertEqual(response.status, 200)
            with Image.open(io.BytesIO(await response.read())) as im:
                self.assertEqual(im.getpixel((0, 0)), (0, 0, 255))
        await self.client.close()
        client = await self.start()
        self.assertEqual((await (await client.get("/api/jobs")).json())["jobs"], [done])

    async def test_cancel_queued_and_running(self):
        started, advance, finished = Event(), Event(), Event()
        self.addCleanup(advance.set)

        def generate(model, progress, **args):
            if args["seed"] == 10:
                started.set()
                self.assertTrue(advance.wait(5))
                progress(.5)  # a Diffusers step callback
                finished.set()
            return Image.new("RGB", (128, 128))

        self.engine.generate.side_effect = generate
        active = await self.submit_key(seed=10)
        self.assertTrue(await asyncio.to_thread(started.wait, 3))
        pending = [await self.submit_key(seed=i + 20) for i in range(8)]
        full = await self.client.post("/api/jobs", json=self.body)
        self.assertEqual(full.status, 429)
        self.assertEqual((await self.cancel(pending[0], 200))["status"], "cancelled")
        following = await self.submit_key(seed=30)
        for key in pending:
            self.assertEqual((await self.cancel(key, 200))["status"], "cancelled")
        for _ in range(2):
            stopping = await self.cancel(active, 202)
            self.assertTrue(stopping["cancel_requested"])
            self.assertEqual(stopping["status"], "running")
        self.assertEqual((await self.client.post("/api/unload", json={})).status, 409)
        self.assertEqual(self.engine.generate.call_count, 1)
        advance.set()
        self.assertEqual((await self.wait(active))["status"], "cancelled")
        self.assertFalse(finished.is_set())
        self.assertEqual((await self.wait(following))["status"], "done")
        self.assertEqual(self.engine.generate.call_count, 2)
        self.assertEqual(list(self.out.glob(f"{active}.*")), [])
        await self.cancel(active, 200)
        await self.cancel(following, 409)
        await self.cancel("missing", 404)

    async def test_cancel_video_while_encoding(self):
        encoding, finish = Event(), Event()
        self.addCleanup(finish.set)
        buf = io.BytesIO()
        Image.new("RGB", (100, 100)).save(buf, format="PNG")
        uri = "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()

        def encode(ffmpeg, frames, path, fps):
            path.write_bytes(b"staged video")
            encoding.set()
            self.assertTrue(finish.wait(5))

        self.video.generate.return_value = [Image.new("RGB", (1024, 576))] * 14
        with patch("render.tools", return_value=("ffmpeg", "ffprobe")), patch("render.encode_video", encode):
            key = await self.submit_key(model_id="svd", image=uri)
            self.assertTrue(await asyncio.to_thread(encoding.wait, 3))
            await self.cancel(key, 202)
            finish.set()
            job = await self.wait(key)
        self.assertEqual(job["status"], "cancelled")
        self.assertIsNone(job["video_url"])
        self.assertEqual(list(self.out.rglob(f"{key}.*")), [])
        self.assertEqual((await self.client.get(f"/outputs/{key}.mp4")).status, 404)
        await self.client.close()
        client = await self.start()
        self.assertEqual((await (await client.get("/api/jobs")).json())["jobs"], [])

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
        self.video.unload.assert_called_once()
        self.engine.unload.assert_called_once()

    async def test_video_requires_source(self):
        for body in ({}, {"image": "bad"}, {"image": "bad", "steps": 55}):
            res = await self.client.post("/api/jobs", json={"model_id": "svd", **body})
            self.assertEqual(res.status, 400)
        self.video.generate.assert_not_called()

    async def test_motion_parameters_validation(self):
        buf = io.BytesIO()
        Image.new("RGB", (16, 16)).save(buf, format="PNG")
        body = dict(model_id="svd", image="data:image/png;base64," + base64.b64encode(buf.getvalue()).decode())
        invalid = {
            "fps": [True, False, 3, 15, 7.0, None, "7"],
            "motion_bucket_id": [True, False, 0, 256, 1.5, None, "127"],
            "noise_aug_strength": [True, False, -.01, 1.01, None, "0", float("nan"), float("inf"), -float("inf")],
        }
        for field, values in invalid.items():
            for value in values:
                with self.subTest(field=field, value=value):
                    response = await self.client.post("/api/jobs", json={**body, field: value})
                    self.assertEqual(response.status, 400)
                    self.assertIn(field, (await response.json())["error"])
        self.assertEqual((await (await self.client.get("/api/jobs")).json())["jobs"], [])
        self.video.generate.assert_not_called()
        for motion in (dict(fps=4, motion_bucket_id=1, noise_aug_strength=0),
                       dict(fps=14, motion_bucket_id=255, noise_aug_strength=1)):
            params = parameters(dict(body, frames=22, **motion), video=True)
            self.assertEqual(params["frames"], 14)
            self.assertEqual({k: params[k] for k in motion}, motion)
            self.assertTrue(motion.keys().isdisjoint(parameters(dict(self.body, **motion))))

    def test_svd_diffusers_motion_arguments(self):
        from contextlib import nullcontext

        engine = VideoEngine()
        engine._load = Mock()
        engine._pipe = Mock()
        image = Image.new("RGB", (64, 48))
        engine._pipe.return_value.frames = [[image] * 14]
        torch = Mock()
        torch.inference_mode.side_effect = nullcontext
        motion = dict(fps=11, motion_bucket_id=201, noise_aug_strength=.47)
        with patch.dict("sys.modules", torch=torch):
            engine.generate({"path": self.out}, image, 42, 5, lambda _: None, **motion)
            options = engine._pipe.call_args.kwargs
            self.assertEqual(options["num_frames"], 14)
            self.assertEqual({k: options[k] for k in motion}, motion)
            with self.assertRaises(ValueError):
                engine.generate({"path": self.out}, image, 42, 5, lambda _: None, fps=0)
            engine._pipe.assert_called_once()

    async def test_legacy_video_defaults_without_rewriting_metadata(self):
        await self.client.close()
        key = "e" * 32
        legacy = dict(id=key, mode="img2vid", status="done", created_at=42,
                      video_url=f"/outputs/{key}.mp4", fps=7, frames=14)
        sidecar = self.out / f"{key}.json"
        sidecar.write_text(json.dumps(legacy), encoding="utf-8")
        (self.out / f"{key}.mp4").write_bytes(b"legacy")
        client = await self.start()
        job = await (await client.get("/api/jobs/" + key)).json()
        self.assertEqual(job, dict(legacy, motion_bucket_id=127, noise_aug_strength=.02))
        self.assertEqual(json.loads(sidecar.read_bytes()), legacy)

    async def test_video_motion_and_encoded_duration(self):
        try:
            _, probe = render.tools()
        except ValueError as exc:
            self.skipTest(str(exc))
        buf = io.BytesIO()
        frame = Image.new("RGB", (1024, 576), "green")
        frame.save(buf, format="PNG")
        image = "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()
        for fps, size in ((4, (1024, 576)), (10, (576, 1024)), (14, (768, 768))):
            self.video.generate.return_value = [frame.resize(size)] * 14
            motion = dict(fps=fps, motion_bucket_id=221, noise_aug_strength=.36)
            if size != frame.size:
                motion.update(video_size=f"{size[0]}x{size[1]}", image_crop=dict(x=0, y=1, zoom=1.75))
            response = await self.client.post("/api/jobs", json=dict(model_id="svd", image=image, **motion))
            self.assertEqual(response.status, 202, await response.text())
            queued = await response.json()
            key = queued["id"]
            job = await self.wait(key)
            self.assertEqual(job["status"], "done", job["error"])
            metadata = json.loads((self.out / f"{key}.json").read_bytes())
            for record in (queued, self.video.generate.call_args.kwargs, job, metadata):
                self.assertEqual({k: record[k] for k in motion}, motion)
            raw = await asyncio.to_thread(subprocess.check_output, [
                probe, "-v", "error", "-show_entries", "stream=width,height,nb_frames,r_frame_rate,duration",
                "-of", "json", str(self.out / f"{key}.mp4")], timeout=20, creationflags=render.FLAGS)
            stream, = json.loads(raw)["streams"]
            self.assertEqual((stream["width"], stream["height"]), size)
            self.assertEqual(stream["nb_frames"], "14")
            self.assertEqual(stream["r_frame_rate"], f"{fps}/1")
            self.assertAlmostEqual(float(stream["duration"]), 14 / fps, delta=.001)

    async def test_video_job_export_and_restart(self):
        try:
            _, probe = render.tools()
        except ValueError as exc:
            self.skipTest(str(exc))
        buf = io.BytesIO()
        Image.new("RGB", (200, 100), "red").save(buf, format="PNG")
        uri = "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()

        def generate(model, image, seed, steps, progress, **motion):
            self.assertEqual(motion, dict(fps=7, motion_bucket_id=127, noise_aug_strength=.02))
            self.engine.unload.assert_called_once()
            self.assertEqual((model["id"], image.size, seed, steps), ("svd", (200, 100), 12, 8))
            progress(.7)
            return [image.resize((1024, 576))] * 14

        self.video.generate.side_effect = generate
        token = "1" * 32
        res = await self.client.post("/api/jobs", json=dict(
            model_id="svd", seed=12, steps=8, image=uri, submission_id=token))
        self.assertEqual(res.status, 202)
        key = (await res.json())["id"]
        job = await self.wait(key)
        self.assertEqual(job["status"], "done", job["error"])
        self.assertEqual((job["mode"], job["prompt"], job["image_url"]), ("img2vid", "", None))
        self.assertEqual(job["video_url"], f"/outputs/{key}.mp4")
        self.assertEqual(job["input_url"], f"/outputs/{key}.input.png")
        self.assertEqual((await self.client.get(f"/outputs/{key}.png")).status, 404)
        info = await asyncio.to_thread(subprocess.check_output, [
            probe, "-v", "error", "-show_entries", "stream=codec_name,nb_frames,width,height,r_frame_rate",
            "-of", "json", str(self.out / f"{key}.mp4")], timeout=20, creationflags=render.FLAGS)
        self.assertEqual(json.loads(info)["streams"], [dict(codec_name="h264", nb_frames="14",
                         width=1024, height=576, r_frame_rate="7/1")])
        await self.client.close()
        client = await self.start()
        self.assertEqual((await (await client.get("/api/jobs")).json())["jobs"], [job])
        recovered = await client.get("/api/jobs/submissions/" + token)
        self.assertEqual(await recovered.json(), {"jobs": [job]})
        response = await client.get(job["video_url"], headers={"Range": "bytes=0-19"})
        self.assertEqual((response.status, response.content_type), (206, "video/mp4"))
        self.assertIn(b"ftyp", await response.read())
        self.assertEqual((await client.get(job["input_url"])).status, 200)

        export = await client.post("/api/exports", json=dict(
            width=256, height=144, fps=24, clips=[dict(url=job["video_url"], kind="video",
                                                       start=.2, duration=1)]))
        self.assertEqual(export.status, 202)
        state = await export.json()
        async with asyncio.timeout(20):
            while state["status"] in ("queued", "running"):
                await asyncio.sleep(.03)
                state = await (await client.get("/api/exports/" + state["id"])).json()
        self.assertEqual(state["status"], "done", state["error"])

        self.client = client
        res = await client.post("/api/jobs", json=self.body)
        self.assertEqual((await self.wait((await res.json())["id"]))["status"], "done")
        self.video.unload.assert_called_once()


class RuntimeDiscovery(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.enterContext(patch.dict("os.environ", YUKII_RUNTIME=""))
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.out = Path(tmp.name)
        self.items = [dict(id="image", ready=True, capability="image", path="private"),
                      dict(id="broken", ready=False, capability="video", reason="missing unet")]
        self.svd = dict(id="svd", ready=True, capability="video", path="private")
        self.enterContext(patch("server.scan", side_effect=lambda roots: list(self.items)))
        self.enterContext(patch("server.gpu_info", return_value={"name": "visible GPU"}))
        self.video = Mock()

    async def start(self):
        client = TestClient(TestServer(create_app([], self.out, video=self.video)))
        await client.start_server()
        self.addAsyncCleanup(client.close)
        return client

    async def inventory(self, client):
        response = await client.get("/api/models")
        self.assertEqual(response.status, 200)
        return {m["id"]: m for m in (await response.json())["models"]}

    async def test_device_refresh_tracks_resident_model_without_rescanning_or_exposing_paths(self):
        self.video.loaded_path = Path("private")
        item = dict(self.items[0], id="video", capability="video", ready=False)
        self.items[:] = [item, dict(item, id="other", path="other")]
        client = await self.start()
        inventory = await self.inventory(client)
        self.assertTrue(inventory["video"]["loaded"])
        self.assertFalse(inventory["other"]["loaded"])
        with patch("server.scan", side_effect=AssertionError("unexpected disk scan")):
            status = await (await client.get("/api/device")).json()
            self.assertEqual(status, {"loaded": ["video"], "gpu": {"name": "visible GPU"}})
            self.video.loaded_path = None
            self.assertEqual((await (await client.get("/api/device")).json())["loaded"], [])

    def test_cuda_probe_uses_pytorch_and_hides_driver_details(self):
        torch = Mock()
        with patch.dict("sys.modules", torch=torch):
            torch.version.cuda = None
            self.assertIn("CUDA", cuda_problem())
            torch.cuda.is_available.assert_not_called()
            torch.version.cuda = "13.0"
            torch.cuda.is_available.return_value = False
            self.assertIn("CUDA", cuda_problem())
            torch.cuda.is_available.return_value = True
            self.assertEqual(cuda_problem(), "")
            torch.cuda.is_available.side_effect = RuntimeError("private driver details")
            problem = cuda_problem()
            self.assertIn("CUDA", problem)
            self.assertNotIn("private", problem)

    async def test_cpu_probe_only_on_complete_video_discovery(self):
        with patch("server.cuda_problem", return_value="SVD requires CUDA") as probe:
            client = await self.start()
            before = await self.inventory(client)
            self.assertTrue(before["image"]["ready"])
            self.assertEqual(before["broken"]["reason"], "missing unet")
            probe.assert_not_called()
            self.items.append(self.svd)
            for _ in range(2):
                models = await self.inventory(client)
                self.assertTrue(models["image"]["ready"])
                self.assertFalse(models["svd"]["ready"])
                self.assertNotIn("checking", models["svd"])
                self.assertNotIn("path", models["svd"])
                self.assertEqual(models["svd"]["reason"], "SVD requires CUDA")
            response = await client.post("/api/jobs", json={"model_id": "svd"})
            self.assertEqual(response.status, 400)
            self.assertEqual((await response.json())["error"], "SVD requires CUDA")
            self.video.generate.assert_not_called()
            probe.assert_called_once()

    async def test_cold_probe_shared_without_blocking_startup_or_inventory(self):
        started, release = Event(), Event()

        def check():
            started.set()
            if not release.wait(5):
                raise RuntimeError("startup or inventory blocked waiting for CUDA")
            return ""

        self.items.append(self.svd)
        with patch("server.cuda_problem", side_effect=check) as probe:
            try:
                client = await asyncio.wait_for(self.start(), 2)
                self.assertTrue(await asyncio.to_thread(started.wait, 1))
                status = await client.get("/api/health")
                self.assertEqual(status.status, 200)
                first, second = await asyncio.wait_for(asyncio.gather(
                    self.inventory(client), self.inventory(client)), 2)
                for models in (first, second):
                    self.assertFalse(models["svd"]["ready"])
                    self.assertTrue(models["svd"]["checking"])
                    self.assertTrue(models["image"]["ready"])
                    self.assertEqual(models["broken"]["reason"], "missing unet")
                response = await client.post("/api/jobs", json={"model_id": "svd"})
                self.assertEqual(response.status, 400)
                self.assertIn("CUDA", (await response.json())["error"])
            finally:
                release.set()
            models = await self.inventory(client)
            self.assertTrue(models["svd"]["ready"])
            self.assertNotIn("checking", models["svd"])
            self.video.generate.assert_not_called()
            probe.assert_called_once()

    @patch.dict("os.environ", YUKII_RUNTIME="editor")
    async def test_editor_has_no_inference_or_gpu_probes(self):
        self.items.append(self.svd)
        imports = []
        original = __import__

        def track_import(name, *args, **kwargs):
            if name.split(".", 1)[0] in ("torch", "diffusers"):
                imports.append(name)
                raise ImportError("Inference libraries must not be used in the editor")
            return original(name, *args, **kwargs)

        with (patch("builtins.__import__", track_import), patch("server.cuda_problem") as cuda,
              patch("server.gpu_info") as gpu):
            client = await self.start()
            for key in ("image", "svd"):
                # Neither a direct request before discovery nor a rescan can run a job.
                response = await client.post("/api/jobs", json={"model_id": key, "prompt": "test"})
                self.assertEqual(response.status, 400)
                self.assertIn("仅编辑", (await response.json())["error"])
                response = await client.post("/api/jobs/batch", json={"model_id": key, "prompt": "test", "count": 2})
                self.assertEqual(response.status, 400)
                self.assertIn("仅编辑", (await response.json())["error"])
                models = await self.inventory(client)
                self.assertEqual(set(models), {"image", "svd", "broken"})
                for entry in models.values():
                    self.assertFalse(entry["ready"])
                    self.assertIn("仅编辑", entry["reason"])
                    self.assertNotIn("checking", entry)
                    self.assertNotIn("path", entry)
            self.assertIs((await (await client.get("/api/models")).json())["editor_only"], True)
            self.assertEqual(await (await client.get("/api/jobs")).json(), {"jobs": []})
            self.assertEqual(await (await client.post("/api/unload", json={})).json(), {"released": False})
            self.assertEqual((await client.get("/api/health")).status, 200)
            self.assertEqual((await client.post("/api/projects", json={
                "title": "editor", "document": {"nodes": []}})).status, 201)
            self.assertTrue(self.svd["ready"])  # Caller-owned catalog data remains unchanged.
            self.video.generate.assert_not_called()
            self.video.unload.assert_not_called()
            cuda.assert_not_called()
            gpu.assert_not_called()
            self.assertEqual(imports, [])
