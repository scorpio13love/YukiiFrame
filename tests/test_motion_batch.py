"""Independent SVD motion comparisons using the real FIFO and mock inference."""
import asyncio
import base64
import io
import tempfile
import unittest
from pathlib import Path
from threading import Event
from types import SimpleNamespace
from unittest.mock import patch

from aiohttp.test_utils import TestClient, TestServer
from PIL import Image

from server import create_app, decode_input


MOTION = "/api/jobs/motion"
TOKEN = "abcd" * 8
RECEIPT = "/api/jobs/submissions/" + TOKEN
SIZE = (32, 18)


def frame(animated=False):
    buf = io.BytesIO()
    blue = Image.new("RGB", SIZE, "blue")
    red = Image.new("RGB", SIZE, "red")
    blue.save(buf, format="PNG", save_all=animated, append_images=[red] if animated else [])
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()


class MotionTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.out = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.dict("os.environ", YUKII_RUNTIME=""))
        self.enterContext(patch("server.scan", return_value=[
            dict(id="svd", name="video", capability="video", ready=True),
            dict(id="sd", name="image", capability="image", ready=True)]))
        self.enterContext(patch("server.cuda_problem", return_value=""))
        self.enterContext(patch("server.gpu_info", return_value={}))
        self.enterContext(patch("video_engine.SIZE", SIZE))
        self.enterContext(patch("render.tools", return_value=("encoder", "probe")))
        self.enterContext(patch("render.encode_video", self.encode))
        self.calls, self.encoded = [], []
        self.gate, self.entered = Event(), Event()
        self.gate.set()
        self.body = dict(model_id="svd", count=3, seed=1234, submission_id=TOKEN, steps=9,
                         image=frame(), image_crop=dict(x=.4, y=.3, zoom=2), fps=11,
                         motion_bucket_id=71, noise_aug_strength=.23,
                         axis="motion_bucket_id", values=[255, 1, 137])
        await self.start()

    async def start(self):
        video = SimpleNamespace(generate=self.generate, unload=lambda: False)
        app = create_app([], self.out, engine=SimpleNamespace(unload=lambda: False), video=video)
        self.client = TestClient(TestServer(app))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)
        self.addCleanup(self.gate.set)
        await self.client.get("/api/models")

    def generate(self, model, image, progress, **options):
        self.calls.append((image, options))
        self.entered.set()
        self.gate.wait(5)
        progress(.8)
        return [Image.new("RGB", SIZE, "red")] * 14

    def encode(self, ffmpeg, frames, path, fps):
        self.encoded.append((len(frames), fps))
        path.write_bytes(b"encoded")

    async def post(self, body, status=202, route=MOTION):
        response = await self.client.post(route, json=body)
        self.assertEqual(response.status, status, await response.text())
        return await response.json()

    async def complete(self, route=RECEIPT):
        async with asyncio.timeout(10):
            while True:
                rows = (await (await self.client.get(route)).json())["jobs"]
                if all(j["status"] not in ("running", "queued") for j in rows):
                    return rows
                await asyncio.sleep(.01)

    async def test_same_source_actual_options_and_restart_with_gap(self):
        with patch("server.decode_input", wraps=decode_input) as decode:
            jobs = (await self.post(self.body))["jobs"]
            self.assertEqual(decode.call_count, 1)
        self.assertEqual([j["submission_index"] for j in jobs], [0, 1, 2])
        self.assertEqual([j["motion_bucket_id"] for j in jobs], self.body["values"])
        self.assertEqual([j["seed"] for j in jobs], [1234] * 3)
        done = await self.complete()
        self.assertEqual([j["status"] for j in done], ["done"] * 3)
        self.assertEqual(self.encoded, [(14, 11)] * 3)
        for i, (image, options) in enumerate(self.calls):
            self.assertIs(image, self.calls[0][0])
            self.assertEqual(image.getpixel((0, 0)), (0, 0, 255))
            self.assertEqual(options, dict(seed=1234, steps=9, fps=11, image_crop=self.body["image_crop"],
                                           motion_bucket_id=self.body["values"][i], noise_aug_strength=.23))
            self.assertNotIn("segment_seed", done[i])
            self.assertNotIn("segments", done[i])
            self.assertEqual(done[i]["frames"], 14)
            self.assertEqual((await self.client.get(done[i]["video_url"])).status, 200)
        await self.post(self.body, 409)
        await self.client.close()
        (self.out / (jobs[1]["id"] + ".mp4")).unlink()
        await self.start()
        self.assertEqual(await self.complete(), [done[0], done[2]])
        await self.post(self.body, 409)
        self.assertEqual(len(self.calls), 3)

    async def test_seed_and_noise_sweeps(self):
        for axis, values in [("seed", [2147483647, 0]), ("noise_aug_strength", [0, .4, .01, 1])]:
            body = dict(self.body, count=len(values), axis=axis, values=values)
            del body["submission_id"]
            queued = (await self.post(body))["jobs"]
            rows = await self.complete("/api/jobs/submissions/" + queued[0]["submission_id"])
            self.assertEqual([j["id"] for j in queued], [j["id"] for j in rows])
            for i, job in enumerate(rows):
                self.assertEqual(job["status"], "done")
                for key in ("seed", "noise_aug_strength", "motion_bucket_id"):
                    self.assertEqual(job[key], values[i] if key == axis else body[key])
                    self.assertEqual(job[key], self.calls[i][1][key])
            self.calls.clear()

    async def test_validation_is_atomic_and_motion_fields_are_exclusive(self):
        for changes in [
            dict(model_id="sd", prompt="x"), dict(image=None), dict(image=frame(True)),
            dict(count=True), dict(count=1), dict(count=5), dict(count=3.0),
            dict(axis="fps"), dict(axis=[]), dict(values=None), dict(values="123"), dict(values=[1, 2]),
            dict(values=[1, 2, 1]), dict(values=[1, 2, False]), dict(values=[1, 2, 3.0]),
            dict(values=[1, 2, 0]), dict(values=[1, 2, 256]), dict(values=[1, 2, {}]),
            dict(axis="seed", values=[0, 1, -1]), dict(axis="seed", values=[1, 2, 2**31]),
            dict(axis="noise_aug_strength", values=[.1, .2, float("nan")]),
            dict(axis="noise_aug_strength", values=[.1, .2, 1.1]),
            dict(axis="noise_aug_strength", values=[.1, 1, 1.0]),
            dict(segments=1), dict(segment_count=2), dict(motion_bucket_id=-1),
        ]:
            with self.subTest(changes=changes):
                await self.post(dict(self.body, **changes), 400)
        for route in ("/api/jobs", "/api/jobs/sequence", "/api/jobs/batch"):
            for key in ("axis", "values"):
                body = self.body.copy()
                del body[key]
                if route.endswith("/batch"):
                    body.update(model_id="sd", prompt="still")
                await self.post(body, 400, route)
        self.assertEqual((await self.client.get(RECEIPT)).status, 404)
        self.assertEqual(self.calls, [])

    async def test_capacity_duplicate_and_cancel_in_flight(self):
        self.gate.clear()
        first = dict(self.body, count=4, values=[11, 33, 55, 77])
        await self.post(first)
        self.assertTrue(await asyncio.to_thread(self.entered.wait, 2))
        await self.post(first, 409)
        await self.post(dict(first, submission_id="2" * 32))
        await self.post(dict(self.body, submission_id="3" * 32), 429)
        self.assertEqual((await self.client.get("/api/jobs/submissions/" + "3" * 32)).status, 404)
        await self.post({}, 200, "/api/jobs/submissions/" + "2" * 32 + "/cancel")
        await self.post({}, 200, RECEIPT + "/cancel")
        self.gate.set()
        self.assertEqual([j["status"] for j in await self.complete()], ["cancelled"] * 4)
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(self.encoded, [])
        self.assertEqual(list(self.out.glob("*.json")), [])
