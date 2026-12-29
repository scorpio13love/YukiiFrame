"""Queue, publication and recovery for cumulative SVD versions, without a GPU."""
import asyncio
import base64
import io
import json
from pathlib import Path
import subprocess
import tempfile
from threading import Barrier, Event
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import weakref

from aiohttp.test_utils import TestClient, TestServer
from PIL import Image

import render
from server import create_app, decode_input


SEQUENCE = "/api/jobs/sequence"
TOKEN = "ab01" * 8
RECEIPT = "/api/jobs/submissions/" + TOKEN
SIZE = (64, 36)


class SequenceTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.out = Path(tmp.name)
        self.enterContext(patch.dict("os.environ", YUKII_RUNTIME=""))
        self.enterContext(patch("server.scan", return_value=[
            dict(id="svd", name="video", capability="video", ready=True),
            dict(id="sd", name="image", capability="image", ready=True)]))
        self.enterContext(patch("server.cuda_problem", return_value=""))
        self.enterContext(patch("server.gpu_info", return_value={}))
        self.enterContext(patch("video_engine.SIZE", SIZE))
        self.real_tools, self.real_encode = render.tools, render.encode_video
        self.enterContext(patch("render.tools", return_value=("encoder", "probe")))
        self.enterContext(patch("render.encode_video", self.encode))
        self.calls, self.encoded, self.frames = [], [], []
        self.on_encode = None
        self.video = SimpleNamespace(generate=self.generate, unload=lambda: False)
        buf = io.BytesIO()
        Image.new("RGB", (19, 25), "blue").save(buf, format="PNG")
        self.body = dict(model_id="svd", count=4, seed=2147483646, submission_id=TOKEN, steps=8,
                         image="data:image/png;base64," + base64.b64encode(buf.getvalue()).decode(),
                         image_fit="contain", fps=11, motion_bucket_id=37, noise_aug_strength=.35)
        self.single = dict(model_id="svd", image=self.body["image"], seed=42)
        await self.start()

    async def start(self):
        engine = SimpleNamespace(unload=lambda: False)
        app = create_app([], self.out, engine=engine, video=self.video)
        self.client = TestClient(TestServer(app))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)

    def generate(self, model, image, seed, steps, progress, **options):
        previous = bool(self.frames and image is self.frames[-1]())
        self.calls.append((seed, previous, image.size, steps, options))
        progress(.5)
        base = 20 * len(self.calls)
        size = (576, 1024) if options.get("video_size") == "576x1024" else SIZE
        frames = [Image.new("RGB", size, (base + i, 16, 48)) for i in range(14)]
        self.frames.extend(weakref.ref(frame) for frame in frames)
        return frames

    def encode(self, ffmpeg, frames, path, fps):
        self.encoded.append(([f.getpixel((0, 0))[0] for f in frames], fps))
        if self.on_encode:
            self.on_encode(frames, path, fps)
        else:
            path.write_bytes(b"staged")

    async def post(self, url, body, status=202):
        response = await self.client.post(url, json=body)
        self.assertEqual(response.status, status, await response.text())
        return await response.json()

    async def receipt(self):
        return (await (await self.client.get(RECEIPT)).json())["jobs"]

    async def wait(self, job):
        async with asyncio.timeout(20):
            while True:
                result = await (await self.client.get("/api/jobs/" + job["id"])).json()
                if result["status"] not in ("queued", "running"):
                    return result
                await asyncio.sleep(.01)

    async def test_continuity_original_input_and_restart(self):
        with patch("server.decode_input", wraps=decode_input) as decode:
            jobs = (await self.post(SEQUENCE, self.body))["jobs"]
            decode.assert_called_once_with(self.body["image"])
        self.assertEqual([j["status"] for j in jobs], ["queued"] * 4)
        self.assertEqual([j["submission_index"] for j in jobs], [0, 1, 2, 3])
        self.assertEqual([j["segments"] for j in jobs], [1, 2, 3, 4])
        self.assertEqual([j["frames"] for j in jobs], [14, 27, 40, 53])
        seeds = [2147483646, 2147483647, 0, 1]
        self.assertEqual([j["segment_seed"] for j in jobs], seeds)
        self.assertEqual((await self.wait(jobs[-1]))["status"], "done")
        done = await self.receipt()
        self.assertEqual([j["id"] for j in done], [j["id"] for j in jobs])
        options = {k: self.body[k] for k in ("fps", "motion_bucket_id", "noise_aug_strength", "image_fit")}
        expected = []
        for i, job in enumerate(done):
            self.assertEqual((job["status"], job["seed"], job["segment_count"]), ("done", seeds[0], 4))
            self.assertEqual(self.calls[i], (seeds[i], i > 0, SIZE if i else (19, 25), 8, options))
            base = (i + 1) * 20
            expected.extend(range(base + int(i > 0), base + 14))
            self.assertEqual(self.encoded[i], (expected, 11))
            self.assertEqual(json.loads((self.out / (job["id"] + ".json")).read_bytes()), job)
            with Image.open(self.out / (job["id"] + ".input.png")) as source:
                self.assertEqual((source.size, source.getpixel((0, 0))), ((19, 25), (0, 0, 255)))
            self.assertNotIn("image", job)
        self.assertFalse(any(ref() is not None for ref in self.frames))
        await self.client.close()
        await self.start()
        self.assertEqual(await self.receipt(), done)
        await self.post(SEQUENCE, self.body, 409)
        self.assertEqual(len(self.calls), 4)

    async def test_portrait_crop_applied_once_and_retained_on_every_version(self):
        crop = dict(x=1, y=.3, zoom=2.5)
        body = dict(self.body, count=2, image_fit="cover", image_crop=crop, video_size="576x1024")
        jobs = (await self.post(SEQUENCE, body))["jobs"]
        result = await self.wait(jobs[-1])
        self.assertEqual(result["status"], "done", result.get("error"))
        first, second = self.calls
        self.assertEqual(first[4]["image_crop"], crop)
        self.assertEqual(second[1:3], (True, (576, 1024)))
        self.assertNotIn("image_crop", second[4])
        self.assertEqual(second[4]["video_size"], "576x1024")
        await self.client.close()
        await self.start()
        recovered = await self.receipt()
        self.assertEqual(len(recovered), 2)
        for job in jobs + recovered:
            self.assertEqual((job["width"], job["height"]), (576, 1024))
            self.assertEqual(job["image_crop"], crop)
            self.assertEqual(job["video_size"], "576x1024")

    async def test_wrong_native_dimensions_never_encoded(self):
        body = dict(self.body, video_size="768x768")
        frames = [Image.new("RGB", (1024, 576))] * 14
        with patch.object(self.video, "generate", return_value=frames), self.assertLogs("yukii", level="ERROR"):
            jobs = (await self.post(SEQUENCE, body))["jobs"]
            result = await self.wait(jobs[0])
        self.assertEqual(result["status"], "error")
        self.assertIn("分辨率", result["error"])
        self.assertFalse(self.encoded)

    async def test_ffmpeg_frame_counts_and_duration(self):
        try:
            ffmpeg, probe = self.real_tools()
        except ValueError as exc:
            self.skipTest(str(exc))
        self.on_encode = lambda frames, path, fps: self.real_encode(ffmpeg, frames, path, fps)
        jobs = (await self.post(SEQUENCE, self.body))["jobs"]
        self.assertEqual((await self.wait(jobs[-1]))["status"], "done")
        for job in jobs:
            data = await asyncio.to_thread(subprocess.check_output, [
                probe, "-v", "error", "-show_entries", "stream=nb_frames,r_frame_rate,duration",
                "-of", "json", str(self.out / (job["id"] + ".mp4"))], timeout=10, creationflags=render.FLAGS)
            stream, = json.loads(data)["streams"]
            self.assertEqual((int(stream["nb_frames"]), stream["r_frame_rate"]), (job["frames"], "11/1"))
            self.assertAlmostEqual(float(stream["duration"]), job["frames"] / 11, delta=.001)

    async def test_reject_invalid_and_untrusted_fields(self):
        await self.post(SEQUENCE, self.single, 400)
        for count in (None, True, 1, 2.0, "3", 5):
            await self.post(SEQUENCE, dict(self.body, count=count), 400)
        for invalid in (dict(model_id="sd", prompt="image"), dict(image="bad"), dict(image=None),
                        dict(submission_id="bad"), dict(image_fit="stretch"), dict(fps=15), dict(seed=-1)):
            await self.post(SEQUENCE, {**self.body, **invalid}, 400)
        for field in ("segments", "segment_count"):
            await self.post("/api/jobs", {**self.single, field: 2}, 400)
            await self.post("/api/jobs/batch", dict(model_id="sd", prompt="x", count=2, **{field: 2}), 400)
        self.assertEqual((await self.client.get(RECEIPT)).status, 404)
        self.assertEqual(await (await self.client.get("/api/jobs")).json(), {"jobs": []})
        self.assertEqual(self.calls, [])

    async def test_concurrent_duplicate_fifo_capacity_and_queued_cancellation(self):
        started, release, barrier = Event(), Event(), Barrier(2)

        def encode(frames, path, fps):
            path.write_bytes(b"video")
            started.set()
            self.assertTrue(release.wait(5))

        def decode(uri):
            barrier.wait(4)
            return decode_input(uri)

        self.on_encode = encode
        try:
            await self.post("/api/jobs", self.single)
            self.assertTrue(await asyncio.to_thread(started.wait, 3))
            with patch("server.decode_input", decode):
                results = await asyncio.gather(*(self.client.post(SEQUENCE, json=self.body) for _ in range(2)))
            self.assertEqual(sorted(r.status for r in results), [202, 409])
            queued = (await self.post(SEQUENCE, dict(self.single, count=3)))["jobs"]
            next_body = dict(self.single, seed=18, count=2, submission_id="b" * 32)
            await self.post(SEQUENCE, next_body, 429)
            await self.post("/api/jobs/" + queued[1]["id"] + "/cancel", {}, 200)
            self.assertEqual([(await self.wait(j))["status"] for j in queued], ["cancelled"] * 3)
            more = (await self.post(SEQUENCE, next_body))["jobs"]
        finally:
            release.set()
        self.assertEqual((await self.wait(more[-1]))["status"], "done")
        self.assertEqual([c[0] for c in self.calls], [42, 2147483646, 2147483647, 0, 1, 18, 19])
        self.assertEqual([c[1] for c in self.calls], [False, False, True, True, True, False, True])

    async def check_cancel(self, by_receipt):
        started, release = Event(), Event()

        def encode(frames, path, fps):
            path.write_bytes(b"video")
            if len(frames) == 27:
                started.set()
                self.assertTrue(release.wait(5))

        self.on_encode = encode
        try:
            jobs = (await self.post(SEQUENCE, self.body))["jobs"]
            self.assertTrue(await asyncio.to_thread(started.wait, 3))
            other = await self.post("/api/jobs", self.single)
            if by_receipt:
                await self.post(RECEIPT + "/cancel", {}, 200)
            else:
                await self.post("/api/jobs/" + jobs[1]["id"] + "/cancel", {})
            self.assertEqual([j["cancel_requested"] for j in await self.receipt()], [False, True, True, True])
        finally:
            release.set()
        self.assertEqual((await self.wait(other))["status"], "done")
        await self.check_stopped("cancelled")

    async def check_stopped(self, status):
        jobs = await self.receipt()
        self.assertEqual([j["status"] for j in jobs], ["done", status, "cancelled", "cancelled"])
        for job in jobs[1:]:
            self.assertFalse(list(self.out.rglob(job["id"] + ".*")))
        await self.client.close()
        await self.start()
        self.assertEqual(await self.receipt(), jobs[:1])
        await self.post(SEQUENCE, self.body, 409)

    async def test_single_cancel_during_encoding(self):
        await self.check_cancel(False)

    async def test_submission_cancel_during_encoding(self):
        await self.check_cancel(True)

    async def test_incomplete_segment_stops_sequence(self):
        def truncated(**args):
            result = self.generate(**args)
            return result[:-1] if len(self.calls) == 2 else result

        self.video.generate = truncated
        with self.assertLogs("yukii", level="ERROR"):
            jobs = (await self.post(SEQUENCE, self.body))["jobs"]
            self.assertEqual((await self.wait(jobs[1]))["status"], "error")
        self.assertEqual((len(self.calls), len(self.encoded)), (2, 1))
        await self.check_stopped("error")

    async def test_failed_publication_keeps_previous_and_unrelated_jobs(self):
        replace = Path.replace

        def publish(path, target):
            if target.parent == self.out and target.suffix == ".json" and len(self.calls) == 2:
                raise OSError("disk full")
            return replace(path, target)

        with patch.object(Path, "replace", publish), self.assertLogs("yukii", level="ERROR"):
            await self.post(SEQUENCE, self.body)
            other = await self.post("/api/jobs", self.single)
            self.assertEqual((await self.wait(other))["status"], "done")
        self.assertEqual([c[0] for c in self.calls], [2147483646, 2147483647, 42])
        await self.check_stopped("error")
