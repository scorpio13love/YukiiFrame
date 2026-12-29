"""SVD input geometry and persisted framing. No model files or GPU required."""
import asyncio
import base64
from contextlib import nullcontext
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

from aiohttp.test_utils import TestClient, TestServer
from PIL import Image, ImageDraw, ImageOps, ImageStat

from server import create_app, parameters
from video_engine import FRAMES, SIZE, VideoEngine, first_frame, generation_options


class FramingTest(unittest.TestCase):
    def test_crop_uses_fractional_source_coordinates_after_orientation(self):
        image = Image.new("RGB", (8, 16))
        image.putdata([(x * 30, y * 16, 0) for y in range(16) for x in range(8)])
        image.getexif()[274] = 6
        oriented = image.transpose(Image.Transpose.ROTATE_270)
        # 16x8 source -> 4.5x8 visible -> 2.25x4 zoomed, 13.75x4 travel.
        for x, y in [(0, 0), (.25, .375), (1, 1)]:
            left, top = 13.75 * x, 4 * y
            expected = oriented.resize((576, 1024), Image.Resampling.LANCZOS,
                                       box=(left, top, left + 2.25, top + 4))
            actual = first_frame(image, video_size="576x1024", image_crop=dict(x=x, y=y, zoom=2))
            self.assertEqual(actual.tobytes(), expected.tobytes())
        self.assertEqual(image.getexif()[274], 6)

    def test_native_dimensions_reach_pipeline_and_contain(self):
        image = Image.new("RGB", (768, 384), "white")
        image.paste("red", (0, 0, 100, 384))
        engine, torch = VideoEngine(), Mock()
        engine._load, engine._pipe = Mock(), Mock()
        torch.inference_mode.side_effect = nullcontext
        with patch.dict("sys.modules", torch=torch):
            for name, size in (("576x1024", (576, 1024)), ("768x768", (768, 768)), ("1024x576", SIZE)):
                engine._pipe.return_value.frames = [[Image.new("RGB", size)] * FRAMES]
                engine.generate({"path": Path(__file__).parent}, image, 1, 2, lambda _: None,
                                video_size=name, image_crop=dict(x=0, y=1, zoom=4))
                args = engine._pipe.call_args.kwargs
                self.assertEqual((args["width"], args["height"]), size)
                self.assertEqual(args["image"].size, size)
                self.assertEqual(args["image"].getpixel((10, 10)), (255, 0, 0))
                self.assertTrue({"image_crop", "video_size"}.isdisjoint(args))
                contain = first_frame(image, "contain", video_size=name)
                self.assertEqual(contain.size, size)
                self.assertEqual(contain.getpixel((10, size[1] // 2)), (255, 0, 0))
                self.assertLess(contain.getpixel((10, 10))[0], 180)

    def test_explicit_defaults_and_strict_framing_options(self):
        body = dict(model_id="svd", image="fixture")
        crop = dict(x=.5, y=.5, zoom=1)
        self.assertTrue({"video_size", "image_crop"}.isdisjoint(parameters(body, video=True)))
        for name, size in (("576x1024", (576, 1024)), ("768x768", (768, 768)), ("1024x576", SIZE)):
            job = parameters(dict(body, video_size=name, image_crop=crop, width=256, height=256), video=True)
            self.assertEqual((job["width"], job["height"]), size)
            self.assertEqual((job["video_size"], job["image_crop"]), (name, crop))
            self.assertNotIn("image_fit", job)
        for value in (None, 1, True, {}, [], "768x768 ", "576X1024", "1024x1024"):
            with self.assertRaisesRegex(ValueError, "video_size"):
                generation_options(dict(video_size=value))
        for value in (None, False, [], "center", {}, dict(x=1, y=1), dict(crop, t=0)):
            with self.assertRaisesRegex(ValueError, "image_crop"):
                generation_options(dict(image_crop=value))
        for key in crop:
            for bad in (False, True, None, [], "1", float("inf"), float("nan"), -.1,
                        .999 if key == "zoom" else 1.001, 4.001):
                with self.subTest(key=key, value=bad), self.assertRaisesRegex(ValueError, "image_crop"):
                    generation_options(dict(image_crop={**crop, key: bad}))
        with self.assertRaisesRegex(ValueError, "image_crop"):
            first_frame(Image.new("RGB", (8, 8)), "contain", image_crop=crop)

    def test_square_keeps_both_markers_on_a_dim_blurred_copy(self):
        image = Image.new("RGB", (576, 576), "white")
        draw = ImageDraw.Draw(image)
        for y in range(0, 576, 16):
            draw.rectangle((0, y, 575, y + 7), fill=(64, 136, 192))
        draw.rectangle((0, 0, 575, 39), fill="red")
        draw.rectangle((0, 536, 575, 575), fill="blue")
        cover = first_frame(image)
        expected = ImageOps.fit(image, SIZE, method=Image.Resampling.LANCZOS)
        self.assertEqual(cover.tobytes(), expected.tobytes())
        self.assertEqual(first_frame(image, "cover").tobytes(), cover.tobytes())

        framed = first_frame(image, "contain")
        self.assertEqual((framed.mode, framed.size), ("RGB", (1024, 576)))
        self.assertEqual(framed.crop((224, 0, 800, 576)).tobytes(), image.tobytes())
        self.assertEqual(framed.getpixel((512, 24)), (255, 0, 0))
        self.assertEqual(framed.getpixel((512, 552)), (0, 0, 255))
        for area in [(24, 112, 200, 464), (824, 112, 1000, 464)]:
            before, after = (ImageStat.Stat(frame.crop(area)) for frame in (cover, framed))
            self.assertGreater(before.stddev[0], 75)
            self.assertLess(max(after.stddev), 4)
            for src, dst in zip(before.mean, after.mean):
                self.assertGreater(dst, src * .35)
                self.assertLess(dst, src * .7)
            self.assertLess(after.mean[0], after.mean[2])  # Retain the source tint.

    def test_panorama_and_extreme_aspect_ratios(self):
        image = Image.new("RGB", (1024, 256), "white")
        image.paste("red", (0, 0, 64, 256))
        image.paste("blue", (960, 0, 1024, 256))
        framed = first_frame(image, "contain")
        self.assertEqual(framed.crop((0, 160, 1024, 416)).tobytes(), image.tobytes())
        self.assertEqual(first_frame(image).getpixel((0, 288)), (255, 255, 255))
        for y in [0, 159, 416, 575]:
            self.assertTrue(0 < framed.getpixel((512, y))[0] < 200)
        for size in [(1, 2048), (2048, 1)]:
            thin = first_frame(Image.new("RGB", size, "red"), "contain")
            self.assertEqual(thin.getpixel((511, 287)), (255, 0, 0))

    def test_pipeline_gets_oriented_rgb_pixels_not_a_diffusers_option(self):
        image = Image.new("RGBA", (1024, 576), "white")
        image.paste("red", (0, 0, 128, 576))
        image.paste("blue", (896, 0, 1024, 576))
        image.getexif()[274] = 6  # 90 degrees clockwise: left and right become top and bottom.
        engine, torch = VideoEngine(), Mock()
        engine._load, engine._pipe = Mock(), Mock()
        engine._pipe.return_value.frames = [[image] * FRAMES]
        torch.inference_mode.side_effect = nullcontext
        with patch.dict("sys.modules", torch=torch):
            args = ({"path": Path(__file__).parent}, image, 42, 4, lambda _: None)
            engine.generate(*args, image_fit="contain")
            options = engine._pipe.call_args.kwargs
            self.assertNotIn("image_fit", options)
            frame = options["image"]
            self.assertEqual((frame.size, frame.mode), (SIZE, "RGB"))
            self.assertEqual(frame.getpixel((512, 16)), (255, 0, 0))
            self.assertEqual(frame.getpixel((512, 560)), (0, 0, 255))
            self.assertEqual(image.getexif()[274], 6)
            with self.assertRaisesRegex(ValueError, "image_fit"):
                engine.generate(*args, image_fit=None)
            engine._pipe.assert_called_once()

    def test_cover_stays_implicit_unless_requested(self):
        body = dict(model_id="svd", image="fixture")
        self.assertNotIn("image_fit", parameters(body, video=True))
        for mode in ("cover", "contain"):
            with self.subTest(mode=mode):
                self.assertEqual(parameters(dict(body, image_fit=mode), video=True)["image_fit"], mode)


class FramingApiTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.output = Path(tmp.name)
        self.enterContext(patch.dict("os.environ", YUKII_RUNTIME=""))
        self.enterContext(patch("server.scan", return_value=[
            dict(id="svd", name="Video", capability="video", ready=True),
            dict(id="sd", name="Image", capability="image", ready=True),
        ]))
        self.enterContext(patch("server.cuda_problem", return_value=""))
        self.enterContext(patch("server.gpu_info", return_value={}))
        self.enterContext(patch("render.tools", return_value=("mock", "mock")))
        self.enterContext(patch("render.encode_video", lambda _, frames, path, fps: path.write_bytes(b"mock")))
        self.video = Mock()
        self.video.generate.return_value = [Image.new("RGB", SIZE)] * FRAMES
        buf = io.BytesIO()
        Image.new("RGB", (120, 240), "red").save(buf, format="PNG")
        self.uri = "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()
        self.client = await self.start()

    async def start(self):
        client = TestClient(TestServer(create_app([], self.output, engine=Mock(), video=self.video)))
        await client.start_server()
        self.addAsyncCleanup(client.close)
        await client.get("/api/models")  # Wait for the mocked capability check.
        return client

    async def test_reject_invalid_and_nonvideo_requests_before_queueing(self):
        for model, field, value in (("svd", "image_crop", dict(x=1, y=0, zoom=2)),
                                    ("svd", "video_size", None), ("sd", "image_crop", None),
                                    ("sd", "video_size", "768x768")):
            body = dict(model_id=model, image=self.uri, prompt="fixture")
            if model == "svd":
                body["image_fit"] = "contain"
            res = await self.client.post("/api/jobs", json={**body, field: value})
            self.assertEqual(res.status, 400)
            self.assertIn(field, (await res.json())["error"])
        for value in (None, True, 1, "", "Contain", "contain ", "stretch", [], {}):
            with self.subTest(value=value):
                body = dict(model_id="svd", image=self.uri, image_fit=value)
                res = await self.client.post("/api/jobs", json=body)
                self.assertEqual(res.status, 400)
                self.assertIn("image_fit", (await res.json())["error"])
        for extras in ({}, {"image": self.uri}, {"count": 2}):
            endpoint = "/api/jobs/batch" if "count" in extras else "/api/jobs"
            body = dict(model_id="sd", prompt="test", image_fit="cover", **extras)
            res = await self.client.post(endpoint, json=body)
            self.assertEqual(res.status, 400)
            self.assertIn("image_fit", (await res.json())["error"])
        self.assertEqual((await (await self.client.get("/api/jobs")).json())["jobs"], [])
        self.video.generate.assert_not_called()

    async def test_snapshot_receipt_and_retry_keep_original_choice(self):
        token = "a" * 32
        body = dict(model_id="svd", image=self.uri, image_fit="contain", submission_id=token,
                    video_size="768x768")
        self.video.generate.return_value = [Image.new("RGB", (768, 768))] * FRAMES
        res = await self.client.post("/api/jobs", json=body)
        self.assertEqual(res.status, 202)
        queued = await res.json()
        key = queued["id"]
        for _ in range(100):
            job = await (await self.client.get("/api/jobs/" + key)).json()
            if job["status"] not in ("queued", "running"):
                break
            await asyncio.sleep(.02)
        self.assertEqual(job["status"], "done", job.get("error"))
        metadata = json.loads((self.output / f"{key}.json").read_bytes())
        with Image.open(self.output / f"{key}.input.png") as original:
            self.assertEqual(original.size, (120, 240))
        await self.client.close()
        restarted = await self.start()
        duplicate = await restarted.post("/api/jobs", json=dict(body, image_fit="cover"))
        self.assertEqual(duplicate.status, 409)
        receipt = await (await restarted.get("/api/jobs/submissions/" + token)).json()
        recovered, = receipt["jobs"]
        self.assertEqual(recovered["id"], key)
        for record in (queued, job, metadata, recovered, self.video.generate.call_args.kwargs):
            self.assertEqual(record["image_fit"], "contain")
            self.assertEqual(record["video_size"], "768x768")
            self.assertNotIn("image_crop", record)
        self.video.generate.assert_called_once()
