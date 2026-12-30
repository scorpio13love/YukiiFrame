import tempfile
from pathlib import Path
import unittest
from unittest.mock import patch

from tools import smoke_h3_video as h3


class H3VideoSmokeTests(unittest.TestCase):
    def test_plain_text_prompt(self):
        self.assertEqual(h3.read_prompt(None), h3.PROMPT)
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "scene.txt"
            path.write_text("  海风与波浪\n", encoding="utf-8-sig")
            self.assertEqual(h3.read_prompt(path), "海风与波浪")
            for bad in ["  ", "x" * 2001, "x" * 8004, "\0", "<LoRA:foo:1>",
                        "a <embedding:path>", "<lyco :foo>"]:
                path.write_text(bad, encoding="utf8")
                with self.assertRaises(ValueError):
                    h3.read_prompt(path)
            path.write_bytes(b"\xff")
            with self.assertRaises(ValueError):
                h3.read_prompt(path)

    def test_trusted_components_from_multiple_roots(self):
        with tempfile.TemporaryDirectory() as folder:
            roots = [Path(folder) / name for name in ("first", "second")]
            for index, (name, _) in enumerate(h3.COMPONENTS.values()):
                file = roots[index % 2] / name
                file.parent.mkdir(parents=True, exist_ok=True)
                file.touch()
            with patch.object(h3, "_weight_file", return_value=True):
                flags = h3.weights(roots)
                self.assertEqual(flags[::2], list(h3.COMPONENTS))
                self.assertTrue(all(Path(p).is_file() for p in flags[1::2]))
                with self.assertRaises(ValueError):
                    h3.weights(roots[:1])
            with self.assertRaises(ValueError):
                h3.weights(roots)  # Empty files cannot pass the real header check.

    def test_first_frame_and_prompt_stay_in_temporary_directory(self):
        import sys
        args = h3.parse(["--models", ".", "--cli", sys.executable, "--frames", "22",
                         "--seed", "42", "--square", "--prompt-file", "private.txt"])
        with patch.object(h3, "weights", return_value=[]):
            self.assertNotIn("-i", h3.command(args))
            args.reference = Path("private.png")
            flags = h3.command(args)
        self.assertNotIn(str(args.reference), flags)
        self.assertNotIn(str(args.prompt_file), flags)
        self.assertEqual(flags[flags.index("-s") + 1], "42")
        self.assertEqual(flags[flags.index("-H") + 1], "384")
        self.assertEqual(flags[flags.index("-i") + 1], "first.png")
        self.assertEqual(flags[flags.index("--video-frames") + 1], "22")
        self.assertIn("--disable-image-metadata", flags)
        self.assertIn("--prompt-file", flags)

    def test_audio_video_contract(self):
        video = {"codec_type": "video", "width": 384, "height": 224,
                 "nb_read_frames": "5", "avg_frame_rate": "24/1"}
        audio = {"codec_type": "audio", "channels": 2, "nb_read_frames": "7"}
        h3.validate([audio, video], 5, h3.LANDSCAPE)
        with self.assertRaises(RuntimeError):
            h3.validate([audio, video], 5, (384, 384))
        for streams in ([video], [audio], [audio, dict(video, avg_frame_rate="7/1")],
                        [video, dict(audio, channels=1)], [video, dict(audio, nb_read_frames="0")],
                        [audio, dict(video, nb_read_frames="14")]):
            with self.subTest(streams=streams), self.assertRaises(RuntimeError):
                h3.validate(streams, 5, h3.LANDSCAPE)
