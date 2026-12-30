"""No real GPU or checkpoint required for video runtime invariants."""
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

from PIL import Image

from engine import GenerationCancelled
import h3_video as video
from providers import Providers


def tensors():
    base, lora = {}, {}
    for prefix, count in (("blocks", 50), ("token_refiner.blocks", 2)):
        for i in range(count):
            for part, (out, inp, rank) in video._PROJECTIONS.items():
                name = f"{prefix}.{i}.{part}"
                base[name + ".weight"] = {"shape": [out, inp]}
                layer = "diffusion_model." + name
                lora[layer + ".lora_A.weight"] = dict(dtype="BF16", shape=[rank, inp])
                lora[layer + ".lora_B.weight"] = dict(dtype="BF16", shape=[out, rank])
                lora[layer + ".alpha"] = dict(dtype="F32", shape=[])
    return base, lora


class VideoRuntimeTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        cli = self.root / "sd-cli.exe"
        cli.touch(mode=0o755)
        self.enterContext(patch.dict(os.environ, YUKII_SD_CLI=str(cli)))
        names = [part[0] for part in video._PARTS.values()] + [video._TURBO]
        self.entries = [dict(id=str(i), name=name, kind="H3", path=str(self.root / name))
                        for i, name in enumerate(names)]
        self.model = self.entries[0]
        self.job = dict(steps=8, turbo=True, prompt="海岸", seed=2352, frames=22, width=384, height=224)

    def decorate(self):
        with patch.object(video, "_header", side_effect=tensors()):
            video.decorate(self.entries, Mock(return_value=True))

    def test_optional_turbo_and_private_descriptor(self):
        self.decorate()
        public = Providers(Mock(), Mock()).public(self.model, False)
        self.assertTrue(public["turbo_available"])
        self.assertEqual(public["modes"], ["img2vid"])
        self.assertNotIn(str(self.root), str(public))
        self.assertNotIn("parts", public)
        self.assertNotIn("cli", public)
        self.assertNotIn("turbo_path", public)
        self.assertNotIn("path", public)

    def test_no_lora_and_missing_audio(self):
        self.entries.pop()
        self.decorate()
        self.assertTrue(self.model["ready"])
        self.assertFalse(self.model["turbo_available"])
        with self.assertRaises(ValueError):
            video._command(self.model, self.job, 7)
        self.model["name"] = video._PARTS["diffusion-model"][0]
        audio = self.entries.pop()
        self.decorate()
        self.assertFalse(self.model["ready"])
        self.assertIn(audio["name"], self.model["missing"])

    def test_wrong_rank_in_refiner(self):
        base, lora = tensors()
        self.assertEqual(len(lora), 624)
        lora["diffusion_model.token_refiner.blocks.1.attn.qkv_proj.lora_A.weight"]["shape"][0] = 128
        with patch.object(video, "_header", side_effect=[base, lora]):
            video.decorate(self.entries, Mock(return_value=True))
        self.assertTrue(self.model["ready"])
        self.assertFalse(self.model["turbo_available"])

    def test_turbo_binding_budget_and_no_arbitrary_tags(self):
        self.decorate()
        with patch.object(video, "_header", side_effect=tensors()):
            cmd, text = video._command(self.model, self.job, 5.5)
        self.assertEqual(cmd[cmd.index("--max-vram") + 1], "5.5")
        self.assertNotIn("海岸", str(cmd))
        self.assertIn("at_runtime", cmd)
        self.assertEqual(text, f"<lora:{Path(video._TURBO).stem}:1> 海岸")
        cmd, text = video._command(self.model, dict(self.job, turbo=False), 6)
        self.assertNotIn("--lora-model-dir", cmd)
        self.assertEqual(text, "海岸")
        for options in (dict(prompt="<lora:other:1>"), dict(steps=7)):
            with self.assertRaises(ValueError):
                video._command(self.model, dict(self.job, **options), 7)

    def test_monitor_skips_weights_vae_and_partial_application(self):
        monitor = video._Monitor(4)
        monitor.feed(b"4/4 - 4.34it/s\rqwen3vl bu")
        monitor.feed(b"ild cached graph\n4/4 - 2.6GB/s\r1/4 - 32.8s/")
        self.assertEqual(monitor.step, 0)
        monitor.feed(b"it - ETA\n(620 / 624) LoRA tensors have been applied")
        self.assertEqual(monitor.step, 1)
        self.assertFalse(monitor.turbo_applied)
        monitor.feed(b"\r4/4 - 7.23s/it\n(624 / 624) LoRA tensors have been applied")
        self.assertEqual(monitor.step, 4)
        self.assertTrue(monitor.turbo_applied)

    def test_cancellation_reaps_process_and_discards_stage(self):
        self.decorate()
        target = self.root / "video.mp4"
        proc = Mock(returncode=0)
        proc.poll.return_value = None
        progress = Mock(side_effect=[None, GenerationCancelled])
        with (patch("render.tools", return_value=("ffmpeg", "ffprobe")),
              patch("subprocess.Popen", return_value=proc),
              self.assertRaises(GenerationCancelled)):
            video.generate(self.model, dict(self.job, turbo=False), Image.new("RGB", (16, 16)),
                           progress, target, 5)
        proc.kill.assert_called_once()
        proc.wait.assert_called_once()
        self.assertEqual([p.name for p in self.root.iterdir()], ["sd-cli.exe"])

    def test_no_silent_turbo_fallback(self):
        proc = Mock(returncode=0)
        proc.poll.return_value = 0
        with patch("subprocess.Popen", return_value=proc), self.assertRaisesRegex(RuntimeError, "Turbo"):
            video._run(self.root, ["sd-cli"], self.job, Mock())

    def test_validate_decoded_streams_before_publish(self):
        tracks = [dict(codec_type="video", nb_read_frames="22", avg_frame_rate="24/1",
                       width=384, height=224), dict(codec_type="audio", channels=2, nb_read_frames="20")]
        with patch("subprocess.run"), patch("subprocess.check_output") as probe:
            probe.return_value = json.dumps(dict(streams=tracks))
            video._encode(self.root, "ffmpeg", "ffprobe", self.job)
            for invalid in (tracks[:1], [dict(tracks[0], width=224), tracks[1]],
                            [tracks[0], dict(tracks[1], channels=1)]):
                probe.return_value = json.dumps(dict(streams=invalid))
                with self.assertRaises(RuntimeError):
                    video._encode(self.root, "ffmpeg", "ffprobe", self.job)
