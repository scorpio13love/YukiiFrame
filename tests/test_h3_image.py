"""Exercise discovery, mode dispatch, isolation and cancellation without a GPU."""
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

from PIL import Image

import h3_image
from providers import Providers
from engine import GenerationCancelled


class ImageTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        cli = self.root / "sd-cli.exe"
        cli.touch(mode=0o755)
        self.enterContext(patch.dict(os.environ, YUKII_SD_CLI=str(cli)))
        self.entries = [
            dict(kind="H3", name="p-h3-image" + suffix + "_int8_convrot.safetensors",
                 path=str(self.root / suffix), id=str(index), capability="image")
            for index, suffix in enumerate(("", "_text_encoder", "_vae"))]
        self.model = self.entries[0]
        self.job = dict(mode="txt2img", width=512, height=512, seed=2, steps=8, prompt="灯塔")
        self.registry = Providers(Mock(), Mock())

    def test_no_video_vae_substitution(self):
        self.entries[2]["name"] = "minimax_h3_video_vae_int8_convrot.safetensors"
        h3_image.decorate(self.entries, Mock(return_value=True))
        self.assertFalse(self.model["ready"])
        self.assertEqual(self.model["missing"], ["p-h3-image_vae_int8_convrot.safetensors"])

    def test_no_implicit_executable_or_invalid_checkpoint(self):
        for executable in ("sd-cli.exe", "", str(self.root / "other.exe")):
            with patch.dict(os.environ, YUKII_SD_CLI=executable):
                h3_image.decorate(self.entries, Mock(return_value=False))
                self.assertIn("sd-cli", self.model["missing"])
                self.assertEqual(len(self.model["missing"]), 4)

    def test_edit_and_privacy(self):
        h3_image.decorate(self.entries, Mock(return_value=True))
        public = self.registry.public(self.model, False)
        self.assertEqual(public["provider"], "sd.cpp-p-h3")
        self.assertNotIn(str(self.root), str(public))
        self.assertNotIn("parts", public)
        self.assertNotIn("cli", public)

        def fake(root, cmd, progress):
            self.assertNotIn("灯塔", str(cmd))
            self.assertIn("-r", cmd)
            self.assertEqual((root / "prompt.txt").read_text("utf8"), "Edit <Picture 1>. 灯塔")
            self.assertTrue((root / "ref.png").is_file())
            Image.new("RGB", (512, 512)).save(root / "out.png")

        with patch.object(h3_image.Provider, "_run", side_effect=fake):
            result = self.registry.generate(self.model, dict(self.job, mode="img2img"),
                                            Image.new("RGB", (640, 320)), Mock())
        self.assertEqual(result.size, (512, 512))
        self.assertEqual(result.info, {})

    def test_multiple_references_keep_order_and_explicit_tags(self):
        h3_image.decorate(self.entries, Mock(return_value=True))
        images = [Image.new("RGB", (40, 20), color) for color in ("red", "green", "blue")]
        model = dict(self.model, extra_sources=images[1:])
        job = dict(self.job, mode="img2img", prompt="Edit <Picture 1>. Match <Picture 2>.",
                   extra_images=["a", "b"])

        def fake(root, cmd, progress):
            names = [cmd[i+1] for i, arg in enumerate(cmd) if arg == "-r"]
            self.assertEqual(names, ["ref.png", "ref-2.png", "ref-3.png"])
            for name, original in zip(names, images):
                with Image.open(root / name) as ref:
                    self.assertEqual(ref.tobytes(), original.tobytes())
            self.assertEqual((root / "prompt.txt").read_text("utf8"),
                             job["prompt"] + " Use <Picture 3> as a reference.")
            Image.new("RGB", (512, 512)).save(root / "out.png")

        with patch.object(h3_image.Provider, "_run", side_effect=fake):
            self.registry.generate(model, job, images[0], Mock())
            with self.assertRaises(ValueError):
                self.registry.generate(self.model, job, images[0], Mock())

    def test_reject_unsupported_request(self):
        h3_image.decorate(self.entries, Mock(return_value=True))
        for args in (dict(steps=7), dict(prompt="<lora:example:1>")):
            with self.assertRaises(ValueError):
                self.registry.generate(self.model, dict(self.job, **args), None, Mock())

    def test_cancel_reaps_worker(self):
        proc = Mock()
        proc.poll.return_value = None
        with patch("subprocess.Popen", return_value=proc), self.assertRaises(GenerationCancelled):
            h3_image.Provider._run(self.root, ["sd-cli"], Mock(side_effect=GenerationCancelled))
        proc.kill.assert_called_once()
        proc.wait.assert_called_once()
