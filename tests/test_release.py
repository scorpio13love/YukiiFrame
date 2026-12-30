"""Synthetic positives assembled at runtime so the repository remains clean."""
import contextlib
import hashlib
import io
import unittest
from unittest.mock import patch

from tools import check_release as release


class ReleaseTests(unittest.TestCase):
    def test_sensitive_content(self):
        samples = [
            ("email", "developer" + "@example.org"),
            ("local-account", '/' + "Users/" + "fixture/file"),
            ("absolute-path", "D:" + r"\clip\scene.png"),
            ("absolute-path", "/" + "home/" + "studio/project"),
            ("credential", "github_" + "pat_" + "1" * 36),
            ("credential", "hf_" + "b" * 30),
            ("credential", "api_key" + " = " + "a" * 13),
            ("credential", "https://" + "token" + "@example.org"),
            ("credential", "-----BEGIN " + "RSA PRIVATE KEY-----"),
            ("local-output", "/exports/" + "f" * 32 + ".mp4"),
            ("local-output", "/api/assets/" + "0" * 64),
        ]
        for category, example in samples:
            with self.subTest(category=category):
                self.assertIn(category, release.risks(example))

    def test_public_examples(self):
        self.assertFalse(release.risks("yukiiframe@localhost"))
        self.assertFalse(release.risks("https://huggingface.co/weights"))
        self.assertFalse(release.risks("E:" + "/weights", "README.md"))
        self.assertTrue(release.risks("E:" + "/weights/personal", "README.md"))
        self.assertFalse(release.risks("/tm" + "p/data.tar:ro", "docs/deployment.md"))
        self.assertTrue(release.risks("/tm" + "p/data.tar/private", "docs/deployment.md"))
        self.assertTrue(release.risks("/" + "home/yukiiframe-secret", "Dockerfile"))

    def test_metadata(self):
        raw = ("author YukiiFrame Local <yukiiframe@localhost> 123 +0000\n"
               "committer YukiiFrame Local <yukiiframe@localhost> 123 +0000\n\nLocal edits")
        self.assertFalse(release.inspect_commit(raw))
        self.assertEqual(release.inspect_commit(raw.replace("Local <", "Person <", 1)), {"author-identity"})
        self.assertEqual(release.inspect_commit(raw + " " + "sk-" + "a" * 25), {"credential"})

    def test_excluded_material(self):
        for path in ("outputs/job.json", ".local/drafts", "models/manifest", "archive.zip",
                     "video.mp4", "weights.safetensors", "sub/.env.local"):
            self.assertIsNotNone(release.BLOCKED.search(path))
        self.assertIsNone(release.BLOCKED.search("tools/get_svd.py"))

    def test_demo_approval_is_bound_to_both_path_and_bytes(self):
        path, sample = "docs/yukiiframe-demo.mp4", b"reviewed fixture"
        self.assertTrue(release.BLOCKED.search(path))
        self.assertFalse(release.reviewed_media(path, sample))
        with patch.dict(release.REVIEWED_MEDIA, {path: hashlib.sha256(sample).hexdigest()}):
            self.assertTrue(release.reviewed_media(path, sample))
            self.assertFalse(release.reviewed_media(path, sample + b"extra"))
            self.assertFalse(release.reviewed_media(path, None))
            self.assertFalse(release.reviewed_media("outputs/yukiiframe-demo.mp4", sample))
            with patch.object(release, "LIMIT", 2):
                self.assertFalse(release.reviewed_media(path, sample))

    def test_no_command_details_on_error(self):
        with contextlib.redirect_stdout(io.StringIO()) as output:
            with patch.object(release, "check", side_effect=OSError("sensitive details")):
                self.assertEqual(release.main(), 2)
        self.assertNotIn("sensitive details", output.getvalue())
