"""No real GPU or checkpoint required for video runtime invariants."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import Mock, patch

from PIL import Image

from engine import GenerationCancelled
import h3_video as video
from providers import Providers
import render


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
        self.assertEqual(public["modes"], ["img2vid", "txt2vid"])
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

    def test_light_vae_has_separate_binding_even_without_fp16(self):
        self.entries[:] = [m for m in self.entries if m["name"] != video._PARTS["vae"][0]]
        self.entries.append(dict(id="int8", name=video._LIGHT_VAE, kind="VAE", path="local-vae"))
        self.decorate()
        self.assertFalse(self.model["ready"])
        light = self.entries[-1]
        self.assertTrue(light["ready"])
        self.assertNotEqual(self.model["id"], light["id"])
        self.assertEqual(light["parts"]["vae"], "local-vae")
        public = Providers(Mock(), Mock()).public(light, False)
        self.assertEqual(public["vae_precision"], "INT8")
        self.assertNotIn("local-vae", str(public))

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

    def test_no_silent_end_frame_fallback(self):
        proc = Mock(returncode=0)
        proc.poll.return_value = 0
        with patch("subprocess.Popen", return_value=proc), self.assertRaisesRegex(RuntimeError, "尾帧"):
            video._run(self.root, ["sd-cli", "--end-img", "last.png"], dict(self.job, turbo=False), Mock())
        monitor = video._Monitor(8)
        monitor.feed(b"[I] MiniMax-H3 I2VA --- video.cpp")
        self.assertFalse(monitor.end_conditioned)
        monitor.feed(b"[I] MiniMax-H3 FL")
        monitor.feed(b"2VA --- video.cpp")
        self.assertTrue(monitor.end_conditioned)

    def test_validate_decoded_streams_before_publish(self):
        tracks = [dict(codec_type="video", nb_read_frames="22", avg_frame_rate="24/1",
                       width=384, height=224), dict(codec_type="audio", channels=2, nb_read_frames="20",
                                                    duration="0.916667")]
        with patch("subprocess.run"), patch("subprocess.check_output") as probe:
            probe.return_value = json.dumps(dict(streams=tracks))
            video._encode(self.root, "ffmpeg", "ffprobe", self.job)
            for invalid in (tracks[:1], [dict(tracks[0], width=224), tracks[1]],
                            [tracks[0], dict(tracks[1], duration="0.90")],
                            [tracks[0], dict(tracks[1], channels=1)]):
                probe.return_value = json.dumps(dict(streams=invalid))
                with self.assertRaises(RuntimeError):
                    video._encode(self.root, "ffmpeg", "ffprobe", self.job)

    def test_crop_and_end_conditioning_on_high_resolution(self):
        self.decorate()
        first = Image.new("RGB", (80, 80), "red")
        first.paste("blue", (40, 0, 80, 80))
        end = Image.new("RGB", (100, 50), "white")
        end.paste("red", (0, 0, 25, 50))
        for width, height in ((640, 384), (384, 640), (512, 512)):
            options = dict(self.job, width=width, height=height, turbo=False,
                           end_image_crop=dict(x=0., y=.5, zoom=3.),
                           image_crop=dict(x=1., y=.5, zoom=3.))

            def inspect(work, command, *args, **kwargs):
                self.assertEqual(command[command.index("--end-img") + 1], "last.png")
                for name, expected in (("first", (0, 0, 255)), ("last", (255, 0, 0))):
                    with Image.open(work / (name + ".png")) as frame:
                        self.assertEqual(frame.size, (width, height))
                        self.assertEqual(frame.getpixel((width // 2, height // 2)), expected)
                raise GenerationCancelled()

            with (patch("render.tools", return_value=("ffmpeg", "ffprobe")),
                  patch.object(video, "_run", side_effect=inspect),
                  self.assertRaises(GenerationCancelled)):
                video.generate(self.model, options, first, Mock(), self.root / "out.mp4",
                               6, end_image=end)
        self.assertEqual(first.size, (80, 80))
        self.assertEqual(end.size, (100, 50))
        self.assertFalse((self.root / "out.mp4").exists())

    def test_native_hd_framing_and_command(self):
        self.decorate()
        job = dict(self.job, width=1280, height=720, turbo=False)
        cmd, _ = video._command(self.model, job, 4)
        self.assertEqual((cmd[cmd.index("-W")+1], cmd[cmd.index("-H")+1]), ("1280", "736"))
        frame = Image.new("RGB", (1280, 720), "green")
        frame.paste("red", (0, 0, 1280, 1))
        frame.paste("blue", (0, 719, 1280, 720))
        padded = video._aligned(frame)
        self.assertEqual(padded.size, (1280, 736))
        self.assertEqual(padded.crop((0, 8, 1280, 728)).tobytes(), frame.tobytes())
        self.assertEqual(padded.getpixel((0, 0)), (255, 0, 0))
        self.assertEqual(padded.getpixel((0, 735)), (0, 0, 255))
        self.assertIs(video._aligned(padded), padded)

    def test_four_segment_streaming_join(self):
        self.decorate()
        try:
            ffmpeg, ffprobe = render.tools()
        except ValueError:
            self.skipTest("FFmpeg required")
        target = self.root / "out.mp4"
        job = dict(self.job, turbo=False, seed=2147483647, frames=17, segment_frames=5, segments=4)
        ticks = []
        calls = []

        def sample(work, command, segment, progress, *, index, segments):
            calls.append(index)
            self.assertEqual(segments, 4)
            self.assertEqual(segment["seed"], (2147483647 + index) % 2**31)
            self.assertEqual(command[command.index("--video-frames") + 1], "5")
            self.assertEqual("--end-img" in command, index == 3)
            if index:
                with Image.open(work / "first.png") as frame:
                    self.assertAlmostEqual(frame.getpixel((0, 0))[0], 20 + 40 * index, delta=5)
            # The first frame of each part repeats the preceding frame. After
            # joining, all 17 decoded frames must advance by a single increment.
            pixels = b"".join(bytes([20 + 10 * (index * 4 + n)]) * (384 * 224 * 3)
                              for n in range(5))
            subprocess.run([ffmpeg, "-nostdin", "-v", "error", "-f", "rawvideo",
                            "-pix_fmt", "rgb24", "-s", "384x224", "-r", "24", "-i", "pipe:0",
                            "-f", "lavfi", "-i", "anullsrc=r=32000:cl=stereo:d=0.20833",
                            "-c:v", "mjpeg", "-threads", "1", "-c:a", "pcm_s16le", "clip.avi"],
                           cwd=work, input=pixels, check=True, timeout=30)

        with patch.object(video, "_run", side_effect=sample):
            video.generate(self.model, job, Image.new("RGB", (384, 224)), ticks.append,
                           target, 6, end_image=Image.new("RGB", (384, 224)))
        self.assertEqual(calls, [0, 1, 2, 3])
        self.assertEqual(ticks, sorted(ticks))
        self.assertEqual(ticks[-1], 1)
        samples = subprocess.check_output([ffmpeg, "-nostdin", "-v", "error", "-i", str(target),
                                           "-vf", "scale=1:1", "-pix_fmt", "rgb24",
                                           "-f", "rawvideo", "pipe:1"], timeout=30)[::3]
        self.assertEqual(len(samples), 17)
        for i, value in enumerate(samples):
            self.assertAlmostEqual(value, 20 + 10 * i, delta=5)
        self.assertEqual(sorted(p.name for p in self.root.iterdir()), ["out.mp4", "sd-cli.exe"])
