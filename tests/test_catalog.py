import json
import tempfile
import unittest
from pathlib import Path

from catalog import _pipeline, scan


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

    def weight(self, filename, key="sample", dtype="F32"):
        path = self.base / filename
        path.parent.mkdir(parents=True, exist_ok=True)
        size = 2 if dtype == "F16" else 4
        header = json.dumps({key: dict(dtype=dtype, shape=[1], data_offsets=[0, size])}).encode()
        header += b" " * (-len(header) % 8)
        path.write_bytes(len(header).to_bytes(8, "little") + header + bytes(size))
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
                self.weight(f"{name}/{stem}.safetensors")
        self.put("model_index.json", index)

    def test_complete_lcm_missing_safety_checker(self):
        self.pipeline("LatentConsistencyModelPipeline")
        entry, = scan([self.base])
        self.assertEqual(entry["kind"], "LCM")
        self.assertTrue(entry["ready"])
        self.assertEqual(len(entry["components"]), 7)
        self.assertTrue(all(c["ready"] and not c["reason"] for c in entry["components"]))
        self.assertEqual(entry["missing"], [])
        (self.base / "safety_checker/model.safetensors").unlink()
        entry, = scan([self.base])
        self.assertFalse(entry["ready"])
        self.assertIn("safety_checker", entry["reason"])
        self.assertEqual(entry["missing"], ["safety_checker"])

    def test_xl_reports_all_defects_and_keeps_first_pipeline_blocker(self):
        self.pipeline("StableDiffusionXLPipeline")
        (self.base / "scheduler/scheduler_config.json").write_text("{")
        (self.base / "text_encoder_2/config.json").unlink()
        (self.base / "tokenizer/vocab.json").write_text("[]")
        (self.base / "unet/diffusion_pytorch_model.safetensors").write_bytes(b"partial")
        entry, = scan([self.base])
        components = {c["name"]: c for c in entry["components"]}
        self.assertEqual(len(components), 7)
        self.assertEqual(entry["missing"], ["unet", "scheduler", "tokenizer", "text_encoder_2"])
        for name, item in components.items():
            self.assertEqual(set(item), {"name", "ready", "reason"})
            self.assertEqual(item["ready"], name not in entry["missing"])
            self.assertEqual(bool(item["reason"]), not item["ready"])
        self.assertIn("scheduler_config.json", components["scheduler"]["reason"])
        self.assertIn("vocab.json", components["tokenizer"]["reason"])
        self.assertEqual(entry["reason"], "缺少配置或标准 safetensors 组件：" + "、".join(entry["missing"]))
        self.assertEqual(_pipeline(self.base), ("SDXL", entry["reason"]))
        self.put("vae/local.py")
        blocked, = scan([self.base])
        self.assertIn("Python", blocked["reason"])
        self.assertEqual(blocked["missing"], entry["missing"])
        self.assertEqual(_pipeline(self.base), ("SDXL", blocked["reason"]))

    def test_required_optional_components_and_fp16_variant(self):
        self.pipeline("StableDiffusionPipeline")
        index = json.loads((self.base / "model_index.json").read_bytes())
        index.update(requires_safety_checker=True, safety_checker=[None, None],
                     image_encoder=["transformers", "CLIPVisionModelWithProjection"])
        self.put("model_index.json", index)
        entry, = scan([self.base])
        self.assertEqual(entry["missing"], ["safety_checker", "feature_extractor", "image_encoder"])
        index.update(requires_safety_checker=False, image_encoder=[None, None])
        self.put("model_index.json", index)
        (self.base / "text_encoder/model.safetensors").unlink()
        half = self.weight("text_encoder/model.fp16.safetensors", dtype="F16")
        self.assertTrue(scan([self.base])[0]["ready"])
        # The encoder selects FP16 globally. The regular VAE cannot mask
        # a broken FP16 VAE that the runtime would select instead.
        bad_variant = self.put("vae/diffusion_pytorch_model.fp16.safetensors")
        self.assertEqual(scan([self.base])[0]["missing"], ["vae"])
        bad_variant.unlink()
        half.write_bytes(half.read_bytes()[:-1])
        self.assertEqual(scan([self.base])[0]["missing"], ["text_encoder"])
        self.weight("text_encoder/model.fp16.safetensors", dtype="F32")
        self.assertFalse(scan([self.base])[0]["ready"])
        half.rename(half.with_suffix(".safetensors.incomplete"))
        self.assertFalse(scan([self.base])[0]["ready"])

    def test_malformed_and_truncated_weights_are_not_ready(self):
        self.pipeline("StableDiffusionPipeline")
        path = self.base / "vae/diffusion_pytorch_model.safetensors"
        valid = path.read_bytes()
        invalid = [b"", valid[:-1], valid + b"\x00", b"version https://git-lfs.github.com/spec/v1\n",
                   (1024**3).to_bytes(8, "little") + b"unfinished"]
        for tensor in (dict(dtype="F32", shape=[3], data_offsets=[0, 4]),
                       dict(dtype="F16", shape=[1], data_offsets=[2, 4]),
                       dict(dtype=[], shape=[1], data_offsets=[0, 4]), None):
            header = json.dumps({"key": tensor}).encode()
            invalid.append(len(header).to_bytes(8, "little") + header + bytes(4))
        for raw in invalid:
            path.write_bytes(raw)
            entry, = scan([self.base])
            self.assertFalse(entry["ready"])
            self.assertEqual(entry["missing"], ["vae"])
        path.write_bytes(valid)
        self.assertTrue(scan([self.base])[0]["ready"])

    def test_diagnostics_do_not_echo_index_data_or_paths(self):
        secret = str(self.base / "private-marker")
        for index in (
                {"_class_name": secret},
                {"_class_name": "StableVideoDiffusionPipeline", secret: ["transformers", "Unknown"]},
                {"_class_name": "StableDiffusionPipeline", secret: [secret, "X"]},
                {"_class_name": "StableDiffusionPipeline", "unet": ["diffusers", secret]}):
            self.put("model_index.json", index)
            entry, = scan([self.base])
            self.assertFalse(entry["ready"])
            output = json.dumps({k: entry[k] for k in ("reason", "components", "missing")})
            self.assertNotIn("private-marker", output)
            self.assertNotIn(self.base.name, output)
            self.assertEqual(_pipeline(self.base), (entry["kind"], entry["reason"]))

    def test_sharded_weights_require_all_parts(self):
        self.pipeline("StableDiffusionPipeline")
        (self.base / "unet/diffusion_pytorch_model.safetensors").unlink()
        self.put("unet/diffusion_pytorch_model.safetensors.index.json",
                 {"weight_map": {"a": "1.safetensors", "b": "2.safetensors"}})
        self.weight("unet/1.safetensors", "a")
        self.assertFalse(scan([self.base])[0]["ready"])
        self.weight("unet/2.safetensors", "wrong")
        self.assertFalse(scan([self.base])[0]["ready"])
        self.weight("unet/2.safetensors", "b")
        self.assertTrue(scan([self.base])[0]["ready"])
        for invalid in ("../private.safetensors", r"..\private.safetensors",
                        str(self.base / "private.safetensors"), None, ["private"]):
            self.put("unet/diffusion_pytorch_model.safetensors.index.json",
                     {"weight_map": {"a": invalid}})
            entry, = scan([self.base])
            self.assertEqual(entry["missing"], ["unet"])
            self.assertNotIn("private", str(entry["components"]))
        self.put("unet/custom.py")
        self.assertIn("Python", scan([self.base])[0]["reason"])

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
        for entry in entries:
            self.assertEqual(entry["missing"], ["model_index.json"] if entry["kind"] == "Diffusers" else [])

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
        self.assertEqual(len(entry["components"]), 5)
        self.assertEqual(_pipeline(self.base), ("SVD", ""))
        path.write_bytes(raw[:-1])
        self.assertFalse(scan([self.base])[0]["ready"])
        path.write_bytes(raw)
        self.put("unet/config.json", {"_class_name": index["unet"][1], "num_frames": 25})
        self.assertFalse(scan([self.base])[0]["ready"])
        self.put("unet/config.json", {"_class_name": index["unet"][1], "num_frames": 14})
        index["image_encoder"][1] = "UnexpectedClass"
        self.put("model_index.json", index)
        self.assertFalse(scan([self.base])[0]["ready"])
        self.put("unet/config.json", {"_class_name": index["unet"][1], "num_frames": 25})
        (self.base / "vae/diffusion_pytorch_model.fp16.safetensors").unlink()
        (self.base / "feature_extractor/preprocessor_config.json").unlink()
        (self.base / "scheduler/scheduler_config.json").write_text("[]")
        broken, = scan([self.base])
        self.assertEqual(broken["missing"], ["unet", "vae", "image_encoder", "feature_extractor", "scheduler"])
        self.assertEqual(_pipeline(self.base), ("SVD", "仅支持 14 帧 SVD 模型"))
        self.assertTrue(all(not c["ready"] and c["reason"] for c in broken["components"]))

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
