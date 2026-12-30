"""Real queue and PNG storage with deterministic, CPU-only test doubles."""
import asyncio
import base64
import io
from pathlib import Path
import tempfile
from threading import Event
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from aiohttp.test_utils import TestClient, TestServer
from PIL import Image, features
from PIL.PngImagePlugin import PngInfo

import run_spec
from server import create_app


def encoded(image, fmt="PNG", **kwargs):
    buf = io.BytesIO()
    image.save(buf, format=fmt, **kwargs)
    return buf.getvalue()


def uri(raw, mime="png"):
    return f"data:image/{mime};base64," + base64.b64encode(raw).decode()


class LocalReferenceTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.output, self.library = self.root / "renders", self.root / "library"
        self.enterContext(patch.dict("os.environ", YUKII_RUNTIME=""))
        self.enterContext(patch("server.scan", return_value=[
            dict(id="sd", name="picture", capability="image", ready=True),
            dict(id="svd", name="video", capability="video", ready=True)]))
        self.enterContext(patch("server.gpu_info", return_value={}))
        self.enterContext(patch("server.cuda_problem", return_value=""))
        self.enterContext(patch("video_engine.SIZE", (32, 18)))
        self.enterContext(patch("render.tools", return_value=("ffmpeg", "probe")))
        self.enterContext(patch("render.encode_video", lambda _tool, _frames, path, _fps: path.write_bytes(b"clip")))
        self.images, self.videos = [], []
        self.gate, self.entered = Event(), Event()
        self.gate.set()
        self.body = dict(model_id="sd", prompt="coast", seed=17, width=256, height=256, strength=.55)
        self.motion = dict(model_id="svd", count=2, axis="seed", values=[5, 6])
        await self.start()

    async def start(self):
        image = SimpleNamespace(generate=self.generate, unload=lambda: False)
        video = SimpleNamespace(generate=self.video, unload=lambda: False)
        app = create_app([], self.output, image, self.library, video)
        self.client = TestClient(TestServer(app))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)
        self.addCleanup(self.gate.set)
        await self.client.get("/api/models")

    def generate(self, image, progress, **kwargs):
        self.images.append(image)
        self.entered.set()
        self.gate.wait(5)
        progress(.8)
        return getattr(self, "generated", image)

    def video(self, image, progress, **kwargs):
        self.videos.append(image)
        progress(.8)
        return [Image.new("RGB", (32, 18), "red")] * 14

    async def upload(self, raw):
        response = await self.client.post("/api/assets", data=raw)
        self.assertEqual(response.status, 200, await response.text())
        return (await response.json())["url"]

    async def post(self, body, path="/api/jobs", status=202):
        response = await self.client.post(path, json=body)
        self.assertEqual(response.status, status, await response.text())
        return await response.json()

    async def done(self, item, path="/api/jobs/"):
        async with asyncio.timeout(6):
            while True:
                result = await (await self.client.get(path + item["id"])).json()
                if result["status"] not in ("queued", "running"):
                    self.assertEqual(result["status"], "done", result.get("error"))
                    return result
                await asyncio.sleep(.01)

    async def input_copy(self, job):
        response = await self.client.get(job["input_url"])
        self.assertEqual(response.status, 200)
        with Image.open(io.BytesIO(await response.read())) as image:
            image.load()
            self.assertEqual(image.info, {})
            self.assertEqual(image.mode, "RGB")
            return image.copy()

    async def test_mask_preserves_unselected_pixels_and_rejects_empty_or_remote(self):
        self.generated = Image.new("RGB", (256, 256), "blue")
        source = await self.upload(encoded(Image.new("RGB", (128, 128), "red")))
        mask = Image.new("L", (256, 256))
        empty = await self.upload(encoded(mask))
        mask.paste(255, (80, 80, 176, 176))
        url = await self.upload(encoded(mask))
        for bad in (empty, "https://example.invalid/mask.png", None, [url]):
            await self.post(dict(self.body, image=source, edit_mask=bad), status=400)
        await self.post(dict(self.body, edit_mask=url), status=400)
        await self.post(dict(self.body, image=source, edit_mask=url, model_id="svd"), status=400)
        job = await self.done(await self.post(dict(self.body, image=source, edit_mask=url)))
        self.assertEqual(job["edit_mask"], url)
        with Image.open(self.output / (job["id"] + ".png")) as result:
            self.assertEqual(result.getpixel((0, 0)), (255, 0, 0))
            self.assertEqual(result.getpixel((126, 126)), (0, 0, 255))

    async def test_auxiliary_references_require_primary_local_unique_and_compatible_model(self):
        main = await self.upload(encoded(Image.new("RGB", (16, 16), "red")))
        extra = await self.upload(encoded(Image.new("RGB", (16, 16), "blue")))
        for bad in ([], "image", [main], [extra, extra], [None], [{}], ["/api/assets/../secret"],
                    ["https://example.invalid/image.png"], ["/outputs/" + "b" * 32 + ".mp4"],
                    ["/api/assets/" + c * 64 for c in "abcd"], [extra]):
            await self.post(dict(self.body, image=main, extra_images=bad), status=400)
        await self.post(dict(self.body, extra_images=[extra]), status=400)
        await self.post(dict(self.body, model_id="svd", image=main, extra_images=[extra]), status=400)
        self.assertEqual(self.images + self.videos, [])

    async def test_same_pixels_across_background_foreground_and_restart(self):
        # Sharp colour edges make even a single extra JPEG pass detectable.
        src = Image.frombytes("RGB", (256, 256), bytes(range(256)) * 768)
        tags = PngInfo()
        tags.add_text("comment", "private")
        exif = src.getexif()
        exif.update({274: 6, 315: "private"})
        ref = await self.upload(encoded(src, exif=exif, pnginfo=tags, icc_profile=b"private"))
        expected = src.transpose(Image.Transpose.ROTATE_270).tobytes()
        doc = dict(schema=2, groups=[], assets=[], pending={}, timeline=None, nodes=[
            dict(id="text", type="text", prompt="coast"),
            dict(id="source", type="asset", asset=dict(url=ref, kind="image")),
            dict(id="gen", type="gen", seed=17, model="sd", steps=4, size="256x256", strength=.55)
        ], edges=[{"from": "text", "to": "gen", "port": "text"},
                  {"from": "source", "to": "gen", "port": "image"}])
        project = await self.post(dict(document=doc, title="reference"), "/api/projects", 201)
        run = await self.post(dict(project_id=project["id"], version=project["version"],
                                   steps=["gen"], id="a"*32), "/api/runs")
        run = await self.done(run, "/api/runs/")
        background = run["steps"][0]["results"][0]["job"]
        foreground = await self.done(await self.post(dict(self.body, image=ref)))
        self.assertEqual(self.images[0].tobytes(), expected)
        self.assertEqual(self.images[1].tobytes(), expected)
        for job in (background, foreground):
            self.assertEqual((await self.input_copy(job)).tobytes(), expected)
            self.assertNotIn("image", job)
            self.assertNotIn(ref, str(job))
        await self.client.close()
        await self.start()
        for key in ("image_url", "input_url"):
            url = foreground[key]
            job = await self.done(await self.post(dict(self.body, image=url)))
            self.assertEqual((await self.input_copy(job)).tobytes(), expected)
        await self.client.close()
        with patch.dict("os.environ", YUKII_RUNTIME="editor"):
            await self.start()
        self.assertEqual((await self.input_copy(foreground)).tobytes(), expected)
        with patch("run_spec.load_image") as load:
            await self.post(dict(self.body, image=ref), status=400)
            load.assert_not_called()

    async def test_batch_sequence_and_motion_decode_once_and_keep_the_original(self):
        image = Image.new("RGBA", (3072, 256), (0, 0, 0, 128))
        image.paste((255, 0, 0, 0), (0, 0, 1536, 256))
        url = await self.upload(encoded(image))
        for route, payload in [("batch", dict(self.body, count=2)),
                               ("sequence", dict(model_id="svd", count=2)), ("motion", self.motion)]:
            with patch("run_spec.load_image", wraps=run_spec.load_image) as decode:
                queued = await self.post(dict(payload, image=url), "/api/jobs/"+route)
                self.assertEqual(decode.call_count, 1)
            for item in queued["jobs"]:
                original = await self.input_copy(await self.done(item))
                self.assertEqual(original.size, (1536, 128))
                self.assertEqual(original.getpixel((20, 20)), (255, 255, 255))
                self.assertEqual(original.getpixel((1400, 20)), (127, 127, 127))
        self.assertEqual(len(self.images), 2)
        self.assertEqual(self.videos[0].size, (1536, 128))
        self.assertEqual(self.videos[1].size, (32, 18))  # continuation starts at the previous tail
        self.assertIs(self.videos[2], self.videos[3])

    async def test_animations_use_first_frame_except_for_motion_comparisons(self):
        red, blue = (Image.new("RGB", (40, 24), color) for color in ("red", "blue"))
        formats = ["GIF", "PNG"] + (["WEBP"] if features.check("webp") else [])
        for fmt in formats:
            raw = encoded(blue, fmt, save_all=True, append_images=[red], duration=100, lossless=True)
            ref = await self.upload(raw)
            for value in ([ref, uri(raw)] if fmt == "PNG" else [ref]):
                job = await self.done(await self.post(dict(self.body, image=value)))
                self.assertEqual((await self.input_copy(job)).tobytes(), blue.tobytes())
                error = await self.post(dict(self.motion, image=value), "/api/jobs/motion", 400)
                self.assertIn("静态首帧", error["error"])
        self.assertEqual(self.videos, [])
        transparent = Image.new("P", (12, 8), 0)
        static = await self.upload(encoded(transparent, "GIF", transparency=0))
        shots = await self.post(dict(self.motion, image=static), "/api/jobs/motion")
        for item in shots["jobs"]:
            self.assertEqual((await self.input_copy(await self.done(item))).getpixel((0, 0)), (255, 255, 255))

    async def test_legacy_data_uris_keep_limits_and_strip_metadata(self):
        transparent = Image.new("RGBA", (16, 8), (255, 0, 255, 0))
        payload = uri(encoded(transparent))
        png = await self.input_copy(await self.done(await self.post(dict(self.body, image=payload))))
        self.assertEqual(png.getpixel((0, 0)), (255, 255, 255))
        src = Image.new("RGB", (2048, 24), "green")
        exif = src.getexif()
        exif.update({274: 8, 315: "private"})
        jpeg = uri(encoded(src, "JPEG", exif=exif), "jpeg")
        job = await self.done(await self.post(dict(self.body, image=jpeg)))
        self.assertEqual((await self.input_copy(job)).size, (24, 2048))
        huge = uri(encoded(Image.new("RGB", (2049, 16))))
        error = await self.post(dict(self.body, image=huge), status=400)
        self.assertIn("2048", error["error"])

    async def test_only_local_image_references_can_enter_the_queue(self):
        token = "c"*32
        audio = await self.upload(b"RIFF" + bytes(4) + b"WAVE" + bytes(64))
        url = await self.upload(encoded(Image.new("RGB", (10, 20))))
        broken = "/outputs/" + "b"*32 + ".png"
        (self.output / broken.split("/")[-1]).write_bytes(b"bad")
        for value in [None, False, {}, [], "data:image/png;base64,!", "//host"+url,
                      "http://localhost"+url, "https://example.invalid/image.png", "file:///x.png",
                      str(self.output), url+"?download", url+"#image", url+"/../image", url+"%2f",
                      url.upper(), url[:-1], "/api/assets/"+"d"*64, audio, broken,
                      broken.replace(".png", ".mp4"), broken.replace(".png", ".input.png"),
                      "/outputs/exports/"+"b"*32+".png", "/outputs/../"+"b"*32+".png"]:
            with self.subTest(value=value):
                await self.post(dict(self.body, image=value, submission_id=token), status=400)
        self.assertEqual(self.images, [])
        job = await self.done(await self.post(dict(self.body, image=url, submission_id=token)))
        self.assertEqual(job["mode"], "img2img")

    async def test_queued_reference_can_be_cancelled_before_inference(self):
        ref = await self.upload(encoded(Image.new("RGB", (17, 39))))
        self.gate.clear()
        first = await self.post(dict(self.body, image=ref))
        self.assertTrue(await asyncio.to_thread(self.entered.wait, 5))
        queued = await self.post(dict(self.body, image=ref))
        result = await self.post({}, "/api/jobs/"+queued["id"]+"/cancel", 200)
        self.assertEqual(result["status"], "cancelled")
        self.gate.set()
        await self.done(first)
        self.assertEqual(len(self.images), 1)
        self.assertEqual(list(self.output.glob(queued["id"]+".*")), [])
