"""Real project routes in a private editor instance, never a running studio."""
import asyncio
import hashlib
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from aiohttp.test_utils import TestClient, TestServer
from PIL import Image

import projects
import server


class MediaAuditTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.enterContext(patch.dict("os.environ", YUKII_RUNTIME="editor"))
        directory = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.root = directory / "library"
        self.output = directory / "outputs"
        buf = io.BytesIO()
        Image.new("RGB", (80, 48), "skyblue").save(buf, "PNG")
        self.contents = buf.getvalue()
        self.output.mkdir()
        job = "d" * 32
        (self.output / (job + ".png")).write_bytes(self.contents)
        (self.output / (job + ".json")).write_text(json.dumps(dict(
            id=job, mode="img2img", status="done", created_at=1,
            input_url="/outputs/" + job + ".input.png", image_url="/outputs/" + job + ".png")))
        app = server.create_app([], self.output, library=self.root)
        self.client = await self.enterAsyncContext(TestClient(TestServer(app)))
        self.asset = await (await self.client.post("/api/assets", data=self.contents)).json()
        self.url = self.asset["url"]
        self.original = projects.asset_path(self.root, self.asset["id"])
        self.data = dict(title="Checks", document={"assets": [self.asset], "nodes": []})
        record = await (await self.client.post("/api/projects", json=self.data)).json()
        self.key = record["id"]
        self.path = "/api/projects/" + self.key
        self.endpoint = self.path + "/verify?version=1"

    async def verify(self, url=None, code=200):
        r = await self.client.post(self.endpoint, json={"url": url or self.url})
        result = await r.json()
        self.assertEqual(r.status, code, result)
        self.assertNotIn(str(self.root), str(result))
        return result.get("status")

    async def test_full_digest_differs_from_a_readable_file(self):
        # PNG readers accept trailing bytes. This still changes the original.
        self.assertEqual(await self.verify(), "verified")
        self.original.write_bytes(self.contents + b"tail")
        self.assertEqual((await self.client.get(self.url, headers={"Range": "bytes=0-0"})).status, 206)
        self.assertEqual(await self.verify(), "changed")
        self.original.write_bytes(b"")
        self.assertEqual(await self.verify(), "changed")
        self.original.unlink()
        self.assertEqual(await self.verify(), "missing")
        self.assertFalse((self.root / "recovery").exists())
        self.assertEqual(projects._read_raw(self.root, self.key)["version"], 1)

    async def test_matching_digest_does_not_imply_decodable(self):
        invalid = b"xxxxftypisom" + bytes(100)
        digest = hashlib.sha256(invalid).hexdigest()
        url = "/api/assets/" + digest
        (self.original.parent / (digest + ".mp4")).write_bytes(invalid)
        self.data["document"]["nodes"] = [
            dict(type="gen", versions=[dict(url=url, kind="video", params=dict(url=self.url))])]
        self.data["document"]["assets"] = []
        self.replace()
        self.assertEqual(await self.verify(url), "broken")
        self.assertEqual(await self.verify(), "verified")

    def replace(self):
        projects._save(self.root, self.key, dict(self.data, version=1))
        self.endpoint = self.path + "/verify?version=2"

    async def test_only_safe_project_references_and_current_revision(self):
        self.assertEqual(await self.verify(), "verified")
        with patch("media_audit.media_verify.verify") as decoder:
            for path in ("file:///x", "//example.invalid/clip", "/api/assets/../file", self.url + "?extra=1"):
                self.assertEqual(await self.verify(path), "invalid")
            await self.verify("/api/assets/" + "a" * 64, 400)
            response = await self.client.post(self.endpoint, json={"url": self.url, "path": "x"})
            self.assertEqual(response.status, 400)
            response = await self.client.post(self.endpoint, json={"url": "x" * 1024})
            self.assertEqual(response.status, 413)
            response = await self.client.post(self.endpoint, data=self.contents)
            self.assertEqual(response.status, 415)
            response = await self.client.post(self.endpoint, json={"url": self.url},
                                              headers={"Origin": "https://example.invalid"})
            self.assertEqual(response.status, 403)
            self.data["document"]["assets"] = []
            self.replace()
            await self.verify(code=400)
            self.endpoint = self.path + "/verify?version=1"
            await self.verify(code=409)
            decoder.assert_not_called()

    async def test_output_requires_a_published_job_and_an_actual_file(self):
        key = "d" * 32
        name = key + ".input.png"
        url = "/outputs/" + name
        unpublished = "/outputs/" + "e" * 32 + ".png"
        self.data["document"]["assetInfo"] = {url: {}, unpublished: {}}
        self.replace()
        (self.output / unpublished.split("/")[-1]).write_bytes(self.contents)
        self.assertEqual(await self.verify(unpublished), "unavailable")
        (self.output / name).write_bytes(self.contents)
        self.assertEqual(await self.verify(url), "decoded")
        (self.output / name).unlink()
        self.assertEqual(await self.verify(url), "unavailable")

    async def test_read_failure_is_not_permission_to_replace(self):
        with patch("media_audit.media_verify.verify", side_effect=PermissionError):
            self.assertEqual(await self.verify(), "failed")
        self.assertEqual(self.original.read_bytes(), self.contents)

    async def test_cancelled_client_stops_decoder_and_frees_slot(self):
        start = asyncio.Event()
        done = asyncio.Event()

        async def block(*args):
            start.set()
            try:
                await asyncio.Event().wait()
            finally:
                done.set()

        with patch("media_audit.media_verify.verify", block):
            pending = asyncio.create_task(self.verify())
            await asyncio.wait_for(start.wait(), 3)
            await self.verify(code=429)
            self.assertEqual((await self.client.get("/api/health")).status, 200)
            pending.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await pending
            await asyncio.wait_for(done.wait(), 3)
        for _ in range(20):
            reply = await self.client.post(self.endpoint, json={"url": self.url})
            if reply.status != 429:
                break
            await asyncio.sleep(.05)
        self.assertEqual(await reply.json(), {"status": "verified"})

    async def test_check_detects_edit_during_decode(self):
        async def edited(*args):
            self.replace()
            return "verified"

        with patch("media_audit.media_verify.verify", edited):
            await self.verify(code=409)
        self.assertEqual(await self.verify(), "verified")

    async def test_recovery_middleware_checks_zip_and_origin(self):
        path = self.path + "/recover-bundle?version=1"
        post = self.client.post
        self.assertEqual((await post(path, json={})).status, 415)
        self.assertEqual((await post(path, headers={"Content-Type": "application/zip",
                                                    "Origin": "https://example.invalid"})).status, 403)
