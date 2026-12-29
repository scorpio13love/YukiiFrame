"""SVD memory policy without importing PyTorch, CUDA or model weights."""
from contextlib import nullcontext
import os
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, call, patch

from PIL import Image

from video_engine import VideoEngine, chunk_size


GIB = 1024 ** 3


class MemoryTest(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, YUKII_SVD_CHUNK="auto"))
        self.engine = VideoEngine()
        self.image = Image.new("RGB", (16, 9))
        self.torch = Mock()
        self.torch.cuda.mem_get_info.return_value = (11 * GIB, 16 * GIB)
        self.torch.cuda.OutOfMemoryError = MemoryError
        self.torch.inference_mode.side_effect = nullcontext
        self.pipe = Mock(return_value=SimpleNamespace(frames=[[self.image] * 14]))
        self.configure = self.pipe.unet.enable_forward_chunking
        self.factory = Mock()
        self.factory.from_pretrained.return_value = self.pipe
        modules = dict(torch=self.torch, diffusers=SimpleNamespace(StableVideoDiffusionPipeline=self.factory))
        self.enterContext(patch.dict("sys.modules", modules))
        self.enterContext(patch("video_engine._pipeline", return_value=("SVD", "")))

    def generate(self):
        return self.engine.generate({"path": Path(__file__).parent}, self.image, 42, 12, lambda _: None)

    def test_reuse_pipeline_changes_only_unet_chunks(self):
        self.assertIsNone(self.engine.active_chunk)
        self.generate()
        self.assertEqual(self.engine.active_chunk, 7)
        self.engine.set_profile("lean")
        self.assertEqual(self.engine.active_chunk, 7)
        self.generate()
        self.assertEqual(self.engine.active_chunk, 1)
        self.engine.set_profile("balanced")
        self.generate()
        self.generate()
        self.assertEqual(self.engine.active_chunk, 2)
        self.engine.set_profile("auto")
        self.generate()
        self.assertEqual(self.engine.active_chunk, 7)
        self.assertEqual(self.configure.call_args_list, [call(chunk_size=n, dim=0) for n in (7, 1, 2, 7)])
        self.factory.from_pretrained.assert_called_once()
        self.pipe.enable_model_cpu_offload.assert_called_once()
        self.torch.cuda.empty_cache.assert_not_called()
        self.assertEqual(self.torch.Generator.return_value.manual_seed.call_args_list, [call(42)] * 5)
        for invocation in self.pipe.call_args_list:
            self.assertEqual(invocation.kwargs["decode_chunk_size"], 2)
            self.assertEqual(invocation.kwargs["num_inference_steps"], 12)
            self.assertEqual(invocation.kwargs["num_frames"], 14)
        self.assertTrue(self.engine.unload())
        self.assertIsNone(self.engine.active_chunk)
        self.assertIsNone(self.engine.loaded_path)

    def test_auto_rechecks_low_driver_free_after_reclaiming_cached_blocks(self):
        self.torch.cuda.mem_get_info.side_effect = [
            (free * GIB, 16 * GIB) for free in (11, 4, 10, 5, 8, 12)]
        applied = []
        for _ in range(4):
            self.generate()
            applied.append(self.engine.active_chunk)
        self.assertEqual(applied, [7, 7, 1, 7])
        self.assertEqual(self.torch.cuda.empty_cache.call_count, 2)
        self.factory.from_pretrained.assert_called_once()
        self.assertEqual(self.configure.call_count, 3)
        self.assertEqual(chunk_size(10 * GIB - 1), 1)
        self.assertEqual(chunk_size(10 * GIB), 7)

    def test_explicit_override_wins_until_removed(self):
        self.torch.cuda.mem_get_info.return_value = (3 * GIB, 8 * GIB)
        self.engine.set_profile("balanced")
        for override in ("1", "2", "7", "auto"):
            os.environ["YUKII_SVD_CHUNK"] = override
            self.generate()
            self.assertEqual(self.engine.active_chunk, 2 if override == "auto" else int(override))
        del os.environ["YUKII_SVD_CHUNK"]
        self.engine.set_profile("lean")
        self.generate()
        self.assertEqual(self.engine.active_chunk, 1)
        self.torch.cuda.empty_cache.assert_not_called()
        self.factory.from_pretrained.assert_called_once()

    def test_invalid_or_busy_change_does_not_modify_next_profile(self):
        self.engine.set_profile("balanced")
        for invalid in (None, [], False, 1, "2", "AUTO", "lean ", "fast"):
            with self.assertRaises(ValueError):
                self.engine.set_profile(invalid)

        def busy(**kwargs):
            with self.assertRaises(RuntimeError):
                self.engine.set_profile("lean")
            return SimpleNamespace(frames=[[self.image] * 14])

        self.pipe.side_effect = busy
        self.generate()
        self.generate()
        self.assertEqual(self.engine.active_chunk, 2)

    def test_oom_clears_applied_chunk_and_preserves_preference(self):
        self.engine.set_profile("lean")
        self.pipe.side_effect = MemoryError()
        with self.assertRaisesRegex(RuntimeError, "显存不足"):
            self.generate()
        self.assertIsNone(self.engine.active_chunk)
        self.assertIsNone(self.engine.loaded_path)
        self.pipe.side_effect = None
        self.generate()
        self.assertEqual(self.engine.active_chunk, 1)
        self.assertEqual(self.configure.call_count, 2)
