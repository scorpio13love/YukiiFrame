"""Provider routing and public inventory without a GPU or installed models."""
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

from aiohttp.test_utils import TestClient, TestServer
from PIL import Image

from providers import Providers
from server import create_app


class DispatchTests(unittest.TestCase):
    def setUp(self):
        self.image = Mock(loaded_path=Path("base"), loaded_id="variant")
        self.video = Mock(loaded_path=None)
        self.providers = Providers(self.image, self.video)
        self.base = dict(id="base", ready=True, path="base")
        self.variant = dict(self.base, id="variant", capability="image", adapter_id="style",
                            adapter_path="private", adapter_scale=.75, base_id="base")

    def test_variant_keeps_private_loader_descriptor_and_fitted_reference(self):
        job = dict(mode="img2img", prompt="sea", seed=1, steps=4, width=256, height=256,
                   strength=.55, adapter_scale=1, adapter_path="untrusted")
        source = Image.new("RGB", (300, 200))
        progress = Mock()
        result = self.providers.generate(self.variant, job, source, progress)
        self.assertIs(result, self.image.generate.return_value)
        kwargs = self.image.generate.call_args.kwargs
        self.assertIs(kwargs["model"], self.variant)
        self.assertIs(kwargs["progress"], progress)
        self.assertNotIn("adapter_path", kwargs)
        self.assertNotIn("adapter_scale", kwargs)
        self.assertEqual(kwargs["strength"], .55)
        self.assertEqual(kwargs["image"].size, (256, 256))
        self.assertEqual(source.size, (300, 200))
        self.video.unload.assert_called_once()
        self.image.unload.assert_not_called()
        public = self.providers.public(self.variant, loaded=True)
        self.assertNotIn("private", str(public))
        self.assertEqual(public["base_id"], "base")
        self.assertEqual(public["adapter_id"], "style")
        self.assertEqual(public["adapter_scale"], .75)

    def test_shared_base_path_does_not_mark_every_variant_loaded(self):
        models = [self.base, self.variant, dict(self.base, id="svd", capability="video")]
        self.assertEqual(self.providers.loaded_ids(models), ["variant"])
        self.image.loaded_id = None
        self.assertEqual(self.providers.loaded_ids(models), ["base"])
        self.image.loaded_path = None
        self.assertFalse(self.providers.loaded())

    def test_unknown_or_wrong_mode_never_switches_engines(self):
        for model in (self.base, dict(self.base, capability="audio"),
                      dict(self.base, capability="video")):
            with self.assertRaises(ValueError):
                self.providers.generate(model, {"mode": "img2img"}, None, Mock())
        for engine in (self.image, self.video):
            engine.unload.assert_not_called()
            engine.generate.assert_not_called()

    def test_release_visits_all_providers_even_after_success_or_error(self):
        self.image.unload.return_value = True
        self.video.unload.return_value = False
        self.assertTrue(self.providers.unload())
        self.video.unload.assert_called_once()
        self.image.unload.side_effect = RuntimeError("busy")
        with self.assertRaisesRegex(RuntimeError, "busy"):
            self.providers.unload()
        self.assertEqual(self.video.unload.call_count, 2)


class InventoryTests(unittest.IsolatedAsyncioTestCase):
    async def test_only_ready_modes_are_advertised_and_unknown_capability_is_rejected(self):
        image = Mock(loaded_path=None)
        items = [
            dict(id="still", name="test", ready=True, path="private",
                 components=[dict(name="vae", ready=True, path="private")]),
            dict(id="video", ready=True, capability="video", path="private"),
            dict(id="unknown", ready=True, capability="audio", provider="untrusted"),
            dict(id="style", kind="LoRA", ready=False, reason="adapter", adapter_family="SDXL",
                 adapter_path="private", base_path="private", modes=["txt2img"]),
        ]
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.dict("os.environ", YUKII_RUNTIME=""))
        self.enterContext(patch("server.scan", return_value=items))
        self.enterContext(patch("server.cuda_problem", return_value=""))
        self.enterContext(patch("server.gpu_info", return_value={}))
        async with TestClient(TestServer(create_app([], root, engine=image))) as client:
            body = await (await client.get("/api/models")).json()
            self.assertNotIn("private", str(body))
            models = {m["id"]: m for m in body["models"]}
            self.assertEqual(models["still"]["provider"], "diffusers-image")
            self.assertEqual(models["still"]["modes"], ["txt2img", "img2img"])
            self.assertEqual(models["video"]["provider"], "diffusers-svd")
            self.assertEqual(models["video"]["modes"], ["img2vid"])
            self.assertFalse(models["unknown"]["ready"])
            self.assertIsNone(models["unknown"]["provider"])
            self.assertEqual(models["unknown"]["modes"], [])
            self.assertEqual(models["style"]["modes"], [])
            self.assertIsNone(models["style"]["provider"])
            self.assertEqual(models["style"]["adapter_family"], "SDXL")
            response = await client.post("/api/jobs", json=dict(
                model_id="unknown", prompt="sea", provider="diffusers-image", capability="image"))
            self.assertEqual(response.status, 400)
            self.assertEqual(await (await client.get("/api/jobs")).json(), {"jobs": []})
            image.generate.assert_not_called()
