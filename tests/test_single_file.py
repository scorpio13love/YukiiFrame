"""Header and dependency checks without accelerator libraries or real model payloads."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import catalog
from providers import Providers
import single_file


class CheckpointTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.file = root / "release_bakedVAE.safetensors"
        self.config = root / "private-donor"
        (self.config / "tokenizer").mkdir(parents=True)
        for name in ("merges.txt", "vocab.json"):
            (self.config / "tokenizer" / name).touch()
        (self.config / "unet").mkdir()
        (self.config / "unet" / "config.json").write_text(json.dumps({
            "cross_attention_dim": 768, "in_channels": 4,
            "block_out_channels": [320, 640, 1280, 1280],
        }))
        self.donor = dict(kind="LCM", ready=True, path=str(self.config), id="donor")
        self.item = dict(kind="VAE", ready=False, path=str(self.file), id="single", reason="pending")
        self.header = {key: dict(shape=shape, dtype="F16") for key, shape in single_file._MARKERS.items()}
        for prefix, count in ((single_file._UNET, 686), (single_file._VAE, 248), (single_file._CLIP, 196)):
            for i in range(count - sum(k.startswith(prefix) for k in self.header)):
                self.header[prefix + str(i)] = dict(shape=[1], dtype="F16")

    def decorate(self, *donors):
        # Skip only catalog's existing offset/payload checks for this header-only fixture.
        payload = json.dumps(self.header).encode()
        self.file.write_bytes(len(payload).to_bytes(8, "little") + payload)
        with patch("catalog._weight_file", return_value=True):
            single_file.decorate([self.item, *donors])

    def test_sd_with_lcm_config_and_public_fields(self):
        self.decorate(self.donor)
        self.assertTrue(self.item["ready"])
        self.assertEqual(self.item["kind"], "SD")
        self.assertEqual(self.item["config_path"], str(self.config))
        result = Providers(None, None).public(self.item, False)
        self.assertEqual(result["format"], "single-file")
        self.assertEqual(result["modes"], ["txt2img", "img2img"])
        self.assertNotIn("path", result)
        self.assertNotIn("config_path", result)
        self.assertNotIn("private-donor", json.dumps(result))

    def test_lcm_projection_and_family_preference(self):
        self.header[single_file._PROJECTION] = dict(shape=[320, 256], dtype="F16")
        other = dict(self.donor, id="aaa", kind="SD", path=str(self.config) + "/.")
        self.decorate(other, self.donor)
        self.assertEqual(self.item["kind"], "LCM")
        self.assertEqual(self.item["config_path"], self.donor["path"])

    def test_incompatible_and_incomplete_header(self):
        self.header[single_file._PROJECTION] = dict(shape=[64, 128], dtype="F16")
        self.decorate(self.donor)
        self.assertFalse(self.item["ready"])
        del self.header[single_file._PROJECTION]
        self.header[single_file._UNET + "1"]["dtype"] = "I8"
        self.decorate(self.donor)
        self.assertFalse(self.item["ready"])
        del self.header[single_file._UNET + "1"]
        self.decorate(self.donor)
        self.assertFalse(self.item["ready"])

    def test_missing_or_stale_configuration(self):
        self.decorate()
        self.assertFalse(self.item["ready"])
        self.assertIn("分词器", self.item["reason"])
        self.decorate(dict(self.donor, ready=False))
        self.assertFalse(self.item["ready"])
        (self.config / "tokenizer" / "merges.txt").unlink()
        self.decorate(self.donor)
        self.assertFalse(self.item["ready"])

    def test_reject_real_truncated_payload_and_pickle_extension(self):
        self.decorate(self.donor)
        actual, = catalog.scan([self.file])
        self.assertFalse(actual["ready"])
        self.assertIsNone(single_file._identify(self.file.with_suffix(".ckpt")))
        with self.assertRaises(ValueError):
            single_file.load(self.file, self.config, None)
