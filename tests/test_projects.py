import asyncio
import hashlib
import io
import tempfile
import unittest
import wave
from pathlib import Path
from unittest.mock import patch
from urllib.parse import quote

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
from PIL import Image

from projects import asset_path, captions, check_sequence, install


class LibraryTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name) / "library"
        self.client = await self.start()

    async def start(self):
        app = web.Application()
        install(app, self.root)
        client = TestClient(TestServer(app))
        await client.start_server()
        self.addAsyncCleanup(client.close)
        return client

    async def test_caption_track_validated_on_save_and_export_history(self):
        cue = dict(id="a", start=.1, end=.15, position="middle", style="plain", text="山谷\n🎞")
        seq = dict(width=1280, height=720, fps=24,
                   clips=[dict(url="/api/assets/" + "a" * 64, kind="image", duration=1)], audio=[])
        self.assertEqual(captions(seq), [])
        maximum = [dict(cue, id=str(i), start=i, end=i + 1, text="🌅" * 100) for i in range(64)]
        check_sequence(dict(seq, captions=maximum))
        last = dict(cue, id="b", start=.15, end=600)
        valid = dict(seq, captions=[cue, last])
        check_sequence(valid)
        created = await self.client.post("/api/projects", json=dict(title="字幕", document=dict(timeline=valid)))
        self.assertEqual(created.status, 201)
        record = await created.json()
        route = "/api/projects/" + record["id"]
        invalid = [None, 1, {}, [None], [cue, dict(last, id="a")], [cue, dict(last, start=.149)],
                   [last, cue], maximum + [dict(last, id="extra", start=65)]]
        for changes in (dict(id=" "), dict(id="z"*65), dict(start=True), dict(end=.149), dict(start=-1),
                        dict(end=.1501), dict(end=601), dict(style="bold"), dict(position=[]), dict(unknown=0),
                        dict(text=" "), dict(text="a\u0000b"), dict(text="a\n\nb"), dict(text="a\n "),
                        dict(text="🌅"*101), dict(text="a\nb\nc")):
            invalid.append([dict(cue, **changes)])
        for modified in [dict(seq, captions=c) for c in invalid] + [
                dict(seq, captionImages=[]), dict(seq, captionsHidden=1), dict(seq, captionsHidden="false")]:
            with self.assertRaises(ValueError):
                check_sequence(modified)
            r = await self.client.put(route, json=dict(record, document=dict(timeline=modified)))
            self.assertEqual(r.status, 400)
        self.assertEqual(await (await self.client.get(route)).json(), record)

    async def test_project_optimistic_update_persists(self):
        body = {"title": "场景", "document": {"nodes": [], "plugin": {"custom": [1, 2, 3]}}}
        result = await self.client.post("/api/projects", json=body)
        self.assertEqual(result.status, 201)
        created = await result.json()
        self.assertEqual(created["document"], body["document"])
        self.assertEqual(created["version"], 1)
        route = "/api/projects/" + created["id"]
        responses = await asyncio.gather(*[
            self.client.put(route, json=dict(created, title=title)) for title in ("镜头 A", "镜头 B")
        ])
        self.assertCountEqual([res.status for res in responses], [200, 409])
        updated = await next(r for r in responses if r.status == 200).json()
        self.assertEqual(updated["version"], 2)
        self.assertIn("error", await next(r for r in responses if r.status == 409).json())
        await self.client.close()
        reopened = await self.start()
        self.assertEqual(await (await reopened.get(route)).json(), updated)
        listing = await (await reopened.get("/api/projects")).json()
        self.assertEqual(listing["projects"], [{k: v for k, v in updated.items() if k != "document"}])

    async def test_reject_bad_project(self):
        for body in ([], {}, {"title": "", "document": {}}, {"title": "X", "document": []}):
            r = await self.client.post("/api/projects", json=body)
            self.assertEqual(r.status, 400)
            self.assertIn("error", await r.json())
        for path in ("/api/projects/bad", "/api/assets/abcd", "/api/assets/" + "0" * 64):
            self.assertEqual((await self.client.get(path)).status, 404)
        for key in ("../test", "/", "", "1" * 65):
            with self.assertRaises(FileNotFoundError):
                asset_path(self.root, key)
        self.assertFalse(list((self.root / "projects").iterdir()))

    async def make_project(self):
        document = {"nodes": [{"id": "video"}], "pending": {"video": {"id": "job"}},
                    "plugin": {"pending": 2}, "timeline": {"clips": ["scene"]}}
        res = await self.client.post("/api/projects", json={"title": "原件", "document": document})
        return await res.json()

    async def test_manual_snapshots_survive_restart(self):
        project = await self.make_project()
        route = "/api/projects/" + project["id"]
        snapshots = route + "/snapshots"
        self.assertEqual(await (await self.client.get(snapshots)).json(), {"snapshots": []})
        request = dict(title="  粗剪  ", version=1, document={"ignored": True})
        result = await self.client.post(snapshots, json=request)
        self.assertEqual(result.status, 201)
        first = await result.json()
        self.assertEqual(set(first), {"id", "title", "created_at", "version"})
        self.assertEqual(first["title"], "粗剪")
        self.assertEqual(await (await self.client.get(route)).json(), project)
        update = dict(project, document={"nodes": []})
        self.assertEqual((await self.client.put(route, json=update)).status, 200)
        self.assertEqual((await self.client.post(snapshots, json=request)).status, 409)
        result = await self.client.post(snapshots, json=dict(title="终剪", version=2))
        second = await result.json()
        await self.client.close()
        client = await self.start()
        self.assertEqual(await (await client.get(snapshots)).json(), {"snapshots": [second, first]})
        original = await (await client.get(snapshots + "/" + first["id"])).json()
        del project["document"]["pending"]
        self.assertEqual(original, dict(first, document=project["document"]))
        self.assertEqual((await (await client.get(route)).json())["document"], {"nodes": []})

    async def test_snapshot_ownership_validation_and_atomic_failure(self):
        a, b = await self.make_project(), await self.make_project()
        base = "/api/projects/" + a["id"] + "/snapshots"
        other = "/api/projects/" + b["id"] + "/snapshots"
        body = {"title": "单独保存", "version": 1}
        for bad in ([], {}, {"title": "缺版本"}, dict(body, title=" "),
                    dict(body, title="x" * 151), dict(body, version=True), dict(body, version=0)):
            self.assertEqual((await self.client.post(base, json=bad)).status, 400)
        self.assertEqual((await self.client.post(base, data="bad")).status, 415)
        self.assertEqual((await self.client.get("/api/projects/bad/snapshots")).status, 404)
        missing = "/api/projects/" + "f"*32 + "/snapshots"
        self.assertEqual((await self.client.post(missing, json=body)).status, 404)
        with patch("projects.os.fsync", side_effect=OSError("disk full")):
            self.assertEqual((await self.client.post(base, json=body)).status, 500)
        folder = self.root / "snapshots"
        self.assertFalse(list((folder / a["id"]).iterdir()))
        snap = await (await self.client.post(base, json=body)).json()
        url = other + "/" + snap["id"]
        self.assertEqual((await self.client.get(url)).status, 404)
        name = snap["id"] + ".json"
        (folder / b["id"]).mkdir(exist_ok=True)
        (folder / b["id"] / name).write_bytes((folder / a["id"] / name).read_bytes())
        self.assertEqual((await self.client.get(url)).status, 404)
        self.assertEqual(await (await self.client.get(other)).json(), {"snapshots": []})
        self.assertEqual((await self.client.get(base + "/abc")).status, 404)
        self.assertEqual((await self.client.delete(base + "/" + snap["id"])).status, 405)

    async def test_streamed_png_and_range(self):
        buffer = io.BytesIO()
        Image.new("RGB", (12, 10), "green").save(buffer, "PNG")
        raw = buffer.getvalue()

        async def chunks():
            yield raw[:5]
            yield raw[5:]

        result = await self.client.post("/api/assets", data=chunks(),
                                        headers={"X-File-Name": quote("../../测试.png", safe="")})
        self.assertEqual(result.status, 200)
        asset = await result.json()
        self.assertEqual(asset["id"], hashlib.sha256(raw).hexdigest())
        self.assertEqual(asset["name"], "测试.png")
        self.assertEqual(asset["kind"], "image")
        self.assertEqual(asset["size_bytes"], len(raw))
        self.assertEqual(asset_path(self.root, asset["id"]).read_bytes(), raw)
        duplicate = await (await self.client.post("/api/assets", data=raw)).json()
        self.assertEqual(duplicate["id"], asset["id"])
        self.assertEqual(len(list((self.root / "assets").iterdir())), 1)
        r = await self.client.get(asset["url"], headers={"Range": "bytes=1-15"})
        self.assertEqual(r.status, 206)
        self.assertEqual(r.content_type, "image/png")
        self.assertEqual(await r.read(), raw[1:16])

    async def test_wav(self):
        buf = io.BytesIO()
        with wave.open(buf, "wb") as audio:
            audio.setparams((1, 2, 8000, 100, "NONE", "NONE"))
            audio.writeframes(bytes(200))
        result = await self.client.post("/api/assets", data=buf.getvalue())
        asset = await result.json()
        self.assertEqual(asset["kind"], "audio")
        r = await self.client.get(asset["url"])
        self.assertEqual(await r.read(), buf.getvalue())

    async def test_reject_invalid_or_excessive_media(self):
        r = await self.client.post("/api/assets", data=b"<script>hello</script>",
                                   headers={"X-File-Name": "fake.png", "Content-Type": "image/png"})
        self.assertEqual(r.status, 415)
        self.assertIn("error", await r.json())

        async def chunks():
            yield bytes(4)
            yield bytes(6)

        with patch("projects.MAX_ASSET", 8):
            r = await self.client.post("/api/assets", data=chunks())
            self.assertEqual(r.status, 413)
        self.assertFalse(list((self.root / "assets").iterdir()))
