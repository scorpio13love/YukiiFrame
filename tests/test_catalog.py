import json
import tempfile
import unittest
from pathlib import Path

from catalog import scan


class CatalogTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name)

    def put(self, name, data=None):
        path = self.base / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(data or {"version": 1}), encoding="utf-8")
        return path

    def pipeline(self, cls):
        components = ["vae", "unet", "tokenizer", "text_encoder", "scheduler"]
        if cls == "StableDiffusionXLPipeline":
            components.extend(["tokenizer_2", "text_encoder_2"])
        if cls == "LatentConsistencyModelPipeline":
            components.extend(["safety_checker", "feature_extractor"])
        index = {"_class_name": cls}
        for name in components:
            index[name] = ["diffusers", "Component"]
            if name.startswith("tokenizer"):
                self.put(name + "/tokenizer_config.json")
                self.put(name + "/vocab.json")
                self.put(name + "/merges.txt")
            elif name == "scheduler":
                self.put("scheduler/scheduler_config.json")
            elif name == "feature_extractor":
                self.put(name + "/preprocessor_config.json")
            else:
                self.put(name + "/config.json")
                stem = "diffusion_pytorch_model" if name in ("unet", "vae") else "model"
                self.put(f"{name}/{stem}.safetensors")
        self.put("model_index.json", index)

    def test_complete_lcm_missing_safety_checker(self):
        self.pipeline("LatentConsistencyModelPipeline")
        entry, = scan([self.base])
        self.assertEqual(entry["kind"], "LCM")
        self.assertTrue(entry["ready"])
        (self.base / "safety_checker/model.safetensors").unlink()
        entry, = scan([self.base])
        self.assertFalse(entry["ready"])
        self.assertIn("safety_checker", entry["reason"])

    def test_sharded_weights_require_all_parts(self):
        self.pipeline("StableDiffusionPipeline")
        (self.base / "unet/diffusion_pytorch_model.safetensors").unlink()
        self.put("unet/diffusion_pytorch_model.safetensors.index.json",
                 {"weight_map": {"a": "1.safetensors", "b": "2.safetensors"}})
        self.put("unet/1.safetensors")
        self.assertFalse(scan([self.base])[0]["ready"])
        self.put("unet/2.safetensors")
        self.assertTrue(scan([self.base])[0]["ready"])
        self.put("unet/custom.py")
        self.assertFalse(scan([self.base])[0]["ready"])

    def test_xl_second_encoder(self):
        self.pipeline("StableDiffusionXLPipeline")
        self.assertTrue(scan([self.base])[0]["ready"])
        (self.base / "text_encoder_2/config.json").unlink()
        self.assertIn("text_encoder_2", scan([self.base])[0]["reason"])

    def test_overlap_and_loose_weights(self):
        weight = self.put("loras/face.safetensors")
        self.put("vae/vae.pth")
        self.put("diffusion_models/MinimaxH3-int8.safetensors")
        self.put("notes.md")
        self.put("broken/model_index.json").write_text("{")
        self.put("other/model_index.json", {"_class_name": "OtherPipeline"})
        entries = scan([self.base, weight.parent, self.base, self.base / "missing"])
        self.assertCountEqual([e["kind"] for e in entries], ["H3", "LoRA", "VAE", "Diffusers", "Diffusers"])
        self.assertFalse(any(e["ready"] for e in entries))
        self.assertEqual(entries, scan([self.base]))
        self.assertTrue(all(Path(e["path"]).is_absolute() for e in entries))
        self.assertTrue(all(e["size_bytes"] > 0 and e["reason"] for e in entries))

    def test_svd_requires_complete_half_precision_weights(self):
        index = {"_class_name": "StableVideoDiffusionPipeline",
                 "unet": ["diffusers", "UNetSpatioTemporalConditionModel"],
                 "vae": ["diffusers", "AutoencoderKLTemporalDecoder"],
                 "image_encoder": ["transformers", "CLIPVisionModelWithProjection"],
                 "scheduler": ["diffusers", "EulerDiscreteScheduler"],
                 "feature_extractor": ["transformers", "CLIPImageProcessor"]}
        self.put("model_index.json", index)
        self.put("scheduler/scheduler_config.json", {"_class_name": "EulerDiscreteScheduler"})
        self.put("feature_extractor/preprocessor_config.json", {"image_processor_type": "CLIPImageProcessor"})
        header = json.dumps({"test": {"dtype": "F16", "shape": [1], "data_offsets": [0, 2]}}).encode()
        header += b" " * (-len(header) % 8)
        raw = len(header).to_bytes(8, "little") + header + bytes(2)
        for name in ("vae", "unet", "image_encoder"):
            spec = index[name][1]
            config = {"architectures": [spec]} if name == "image_encoder" else {"_class_name": spec}
            if name == "unet":
                config["num_frames"] = 14
            self.put(f"{name}/config.json", config)
            stem = "model" if name == "image_encoder" else "diffusion_pytorch_model"
            path = self.base / name / f"{stem}.fp16.safetensors"
            path.write_bytes(raw)
        entry, = scan([self.base])
        self.assertEqual((entry["capability"], entry["kind"], entry["ready"]), ("video", "SVD", True))
        path.write_bytes(raw[:-1])
        self.assertFalse(scan([self.base])[0]["ready"])
        path.write_bytes(raw)
        self.put("unet/config.json", {"_class_name": index["unet"][1], "num_frames": 25})
        self.assertFalse(scan([self.base])[0]["ready"])
        self.put("unet/config.json", {"_class_name": index["unet"][1], "num_frames": 14})
        index["image_encoder"][1] = "UnexpectedClass"
        self.put("model_index.json", index)
        self.assertFalse(scan([self.base])[0]["ready"])

    def test_svd_chunks(self):
        from unittest.mock import patch
        from video_engine import chunk_size
        with patch.dict("os.environ", YUKII_SVD_CHUNK="auto"):
            self.assertEqual(chunk_size(10 * 1024 ** 3), 7)
            self.assertEqual(chunk_size(9 * 1024 ** 3), 1)
        with patch.dict("os.environ", YUKII_SVD_CHUNK="2"):
            self.assertEqual(chunk_size(16 * 1024 ** 3), 2)
        with patch.dict("os.environ", YUKII_SVD_CHUNK="4"), self.assertRaises(ValueError):
            chunk_size(16 * 1024 ** 3)

    def test_video_engine_offline_contract(self):
        from types import SimpleNamespace
        from unittest.mock import Mock, patch
        from PIL import Image
        from video_engine import VideoEngine

        engine = VideoEngine()
        self.assertFalse(engine.unload())
        image = Image.new("RGB", (8, 8))
        torch = Mock()
        torch.cuda.mem_get_info.return_value = (11 * 1024 ** 3, 16 * 1024 ** 3)
        torch.inference_mode.return_value = __import__("contextlib").nullcontext()
        pipeline = Mock()
        pipeline.num_timesteps = 2
        factory = Mock()
        factory.from_pretrained.return_value = pipeline

        def infer(**options):
            self.assertEqual(options["image"].size, (1024, 576))
            self.assertEqual((options["num_frames"], options["fps"]), (14, 7))
            for n in range(2):
                options["callback_on_step_end"](pipeline, n, None, {})
            return SimpleNamespace(frames=[[image] * 14])

        pipeline.side_effect = infer
        progress = []
        with (patch.dict("os.environ", YUKII_SVD_CHUNK="auto"),
              patch.dict("sys.modules", {"torch": torch,
                                         "diffusers": SimpleNamespace(StableVideoDiffusionPipeline=factory)}),
              patch("video_engine._pipeline", return_value=("SVD", ""))):
            frames = engine.generate({"path": self.base}, image, 7, 2, progress.append)
            self.assertEqual(len(frames), 14)
            pipeline.unet.enable_forward_chunking.assert_called_once_with(chunk_size=7, dim=0)
            self.assertTrue(factory.from_pretrained.call_args.kwargs["local_files_only"])
            self.assertTrue(factory.from_pretrained.call_args.kwargs["use_safetensors"])
            self.assertEqual(progress, sorted(progress))
            self.assertEqual(progress[-1], 1.0)
            self.assertTrue(engine.unload())
            self.assertFalse(engine.unload())
