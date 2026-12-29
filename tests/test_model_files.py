import hashlib
import json
import tempfile
import unittest
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from tools import get_lcm, get_svd
from tools.model_files import run


class ModelDownloadTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name)
        self.dest = self.base / "model"
        self.entry = dict(rfilename="sample", size=4, sha256=hashlib.sha256(b"test").hexdigest())
        self.manifest = self.base / "files.json"
        self.manifest.write_text(json.dumps([self.entry]))
        self.download = Mock()
        self.enterContext(patch.dict("sys.modules", {
            "huggingface_hub": SimpleNamespace(hf_hub_download=self.download)
        }))
        self.stdout = self.enterContext(redirect_stdout(StringIO()))

    def test_manifests_missing_offline(self):
        for cli in (get_lcm, get_svd):
            with self.subTest(repo=cli.REPO), patch.object(cli, "DEST", self.dest):
                self.assertEqual(cli.main(["--check"]), 1)
                self.assertFalse(self.dest.exists())
        self.download.assert_not_called()

    def test_local_digest_and_preserve_invalid(self):
        self.dest.mkdir()
        file = self.dest / "sample"
        file.write_bytes(b"test")
        self.assertEqual(run("repo", "rev", self.manifest, self.dest, ["--check"]), 0)
        self.assertNotIn(str(self.base), self.stdout.getvalue())
        self.assertIn("Ready: model", self.stdout.getvalue())
        file.write_bytes(b"fail")
        self.assertEqual(run("repo", "rev", self.manifest, self.dest, []), 1)
        self.assertEqual(file.read_bytes(), b"fail")
        self.download.assert_not_called()

    def test_download_revision_and_recheck(self):
        self.dest.mkdir()
        self.download.side_effect = lambda *args, **kw: (self.dest / kw["filename"]).write_bytes(b"test")
        self.assertEqual(run("repo", "rev", self.manifest, self.dest, []), 0)
        self.download.assert_called_once_with("repo", filename="sample", revision="rev", local_dir=self.dest)
