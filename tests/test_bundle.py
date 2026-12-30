import asyncio
import copy
import hashlib
import io
import json
import stat
import tempfile
from threading import Event
from types import SimpleNamespace
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
from PIL import Image

import project_bundle as bundle
import projects
import render


def rewrite(raw, mutate):
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        files = {key: z.read(key) for key in z.namelist()}
    doc = json.loads(files.pop("project.json"))
    mutate(files, doc)
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w") as z:
        z.writestr("project.json", json.dumps(doc))
        for key, data in files.items():
            z.writestr(key, data)
    return stream.getvalue()


class BundleTests(unittest.IsolatedAsyncioTestCase):
    async def start(self, base):
        app = web.Application()
        library, output = base / "library", base / "outputs"
        projects.install(app, library)
        render.install(app, library, output)
        bundle.install(app, library, output)
        client = TestClient(TestServer(app))
        await client.start_server()
        self.addAsyncCleanup(client.close)
        return client

    async def asyncSetUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.a = Path(temp.name) / "source"
        self.b = Path(temp.name) / "destination"
        self.writer = await self.start(self.a)
        self.reader = await self.start(self.b)
        png = io.BytesIO()
        Image.new("RGB", (3, 4)).save(png, "PNG")
        self.png = png.getvalue()
        self.asset = await (await self.writer.post("/api/assets", data=self.png)).json()
        self.still = "a" * 32 + ".png"
        Image.new("RGB", (4, 5)).save(self.a / "outputs" / self.still)
        self.video = "b" * 32 + ".mp4"
        self.movie = "c" * 32 + ".mp4"
        # Signature fixtures, never passed to a decoder.
        (self.a / "outputs" / self.video).write_bytes(b"\x00\x00\x00\x14ftypisom\x00\x00\x00\x01isom")
        (self.a / "outputs" / "exports" / self.movie).write_bytes(
            b"\x00\x00\x00\x14ftypmp42\x00\x00\x00\x01mp42")
        version = dict(url="/outputs/" + self.still, kind="image", id="v1",
                       params=dict(url=self.asset["url"], model_id="test-id"))
        clip = dict(id="clip", url="/outputs/" + self.video, kind="video",
                    duration=2, start=0, originNodeId="imageNode")
        sequence = dict(width=1280, height=720, fps=24, clips=[clip], audio=[])
        self.doc = dict(
            schema=2, assets=[self.asset], groups=[], view=None, pending={"genNode": {"id": "job"}},
            nodes=[dict(id="genNode", type="gen", x=0, y=0, size="512x512", model="test-id",
                        versions=[version]),
                   dict(id="imageNode", type="result", x=400, y=0, pinned="v1")],
            edges=[dict(id="link", port="result", **{"from": "genNode", "to": "imageNode"})],
            timeline=sequence, assetInfo={version["url"]: dict(name="北极", favorite=True)},
            exports=[dict(url="/exports/" + self.movie, created=1, sequence=copy.deepcopy(sequence))],
        )
        self.record = await (await self.writer.post("/api/projects", json=dict(
            title="示例", document=self.doc))).json()
        self.path = "/api/projects/" + self.record["id"] + "/bundle"

    async def pack(self):
        r = await self.writer.get(self.path + "?version=1")
        self.assertEqual(r.status, 200)
        self.assertEqual(r.content_type, "application/zip")
        self.assertIn("attachment", r.headers["Content-Disposition"])
        return await r.read()

    async def send(self, raw, expected=201):
        r = await self.reader.post("/api/bundles", data=raw, headers={"Content-Type": "application/zip"})
        payload = await r.json()
        self.assertEqual(r.status, expected, payload)
        return payload

    def assert_untouched(self):
        for folder in ("library/projects", "library/assets", "outputs/exports"):
            self.assertEqual(list((self.b / folder).iterdir()), [])

    async def test_h3_text_wire_survives_bundle(self):
        doc = copy.deepcopy(self.doc)
        doc["nodes"][0].update(video=True, model="h3", steps=8, h3=True, turbo=True,
                               fps=24, frames=22, video_size="384x384", prompt="", versions=[])
        doc["nodes"][1]["pinned"] = None
        doc["nodes"].append(dict(id="textNode", type="text", x=-360, y=0, prompt="海边"))
        doc["edges"].append({"id": "wire", "from": "textNode", "to": "genNode", "port": "text"})
        doc.update(assets=[], timeline=None, exports=[], assetInfo={}, pending={})
        created = await self.writer.post("/api/projects", json=dict(title="测试", document=doc))
        self.assertEqual(created.status, 201, await created.text())
        key = (await created.json())["id"]
        packed = await self.writer.get(f"/api/projects/{key}/bundle?version=1")
        self.assertEqual(packed.status, 200)
        restored = (await self.send(await packed.read()))["document"]
        self.assertEqual(restored["edges"], doc["edges"])
        self.assertEqual(restored["nodes"][-1]["prompt"], "海边")

    async def test_h3_video_take_survives_export_after_switch_to_svd(self):
        doc = copy.deepcopy(self.doc)
        node = doc["nodes"][0]
        node.update(video=True, model="svd", steps=25)
        take = node["versions"][0]
        take.update(kind="video", url="/outputs/" + self.video)
        take["params"].update(h3=True, model_id="h3", steps=8, turbo=True, fps=24,
                              frames=22, video_size="384x384", prompt="海浪")
        doc["assetInfo"] = {}
        doc["timeline"].update(width=384, height=384)
        doc["timeline"]["clips"][0].update(duration=.916667, assetId=take["id"])
        created = await self.writer.post("/api/projects", json=dict(title="测试", document=doc))
        self.assertEqual(created.status, 201, await created.text())
        key = (await created.json())["id"]
        packed = await self.writer.get(f"/api/projects/{key}/bundle?version=1")
        self.assertEqual(packed.status, 200)
        restored = (await self.send(await packed.read()))["document"]
        self.assertEqual(restored["nodes"][0]["versions"][0]["params"], take["params"])
        self.assertEqual(restored["timeline"]["clips"][0]["duration"], .916667)
        self.assertEqual(restored["timeline"]["fps"], 24)

    async def test_ph3_remaps_ordered_references_in_nodes_and_takes(self):
        doc = copy.deepcopy(self.doc)
        node = doc["nodes"][0]
        image = "d" * 32 + ".png"
        Image.new("RGB", (6, 5)).save(self.a / "outputs" / image)
        node["extra_images"] = ["/outputs/" + image, "/outputs/" + self.still]
        node["versions"][0]["params"]["extra_images"] = node["extra_images"][::-1]
        created = await self.writer.post("/api/projects", json=dict(title="多图", document=doc))
        self.assertEqual(created.status, 201, await created.text())
        key = (await created.json())["id"]
        packed = await self.writer.get(f"/api/projects/{key}/bundle?version=1")
        self.assertEqual(packed.status, 200)
        restored = (await self.send(await packed.read()))["document"]
        gen = restored["nodes"][0]
        refs = gen["extra_images"]
        self.assertRegex(refs[0], r"^/api/assets/[a-f0-9]{64}$")
        self.assertNotEqual(*refs)
        self.assertEqual(refs[1], gen["versions"][0]["url"])
        self.assertEqual(gen["versions"][0]["params"]["extra_images"], refs[::-1])
        self.assertEqual(bundle._originals(restored)[refs[0]], "image")

    async def test_h3_rebinds_tail_referenced_only_by_node_and_history(self):
        doc = copy.deepcopy(self.doc)
        node = doc["nodes"][0]
        controls = dict(h3=True, steps=8, turbo=True, fps=24, frames=22, segments=3,
                        video_size="640x384", prompt="海浪", image_crop=dict(x=.2, y=1, zoom=2),
                        end_image="/outputs/" + self.still, end_image_crop=dict(x=.3, y=.5, zoom=2))
        node.update(video=True, model="h3", **controls)
        take = node["versions"][0]
        take.update(kind="video", url="/outputs/" + self.video)
        take["params"].update(model_id="h3", **controls)
        doc["assetInfo"] = {}
        doc["timeline"].update(width=640, height=384)
        created = await self.writer.post("/api/projects", json=dict(title="测试", document=doc))
        self.assertEqual(created.status, 201, await created.text())
        key = (await created.json())["id"]
        packed = await self.writer.get(f"/api/projects/{key}/bundle?version=1")
        self.assertEqual(packed.status, 200)
        restored = (await self.send(await packed.read()))["document"]
        gen = restored["nodes"][0]
        self.assertRegex(gen["end_image"], r"^/api/assets/[a-f0-9]{64}$")
        self.assertEqual(gen["end_image_crop"], controls["end_image_crop"])
        self.assertEqual(gen["versions"][0]["params"], dict(take["params"], end_image=gen["end_image"]))
        self.assertNotIn(self.still, json.dumps(restored))
        self.assertEqual(bundle._originals(restored)[gen["end_image"]], "image")

    async def test_shot_family_round_trip_with_live_and_deleted_root(self):
        for deleted in (False, True):
            with self.subTest(deleted=deleted):
                doc = copy.deepcopy(self.doc)
                root = doc["nodes"].pop()
                edge = doc["edges"].pop()
                for i in (1, 2):
                    key = f"00000000-0000-4000-8000-{i:012d}"
                    doc["nodes"].append(dict(root, id=key, shotFamily=root["id"], y=i * 400))
                    doc["edges"].append(dict(edge, id=f"fork{i}", to=key))
                if not deleted:
                    doc["nodes"].append(root)
                    doc["edges"].append(edge)
                created = await self.writer.post("/api/projects", json=dict(title="副本", document=doc))
                self.assertEqual(created.status, 201, await created.text())
                project = await created.json()
                packed = await self.writer.get(f"/api/projects/{project['id']}/bundle?version=1")
                self.assertEqual(packed.status, 200)
                restored = (await self.send(await packed.read()))["document"]
                self.assertEqual(restored["nodes"][1:], doc["nodes"][1:])
                self.assertEqual(restored["edges"], doc["edges"])
                self.assertEqual(restored["timeline"]["clips"][0]["originNodeId"], root["id"])

    async def test_invalid_shot_families_rejected_before_import(self):
        raw = await self.pack()
        for family in (None, False, 3, [], {}, "", "canvas", "imageNode", "genNode", "imageNode\n"):
            with self.subTest(family=family):
                await self.send(rewrite(raw, lambda _, obj:
                                obj["document"]["nodes"][1].update(shotFamily=family)), 400)
        await self.send(rewrite(raw, lambda _, obj:
                        obj["document"]["nodes"][0].update(shotFamily="imageNode")), 400)
        for family in ("imageNode", "textNode"):
            # A -> B -> A is a cycle and A -> B -> deleted is still a chain.
            def chain(_, obj):
                nodes = obj["document"]["nodes"]
                fork = "00000000-0000-4000-8000-000000000001"
                nodes[1]["shotFamily"] = fork
                nodes.append(dict(nodes[1], id=fork, shotFamily=family))

            await self.send(rewrite(raw, chain), 400)
        self.assert_untouched()

    async def recovery_project(self, data, *, history_only=False, kind="image"):
        url = "/api/assets/" + hashlib.sha256(data).hexdigest()
        doc = copy.deepcopy(self.doc)
        if history_only:
            doc["assets"] = []
            versions = doc["nodes"][0]["versions"]
            versions[0]["params"]["url"] = url
            versions.append(dict(versions[0], id="v2", params={}))
            doc["nodes"][1]["pinned"] = None
            self.assertEqual(json.dumps(doc).count(url), 1)
        else:
            doc["assets"] = [dict(url=url, name="original.dat", kind=kind)]
            doc["nodes"][0]["versions"][0]["params"] = {}
        response = await self.writer.post("/api/projects", json=dict(title="原件", document=doc))
        self.assertEqual(response.status, 201, await response.text())
        return "/api/projects/" + (await response.json())["id"]

    async def recover(self, path, data, expected, query="?version=1", mime="application/octet-stream",
                      repair=None, missing=None):
        reply = await self.writer.post(path + "/recover" + query, data=data, headers={
            "Content-Type": mime, "X-File-Name": "completely-different.mp4",
            **({"X-Yukii-Repair": repair} if repair is not None else {}),
            **({"X-Yukii-Missing": missing} if missing is not None else {}),
        })
        result = await reply.json()
        self.assertEqual(reply.status, expected, result)
        if expected != 201:
            self.assertEqual(result.keys(), {"error"})
            self.assertNotIn(str(self.a), result["error"])
        return result

    async def recovery_zip(self):
        raw = await self.pack()
        still = (self.a / "outputs" / self.still).read_bytes()
        first, second = self.asset["id"], hashlib.sha256(still).hexdigest()
        doc = dict(schema=2, nodes=[], edges=[], groups=[], assets=[
            self.asset, dict(kind="image", id=second, url="/api/assets/" + second)])
        r = await self.reader.post("/api/projects", json=dict(title="接收原件", document=doc))
        self.assertEqual(r.status, 201)
        self.destination = "/api/projects/" + (await r.json())["id"]
        return raw, first, second, still

    async def recover_bundle(self, raw, *, missing="", repair="", expected=200, query="?version=1",
                             mime="application/zip"):
        response = await self.reader.post(self.destination + "/recover-bundle" + query, data=raw,
                                          headers={"Content-Type": mime, "X-Yukii-Missing": missing,
                                                   "X-Yukii-Repair": repair})
        result = await response.json()
        self.assertEqual(response.status, expected, result)
        if expected != 200:
            self.assertEqual(result.keys(), {"error"})
            self.assertNotIn(str(self.b), result["error"])
        return result

    def test_originals_can_inventory_outputs_without_enabling_their_recovery(self):
        doc = copy.deepcopy(self.doc)
        image = "/outputs/" + "e" * 32 + ".input.png"
        doc["nodes"][0]["versions"].append(dict(kind="image", url="invalid", params=dict(url=image)))
        self.assertEqual(bundle._originals(doc), {self.asset["url"]: "image"})
        self.assertEqual(bundle._originals(doc, include_outputs=True), {
            self.asset["url"]: "image", image: "image", "/outputs/" + self.still: "image",
            "/outputs/" + self.video: "video", "/exports/" + self.movie: "video"})

    async def test_repair_requires_authorization_and_preserves_a_unique_backup(self):
        path = self.path.removesuffix("/bundle")
        root = self.a / "library"
        key = self.asset["id"]
        target = projects.asset_path(root, key)
        before = await (await self.writer.get(path)).json()
        await self.recover(path, self.png, 409, repair=key)
        self.assertEqual(target.read_bytes(), self.png)
        self.assertFalse((root / "recovery").exists())
        for data in [b"bad-1", b"bad-2"]:
            target.write_bytes(data)
            await self.recover(path, self.png, 409, repair="e" * 64)
            await self.recover(path, self.png, 409, repair=key, query="?version=2")
            self.assertEqual(target.read_bytes(), data)
            restored = await self.recover(path, self.png, 201, repair="b"*64 + ", " + key)
            self.assertEqual(restored, dict(kind="image", url=self.asset["url"], repaired=True))
            self.assertEqual(target.read_bytes(), self.png)
        self.assertEqual(sorted(f.read_bytes() for f in (root / "recovery").iterdir()), [b"bad-1", b"bad-2"])
        self.assertEqual(await (await self.writer.get(path)).json(), before)

    async def test_single_optional_missing_allowlist_and_explicit_empty_selection(self):
        root, key = self.a / "library", self.asset["id"]
        target = projects.asset_path(root, key)
        target.unlink()
        path = self.path.removesuffix("/bundle")
        for missing in ("-", "", "f"*64):
            await self.recover(path, self.png, 422, missing=missing)
            self.assertFalse(target.exists())
        await self.recover(path, self.png, 400, missing="bad")
        await self.recover(path, self.png, 201, missing="f"*64 + "," + key)
        target.write_bytes(b"broken")
        await self.recover(path, self.png, 409, missing=key)
        self.assertEqual(target.read_bytes(), b"broken")
        repaired = await self.recover(path, self.png, 201, missing="-", repair=key)
        self.assertTrue(repaired["repaired"])
        target.unlink()
        await self.recover(path, self.png, 201, missing="-", repair=key)
        self.assertEqual(target.read_bytes(), self.png)

    async def test_concurrent_repair_backs_up_only_the_original(self):
        root, key = self.a / "library", self.asset["id"]
        target = projects.asset_path(root, key)
        target.write_bytes(b"old")
        path = self.path.removesuffix("/bundle") + "/recover?version=1"
        async def repair():
            async with self.writer.post(path, data=self.png, headers={"X-Yukii-Repair": key}) as response:
                await response.read()
                return response.status
        self.assertEqual(sorted(await asyncio.gather(*(repair() for _ in range(3)))), [201, 409, 409])
        self.assertEqual([p.read_bytes() for p in (root / "recovery").iterdir()], [b"old"])
        self.assertEqual(target.read_bytes(), self.png)

    async def test_repair_checks_links_and_backup_failure_before_replacement(self):
        path = self.path.removesuffix("/bundle")
        root, key = self.a / "library", self.asset["id"]
        target = projects.asset_path(root, key)
        target.write_bytes(b"broken")
        with patch.object(bundle.os, "fsync", side_effect=OSError(str(root))):
            await self.recover(path, self.png, 500, repair=key)
        self.assertEqual(target.read_bytes(), b"broken")
        self.assertEqual(list((root / "recovery").iterdir()), [])
        duplicate = target.with_suffix(".jpg")
        duplicate.write_bytes(b"also broken")
        await self.recover(path, self.png, 409, repair=key)
        self.assertEqual(target.read_bytes(), b"broken")
        self.assertEqual(duplicate.read_bytes(), b"also broken")

    async def test_repair_version_rechecked_after_backup_without_holding_project_lock(self):
        path = self.path.removesuffix("/bundle")
        root, key = self.a / "library", self.asset["id"]
        target = projects.asset_path(root, key)
        target.write_bytes(b"broken")
        copied, release = Event(), Event()
        backup = bundle._backup

        def paused(*args):
            saved = backup(*args)
            copied.set()
            if not release.wait(8):
                raise TimeoutError
            return saved

        with patch.object(bundle, "_backup", paused):
            task = asyncio.create_task(self.recover(path, self.png, 409, repair=key))
            try:
                self.assertTrue(await asyncio.to_thread(copied.wait, 3))
                updated = await self.writer.put(path, json=dict(version=1, title="修改", document=self.doc))
                self.assertEqual(updated.status, 200)
            finally:
                release.set()
            await task
        self.assertEqual(target.read_bytes(), b"broken")
        self.assertEqual(list((root / "recovery").iterdir()), [])

    async def test_repair_refuses_a_symlink_even_if_the_link_target_is_missing(self):
        path = self.path.removesuffix("/bundle")
        root, key = self.a / "library", self.asset["id"]
        target = projects.asset_path(root, key)
        target.unlink()
        outside = self.a / "elsewhere"
        try:
            target.symlink_to(outside)
        except OSError as exc:
            self.skipTest("Symlinks not available: " + str(exc))
        await self.recover(path, self.png, 409, repair=key)
        self.assertFalse(outside.exists())
        outside.write_bytes(b"original bytes")
        await self.recover(path, self.png, 409, repair=key)
        self.assertTrue(target.is_symlink())
        self.assertEqual(outside.read_bytes(), b"original bytes")
        self.assertFalse((root / "recovery").exists())

    def test_existing_refuses_links_without_needing_windows_symlink_privileges(self):
        target = self.a / "library" / "assets" / (self.asset["id"] + ".jpg")
        for mode, links, flags in ((stat.S_IFLNK, 1, 0), (stat.S_IFREG, 2, 0),
                                   (stat.S_IFREG, 1, stat.FILE_ATTRIBUTE_REPARSE_POINT)):
            metadata = SimpleNamespace(st_mode=mode, st_nlink=links, st_file_attributes=flags)
            with patch.object(Path, "lstat", return_value=metadata), self.assertRaises(FileExistsError):
                bundle._existing(target)

    async def test_another_writer_repaired_file_while_backup_was_running(self):
        root, key = self.a / "library", self.asset["id"]
        target = projects.asset_path(root, key)
        target.write_bytes(b"broken")
        backup = bundle._backup

        def race(*args):
            saved = backup(*args)
            target.write_bytes(self.png)
            return saved

        with patch.object(bundle, "_backup", race):
            await self.recover(self.path.removesuffix("/bundle"), self.png, 409, repair=key)
        self.assertEqual(target.read_bytes(), self.png)
        self.assertEqual(list((root / "recovery").iterdir()), [])

    async def test_recover_bundle_selects_only_referenced_originals_and_never_imports(self):
        raw, first, second, still = await self.recovery_zip()
        root = self.b / "library"
        before = await (await self.reader.get(self.destination)).json()
        video = hashlib.sha256((self.a / "outputs" / self.video).read_bytes()).hexdigest()
        empty = dict(restored=[], repaired=[])
        self.assertEqual(await self.recover_bundle(raw), empty)
        self.assertEqual(await self.recover_bundle(raw, repair=video), empty)
        self.assertEqual(await self.recover_bundle(raw, missing=first), dict(restored=[self.asset["url"]], repaired=[]))
        target = projects.asset_path(root, first)
        self.assertEqual(target.read_bytes(), self.png)
        self.assertEqual(list(target.parent.iterdir()), [target])
        target.write_bytes(b"damaged")
        self.assertEqual(await self.recover_bundle(raw, missing=first), empty)
        self.assertEqual(target.read_bytes(), b"damaged")
        result = await self.recover_bundle(raw, repair=first + "," + second)
        self.assertEqual(result, dict(restored=["/api/assets/" + second], repaired=[self.asset["url"]]))
        self.assertEqual(target.read_bytes(), self.png)
        self.assertEqual(projects.asset_path(root, second).read_bytes(), still)
        self.assertEqual(await self.recover_bundle(raw, repair=first + "," + second), empty)
        self.assertEqual([p.read_bytes() for p in (root / "recovery").iterdir()], [b"damaged"])
        self.assertEqual(await (await self.reader.get(self.destination)).json(), before)
        self.assertEqual(len(list((root / "projects").iterdir())), 1)
        self.assertEqual(list((self.b / "outputs/exports").iterdir()), [])

    async def test_recover_bundle_checks_headers_and_complete_selected_payload_before_writes(self):
        raw, first, second, _ = await self.recovery_zip()
        for invalid in ["abc", first + ",", ",".join([first] * 65)]:
            await self.recover_bundle(raw, repair=invalid, expected=400)
            await self.recover_bundle(raw, missing=invalid, expected=400)
            await self.recover(self.path.removesuffix("/bundle"), self.png, 400, repair=invalid)
        await self.recover_bundle(raw, missing=first, repair=first, expected=400)
        await self.recover_bundle(raw, missing=first, query="?version=2", expected=409)
        await self.recover_bundle(raw, missing=first, query="", expected=400)
        await self.recover_bundle(raw, missing=first, mime="application/octet-stream", expected=415)
        with patch.object(bundle, "MAX_BYTES", len(raw) - 1):
            await self.recover_bundle(raw, missing=first, expected=413)
        def wrong_bytes(files, doc):
            files["media/" + second] = b"not the expected content"
        def unsafe_name(files, doc):
            files["../private"] = b"do not write"
        def wrong_extension(files, doc):
            doc["files"][self.asset["url"]] = first + ".jpg"
        for invalid_zip in (rewrite(raw, wrong_bytes), rewrite(raw, unsafe_name),
                            rewrite(raw, wrong_extension), raw[:-8]):
            await self.recover_bundle(invalid_zip, missing=first + "," + second, expected=400)
        self.assertEqual(list((self.b / "library/assets").iterdir()), [])

    async def test_recover_bundle_rolls_back_if_publish_fails_partway(self):
        raw, first, second, _ = await self.recovery_zip()
        root = self.b / "library"
        target = root / "assets" / (first + ".png")
        target.write_bytes(b"broken")
        publish = bundle._publish_original
        def interrupt(item):
            if item.target.stem == second:
                raise OSError(str(root))
            publish(item)
        with patch.object(bundle, "_publish_original", interrupt):
            await self.recover_bundle(raw, repair=first + "," + second, expected=500)
        self.assertEqual(target.read_bytes(), b"broken")
        self.assertEqual(list(target.parent.iterdir()), [target])
        self.assertEqual(list((root / "recovery").iterdir()), [])

    async def test_recover_bundle_blocked_backup_rejects_entire_batch(self):
        raw, first, second, _ = await self.recovery_zip()
        root = self.b / "library"
        target = root / "assets" / (second + ".png")
        target.write_bytes(b"broken")
        (root / "recovery").write_bytes(b"not a folder")
        await self.recover_bundle(raw, missing=first, repair=second, expected=500)
        self.assertEqual(target.read_bytes(), b"broken")
        self.assertEqual((root / "recovery").read_bytes(), b"not a folder")
        self.assertEqual(list(target.parent.iterdir()), [target])

    async def test_recover_only_historical_input_then_round_trip_archive(self):
        path = await self.recovery_project(self.png, history_only=True)
        original = projects.asset_path(self.a / "library", self.asset["id"])
        original.unlink()
        before = await (await self.writer.get(path)).json()
        archive = path + "/bundle?version=1"
        self.assertEqual((await self.writer.get(archive)).status, 404)
        restored = await self.recover(path, self.png, 201)
        self.assertEqual(restored, {"url": self.asset["url"], "kind": "image"})
        self.assertEqual(list(original.parent.iterdir()), [original])
        self.assertEqual(original.read_bytes(), self.png)
        self.assertEqual(await (await self.writer.get(path)).json(), before)
        response = await self.writer.get(archive)
        self.assertEqual(response.status, 200)
        imported = await self.send(await response.read())
        doc = imported["document"]
        self.assertEqual(doc["assets"], [])
        older, latest = doc["nodes"][0]["versions"]
        self.assertNotIn("url", latest["params"])
        self.assertEqual(older["params"]["url"], self.asset["url"])
        self.assertEqual(await (await self.reader.get(self.asset["url"])).read(), self.png)
        self.assertEqual(await (await self.writer.get(path)).json(), before)

    async def test_recover_draft_with_unrelated_unfinished_graph(self):
        draft = dict(schema=2, assets=[], groups=[], edges=[], nodes=[
            dict(type="asset", id="legacy", asset=self.asset), dict(type="gen", versions=[])])
        reply = await self.writer.post("/api/projects", json=dict(title="未完成", document=draft))
        self.assertEqual(reply.status, 201)
        path = "/api/projects/" + (await reply.json())["id"]
        original = projects.asset_path(self.a / "library", self.asset["id"])
        original.unlink()
        await self.recover(path, self.png, 201)
        self.assertEqual(original.read_bytes(), self.png)
        self.assertEqual((await (await self.writer.get(path)).json())["document"], draft)

    async def test_recover_rejects_other_projects_mismatches_versions_and_wrong_type(self):
        path = "/api/projects/" + self.record["id"]
        other = await self.recovery_project(b"unrelated")
        original = projects.asset_path(self.a / "library", self.asset["id"])
        original.unlink()
        await self.recover(other, self.png, 422)
        await self.recover(path, (self.a / "outputs" / self.still).read_bytes(), 422)
        await self.recover(path, self.png + b"extra", 422)
        await self.recover(path, self.png, 415, mime="image/png")
        await self.recover("/api/projects/" + "f" * 32, self.png, 404)
        await self.recover(path, self.png, 409, "?version=2")
        for query in ("", "?version=0", "?version=invalid"):
            await self.recover(path, self.png, 400, query)
        self.assertEqual(list(original.parent.iterdir()), [])

    async def test_recover_audio_referenced_only_in_export_history(self):
        # The same container signature could also represent a video. Retain
        # the kind recorded on the archived audio track, ignoring file names.
        data = b"\x00\x00\x00\x14ftypisom\x00\x00\x00\x02isom"
        url = "/api/assets/" + hashlib.sha256(data).hexdigest()
        sequence = copy.deepcopy(self.doc["timeline"])
        sequence["audio"] = [dict(id="voice", kind="audio", url=url, at=0, start=0, duration=1)]
        key = self.record["id"]
        projects.record_export(self.a / "library", key, self.a / "outputs",
                               self.doc["exports"][0]["url"], sequence)
        path = "/api/projects/" + key
        before = await (await self.writer.get(path)).json()
        self.assertEqual(json.dumps(before["document"]).count(url), 1)
        self.assertEqual(await self.recover(path, data, 201), {"kind": "audio", "url": url})
        response = await self.writer.get(url)
        self.assertEqual(response.content_type, "audio/mp4")
        self.assertEqual(await response.read(), data)
        self.assertEqual(await (await self.writer.get(path)).json(), before)

    async def test_recover_storage_failure_cleans_staged_file_and_redacts_path(self):
        path = "/api/projects/" + self.record["id"]
        original = projects.asset_path(self.a / "library", self.asset["id"])
        original.unlink()
        with patch.object(projects, "_detect", side_effect=OSError(str(original))):
            await self.recover(path, self.png, 500)
        self.assertEqual(list(original.parent.iterdir()), [])

    async def test_recover_rejects_bad_media_even_with_matching_digest(self):
        original = projects.asset_path(self.a / "library", self.asset["id"])
        original.unlink()
        for data in (b"", b"this is not a media file", self.png[:35]):
            path = await self.recovery_project(data)
            await self.recover(path, data, 400)
        path = await self.recovery_project(self.png, kind="video")
        await self.recover(path, self.png, 400)
        self.assertEqual(list(original.parent.iterdir()), [])

    async def test_recover_checks_length_and_streaming_size_and_cleans_staging(self):
        path = "/api/projects/" + self.record["id"]
        original = projects.asset_path(self.a / "library", self.asset["id"])
        original.unlink()

        async def stream():
            yield self.png[:-1]
            await asyncio.sleep(0)
            yield self.png[-1:]

        with patch.object(projects, "MAX_ASSET", len(self.png) - 1):
            await self.recover(path, self.png, 413)
            await self.recover(path, stream(), 413)
        self.assertEqual(list(original.parent.iterdir()), [])
        with patch.object(projects, "MAX_ASSET", len(self.png)):
            await self.recover(path, stream(), 201)
        self.assertEqual(list(original.parent.iterdir()), [original])

    async def test_recover_does_not_overwrite_same_or_alternative_extension(self):
        path = "/api/projects/" + self.record["id"]
        original = projects.asset_path(self.a / "library", self.asset["id"])
        await self.recover(path, self.png, 409)
        self.assertEqual(original.read_bytes(), self.png)
        for candidate in (original, original.with_suffix(".jpg")):
            candidate.write_bytes(b"keep these bytes")
            await self.recover(path, self.png, 409)
            self.assertEqual(candidate.read_bytes(), b"keep these bytes")
            self.assertEqual(list(original.parent.iterdir()), [candidate])
            candidate.unlink()

    async def test_recover_concurrent_requests_only_one_publish(self):
        path = self.path.removesuffix("/bundle") + "/recover?version=1"
        original = projects.asset_path(self.a / "library", self.asset["id"])
        original.unlink()
        replies = await asyncio.gather(*(self.writer.post(path, data=self.png) for _ in range(3)))
        self.assertEqual(sorted(reply.status for reply in replies), [201, 409, 409])
        for reply in replies:
            await reply.read()
        self.assertEqual(list(original.parent.iterdir()), [original])
        self.assertEqual(original.read_bytes(), self.png)

    async def test_recover_rechecks_version_at_publish(self):
        path = "/api/projects/" + self.record["id"]
        original = projects.asset_path(self.a / "library", self.asset["id"])
        original.unlink()
        detected, release = Event(), Event()
        detect = projects._detect

        def blocked(source, audio):
            suffix = detect(source, audio)
            detected.set()
            if not release.wait(8):
                raise TimeoutError
            return suffix

        with patch.object(projects, "_detect", blocked):
            task = asyncio.create_task(self.recover(path, self.png, 409))
            try:
                self.assertTrue(await asyncio.to_thread(detected.wait, 3))
                response = await self.writer.put(path, json=dict(version=1, title="修改", document=self.doc))
                self.assertEqual(response.status, 200)
            finally:
                release.set()
            await task
        self.assertEqual(list(original.parent.iterdir()), [])
        self.assertEqual((await (await self.writer.get(path)).json())["version"], 2)
        await self.recover(path, self.png, 201, "?version=2")

    async def test_named_snapshot_exports_only_its_original_revision(self):
        path = "/api/projects/" + self.record["id"]
        snapshot = await (await self.writer.post(path + "/snapshots", json={
            "title": "锁定镜头", "version": 1,
        })).json()
        url = path + "/snapshots/" + snapshot["id"] + "/bundle"
        later = copy.deepcopy(self.doc)
        later["nodes"][1]["pinned"] = None
        later["exports"] = []
        later["timeline"]["clips"][0]["duration"] = 3
        later["nodes"].append(dict(type="text", id="textNode", x=1, y=2, prompt="newer-private-draft"))
        update = await self.writer.put(path, json=dict(version=1, title="新项目名", document=later))
        self.assertEqual(update.status, 200)
        r = await self.writer.get(url + "?version=1")
        self.assertEqual(r.status, 200)
        self.assertIn(".yukii.zip", r.headers["Content-Disposition"])
        data = await r.read()
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            manifest = archive.read("project.json")
            self.assertNotIn(b"newer-private-draft", manifest)
            self.assertNotIn(snapshot["id"].encode(), manifest)
            self.assertNotIn(b'"pending"', manifest)
            saved = json.loads(manifest)
            self.assertEqual(saved["title"], "锁定镜头")
            self.assertEqual(saved["document"]["exports"], self.doc["exports"])
        copied = await self.send(data)
        restored = copied["document"]
        self.assertEqual(restored["nodes"][1]["pinned"], "v1")
        self.assertEqual(restored["timeline"]["clips"][0]["duration"], 2)
        self.assertEqual((await self.writer.get(url + "?version=2")).status, 409)
        another = await (await self.writer.post("/api/projects", json=dict(title="其他", document=later))).json()
        other = url.replace(self.record["id"], another["id"])
        self.assertEqual((await self.writer.get(other + "?version=1")).status, 404)
        self.assertEqual((await self.writer.get(url.replace(snapshot["id"], "bad")+"?version=1")).status, 404)
        self.assertEqual((await (await self.writer.get(path)).json())["document"]["nodes"][-1]["prompt"],
                         "newer-private-draft")
        (self.a / "outputs" / "exports" / self.movie).unlink()
        self.assertEqual((await self.writer.get(url + "?version=1")).status, 404)

    async def test_round_trip_two_libraries_and_reimport(self):
        raw = await self.pack()
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            self.assertEqual(len(archive.namelist()), 5)
            data = archive.read("project.json")
            self.assertNotIn(b'"pending"', data)
            self.assertNotIn(self.record["id"].encode(), data)
        result = await self.send(raw)
        self.assertNotEqual(result["id"], self.record["id"])
        self.assertEqual(result["title"], "示例 · 导入副本")
        saved = await (await self.reader.get("/api/projects/" + result["id"])).json()
        self.assertEqual(saved, result)
        doc = result["document"]
        self.assertEqual(doc["pending"], {})
        self.assertEqual(doc["nodes"][1]["pinned"], "v1")
        version = doc["nodes"][0]["versions"][0]
        self.assertEqual(version["params"]["url"], self.asset["url"])
        self.assertEqual(doc["assetInfo"][version["url"]], {"name": "北极", "favorite": True})
        self.assertEqual(doc["timeline"], doc["exports"][0]["sequence"])
        clip = doc["timeline"]["clips"][0]
        for url, original in ((self.asset["url"], self.png),
                              (version["url"], (self.a / "outputs" / self.still).read_bytes()),
                              (clip["url"], (self.a / "outputs" / self.video).read_bytes())):
            self.assertEqual(url, "/api/assets/" + hashlib.sha256(original).hexdigest())
            self.assertEqual(await (await self.reader.get(url)).read(), original)
        exported = doc["exports"][0]["url"]
        self.assertRegex(exported, r"^/exports/[a-f0-9]{32}\.mp4$")
        self.assertEqual(await (await self.reader.get(exported)).read(),
                         (self.a / "outputs" / "exports" / self.movie).read_bytes())
        duplicate = await self.send(raw)
        self.assertNotEqual(duplicate["id"], result["id"])
        self.assertEqual(len(list((self.b / "library/assets").iterdir())), 3)
        self.assertEqual(len(list((self.b / "outputs/exports").iterdir())), 1)
        response = await self.reader.get("/api/projects/" + result["id"] + "/bundle?version=1")
        self.assertEqual(response.status, 200)
        await response.read()

    async def test_empty_timeline_and_no_exports(self):
        self.doc.update(timeline=None, exports=[])
        self.record.update(document=self.doc)
        r = await self.writer.put("/api/projects/" + self.record["id"], json=self.record)
        self.assertEqual(r.status, 200)
        response = await self.writer.get(self.path + "?version=2")
        restored = await self.send(await response.read())
        self.assertIsNone(restored["document"]["timeline"])

    async def test_camera_in_current_cut_and_archived_export(self):
        frames = [dict(t=i / 7, x=i / 7, y=1 - i / 7, zoom=1 + i / 3) for i in range(8)]
        still = [dict(t=0, x=.75, y=.25, zoom=2.5)]
        clips = self.doc["timeline"]["clips"]
        clips[0].update(fit="cover", camera=frames, speed=.75)
        clips.append(dict(id="still", kind="image", url=self.asset["url"], duration=3, fit="cover",
                          camera=still, transition=dict(type="dissolve", duration=.5)))
        self.doc["exports"][0]["sequence"]["clips"][0].update(fit="cover", camera=still)
        updated = await self.writer.put("/api/projects/" + self.record["id"],
                                        json=dict(self.record, document=self.doc))
        self.assertEqual(updated.status, 200)
        result = await self.writer.get(self.path + "?version=2")
        self.assertEqual(result.status, 200)
        raw = await result.read()
        for track in ("timeline", "sequence"):
            for invalid in (dict(camera=None), dict(fit="contain"), dict(camera=frames[::-1]),
                            dict(camera=frames + still), dict(camera=[dict(still[0], extra=0)]),
                            dict(camera=[dict(still[0], zoom=True)])):
                def corrupt(_, obj):
                    doc = obj["document"]
                    seq = doc["timeline"] if track == "timeline" else doc["exports"][0]["sequence"]
                    seq["clips"][0].update(invalid)
                await self.send(rewrite(raw, corrupt), 400)
        self.assert_untouched()
        imported = await self.send(raw)
        reopened = await (await self.reader.get("/api/projects/" + imported["id"])).json()
        doc = reopened["document"]
        self.assertEqual([c["camera"] for c in doc["timeline"]["clips"]], [frames, still])
        self.assertEqual(doc["exports"][0]["sequence"]["clips"][0]["camera"], still)
        self.assertTrue(doc["timeline"]["clips"][0]["url"].startswith("/api/assets/"))
        self.assertEqual(doc["timeline"]["clips"][1], clips[1])

    async def test_transition_round_trip_and_reject_malformed_cuts_before_import(self):
        current = self.doc["timeline"]
        archived = self.doc["exports"][0]["sequence"]
        current["clips"][0]["duration"] = 301
        current["clips"].append(dict(id="end", url=self.asset["url"], kind="image", duration=299.5,
                                     transition=dict(type="dissolve", duration=.5)))
        archived["clips"].append(dict(current["clips"][1], duration=1,
                                      transition=dict(type="wipeleft", duration=.25)))
        update = await self.writer.put("/api/projects/" + self.record["id"],
                                       json=dict(self.record, document=self.doc))
        self.assertEqual(update.status, 200)
        result = await self.writer.get(self.path + "?version=2")
        self.assertEqual(result.status, 200)
        raw = await result.read()
        for track in ("timeline", "sequence"):
            for changes in (dict(transition=None), dict(transition=dict(type="other", duration=1)),
                            dict(transition=dict(type="dissolve", duration=.1, extra=1)),
                            dict(transition=dict(type="dissolve", duration=.1234567)),
                            dict(duration=.25)):
                def corrupt(_, obj):
                    doc = obj["document"]
                    seq = doc["timeline"] if track == "timeline" else doc["exports"][0]["sequence"]
                    seq["clips"][1].update(changes)
                await self.send(rewrite(raw, corrupt), 400)
        await self.send(rewrite(raw, lambda _, obj:
                        obj["document"]["timeline"]["clips"][1].update(duration=299.500001)), 400)
        self.assert_untouched()
        restored = await self.send(raw)
        reopened = await (await self.reader.get("/api/projects/" + restored["id"])).json()
        doc = reopened["document"]
        self.assertEqual(doc["timeline"]["clips"][1], current["clips"][1])
        self.assertEqual(doc["exports"][0]["sequence"]["clips"][1], archived["clips"][1])
        self.assertNotIn("transition", doc["timeline"]["clips"][0])

    async def test_editable_captions_in_current_cut_and_old_export(self):
        raw = await self.pack()
        first = dict(id="first", start=0, end=.55, text="窗外下雪了\nFirst light", position="bottom", style="box")
        second = dict(first, id="second", text="山谷", start=.55, end=4.307, position="top", style="gold")

        def edit(_, obj):
            doc = obj["document"]
            doc["timeline"]["captions"] = [first, second]
            doc["exports"][0]["sequence"]["captions"] = [dict(first, style="plain")]

        package = rewrite(raw, edit)
        doc = (await self.send(package))["document"]
        self.assertEqual(doc["timeline"]["captions"], [first, second])
        self.assertEqual(doc["exports"][0]["sequence"]["captions"], [dict(first, style="plain")])
        for field in ("timeline", "sequence"):
            for invalid in [dict(captions=[second, first]), dict(captions=[dict(first, style="unknown")]),
                            dict(captionImages=["data:image/png;base64,broken"])]:
                def corrupt(_, obj):
                    data = obj["document"]
                    (data["timeline"] if field == "timeline" else data["exports"][0]["sequence"]).update(invalid)
                await self.send(rewrite(package, corrupt), 400)

    async def test_tags_and_clip_speed_round_trip(self):
        raw = await self.pack()
        labels = ["夜景", "雨 🌧", "山间<小屋>"]

        def edit(_, obj):
            doc = obj["document"]
            next(iter(doc["assetInfo"].values()))["tags"] = labels
            doc["timeline"]["clips"][0].update(speed=.5)
            doc["exports"][0]["sequence"]["clips"][0].update(speed=2)

        tagged = rewrite(raw, edit)
        doc = (await self.send(tagged))["document"]
        source = doc["nodes"][0]["versions"][0]["url"]
        self.assertEqual(doc["assetInfo"][source]["tags"], labels)
        self.assertEqual(doc["timeline"]["clips"][0]["speed"], .5)
        self.assertEqual(doc["exports"][0]["sequence"]["clips"][0]["speed"], 2)
        for bad in [True, "", [1], [""], [" x "], ["a", "a"], ["🚀"*25], [str(i) for i in range(13)]]:
            await self.send(rewrite(raw, lambda _, obj:
                            next(iter(obj["document"]["assetInfo"].values())).update(tags=bad)), 400)
        for bad in [True, None, 4.01, 0, "2", .249]:
            await self.send(rewrite(raw, lambda _, obj:
                            obj["document"]["timeline"]["clips"][0].update(speed=bad)), 400)
        await self.send(rewrite(raw, lambda _, obj:
                        obj["document"]["exports"][0]["sequence"]["clips"][0].update(speed=-1)), 400)

    async def test_fade_and_original_volume_round_trip(self):
        raw = await self.pack()
        settings = dict(fadeIn=.6, fadeOut=.4, volume=.45)

        def edit(_, obj):
            doc = obj["document"]
            doc["timeline"]["clips"][0].update(settings)
            doc["exports"][0]["sequence"]["clips"][0].update(fadeOut=1.3, volume=0)

        doc = (await self.send(rewrite(raw, edit)))["document"]
        clip = doc["timeline"]["clips"][0]
        self.assertEqual({k: clip[k] for k in settings}, settings)
        old = doc["exports"][0]["sequence"]["clips"][0]
        self.assertEqual((old["fadeOut"], old["volume"]), (1.3, 0))
        for invalid in [dict(volume=1.1), dict(fadeIn=True), dict(fadeOut=-.1), dict(fadeIn=1, fadeOut=1.1)]:
            await self.send(rewrite(raw, lambda _, obj:
                            obj["document"]["timeline"]["clips"][0].update(invalid)), 400)

    async def test_motion_settings_for_each_video_version(self):
        raw = await self.pack()
        def edit(_, obj):
            node = obj["document"]["nodes"][0]
            node.update(video=True, fps=6, motion_bucket_id=80, noise_aug_strength=.25,
                        modelName="Test SVD", image_fit="cover", segments=4)
            version = node["versions"][0]
            version.update(kind="video", url="/outputs/" + self.video)
            version["params"].update(fps=10, motion_bucket_id=220, noise_aug_strength=0,
                                     image_fit="contain", segments=2)
        movie = rewrite(raw, edit)
        restored = (await self.send(movie))["document"]["nodes"][0]
        self.assertEqual(restored["fps"], 6)
        self.assertEqual((restored["modelName"], restored["image_fit"]), ("Test SVD", "cover"))
        params = restored["versions"][0]["params"]
        self.assertEqual(params["image_fit"], "contain")
        self.assertEqual((restored["segments"], params["segments"]), (4, 2))
        self.assertEqual((params["fps"], params["motion_bucket_id"], params["noise_aug_strength"]), (10, 220, 0))
        for bad in [dict(fps=3), dict(fps=True), dict(motion_bucket_id=256), dict(noise_aug_strength=1.01),
                    dict(image_fit="stretch"), dict(image_fit=None), dict(image_fit="blur"), dict(fit="blur"),
                    dict(modelName="model/secret"),
                    *(dict(segments=n) for n in (0, 5, True, None, 2.0, 2.5, "3"))]:
            await self.send(rewrite(movie, lambda _, obj: obj["document"]["nodes"][0].update(bad)), 400)
            await self.send(rewrite(movie, lambda _, obj:
                            obj["document"]["nodes"][0]["versions"][0]["params"].update(bad)), 400)

    async def test_video_frame_and_crop_follow_each_take_across_libraries(self):
        node = self.doc["nodes"][0]
        crop = dict(x=0, y=1, zoom=4)
        old_crop = dict(x=.123456789, y=.5, zoom=1.25)
        node.update(video=True, video_size="576x1024", image_crop=crop, segments=3)
        version = node["versions"][0]
        version.update(kind="video", url="/outputs/" + self.video)
        legacy = copy.deepcopy(version)
        version["params"].update(video_size="768x768", image_fit="cover", image_crop=old_crop, segments=2)
        node["versions"].append(dict(legacy, id="v2", params=dict(legacy["params"],
                                                                  video_size="1024x576", image_fit="contain")))
        node["versions"].append(dict(legacy, id="v3"))
        saved = await self.writer.put("/api/projects/" + self.record["id"],
                                      json=dict(self.record, document=self.doc))
        self.assertEqual(saved.status, 200)
        download = await self.writer.get(self.path + "?version=2")
        self.assertEqual(download.status, 200)
        raw = await download.read()
        invalid = [dict(video_size=x) for x in (None, True, 1, [], {}, "", "512x512", "768X768")]
        invalid.extend(dict(image_crop=x) for x in (None, False, [], {}, dict(x=1, y=0),
                                                    dict(crop, extra=1), dict(crop, x=False),
                                                    dict(crop, y=1.01), dict(crop, zoom=4.1),
                                                    dict(crop, zoom=.9), dict(crop, zoom="2")))
        invalid.append(dict(image_fit="contain", image_crop=dict(x=.5, y=.5, zoom=1)))
        for changes in invalid:
            for target in ("node", "params"):
                def corrupt(_, obj):
                    gen = obj["document"]["nodes"][0]
                    (gen if target == "node" else gen["versions"][0]["params"]).update(changes)
                await self.send(rewrite(raw, corrupt), 400)
        self.assert_untouched()
        imported = await self.send(raw)
        reopened = await (await self.reader.get("/api/projects/" + imported["id"])).json()
        restored = reopened["document"]["nodes"][0]
        self.assertEqual((restored["size"], restored["video_size"], restored["image_crop"]),
                         ("512x512", "576x1024", crop))
        self.assertEqual([take["params"] for take in restored["versions"]],
                         [take["params"] for take in node["versions"]])
        self.assertTrue(all(take["url"].startswith("/api/assets/") for take in restored["versions"]))
        repacked = await self.reader.get("/api/projects/" + imported["id"] + "/bundle?version=1")
        self.assertEqual(repacked.status, 200)
        again = await self.send(await repacked.read())
        self.assertEqual(again["document"]["nodes"][0], restored)

    async def test_video_frame_and_crop_rejected_on_image_nodes_and_versions(self):
        raw = await self.pack()
        for changes in (dict(video_size="1024x576"), dict(image_crop=dict(x=.5, y=.5, zoom=1))):
            for key in ("node", "version", "params", "asset", "result"):
                def corrupt(_, obj):
                    doc = obj["document"]
                    node, result = doc["nodes"]
                    version = node["versions"][0]
                    targets = dict(node=node, version=version, params=version["params"],
                                   asset=doc["assets"][0], result=result)
                    targets[key].update(changes)
                await self.send(rewrite(raw, corrupt), 400)
        self.assert_untouched()

    async def test_segments_rejected_on_image_settings_and_versions(self):
        raw = await self.pack()
        await self.send(rewrite(raw, lambda _, obj: obj["document"]["nodes"][0].update(segments=1)), 400)
        await self.send(rewrite(raw, lambda _, obj:
                        obj["document"]["nodes"][0]["versions"][0]["params"].update(segments=2)), 400)
        await self.send(rewrite(raw, lambda _, obj:
                        obj["document"]["nodes"][0]["versions"][0].update(segments=3)), 400)
        self.assert_untouched()

    async def test_clip_framing_round_trip(self):
        self.doc["timeline"]["clips"][0]["fit"] = "cover"
        self.doc["exports"][0]["sequence"]["clips"][0]["fit"] = "contain"
        response = await self.writer.put("/api/projects/" + self.record["id"],
                                         json=dict(self.record, document=self.doc))
        self.assertEqual(response.status, 200)
        raw = await (await self.writer.get(self.path + "?version=2")).read()
        restored = (await self.send(raw))["document"]
        self.assertEqual(restored["timeline"]["clips"][0]["fit"], "cover")
        self.assertEqual(restored["exports"][0]["sequence"]["clips"][0]["fit"], "contain")
        await self.send(rewrite(raw, lambda _, obj:
                        obj["document"]["timeline"]["clips"][0].update(fit="stretch")), 400)

    async def test_blur_in_current_cut_and_export_survives_reopening(self):
        clips = self.doc["timeline"]["clips"]
        clips[0].update(fit="blur")
        clips.append(dict(id="still", url=self.asset["url"], kind="image", duration=1, fit="blur"))
        self.doc["exports"][0]["sequence"]["clips"][0].update(fit="blur")
        updated = await self.writer.put("/api/projects/" + self.record["id"],
                                        json=dict(self.record, document=self.doc))
        self.assertEqual(updated.status, 200)
        result = await self.writer.get(self.path + "?version=2")
        self.assertEqual(result.status, 200)
        raw = await result.read()
        for track in ("timeline", "sequence"):
            def corrupt(_, obj):
                doc = obj["document"]
                seq = doc["timeline"] if track == "timeline" else doc["exports"][0]["sequence"]
                seq["clips"][0]["camera"] = [dict(t=0, x=.5, y=.5, zoom=1)]
            await self.send(rewrite(raw, corrupt), 400)
        self.assert_untouched()
        restored = await self.send(raw)
        opened = await self.reader.get("/api/projects/" + restored["id"])
        doc = (await opened.json())["document"]
        self.assertEqual([(c["kind"], c["fit"]) for c in doc["timeline"]["clips"]],
                         [("video", "blur"), ("image", "blur")])
        self.assertEqual(doc["exports"][0]["sequence"]["clips"][0]["fit"], "blur")

    async def test_rejects_paths_invalid_nodes_and_external_urls(self):
        raw = await self.pack()
        for mutate in (
            lambda files, obj: files.update({"../escaped": b"no"}),
            lambda files, obj: files.update({"C:/outside": b"no"}),
            lambda files, obj: files.update({"weights/model.safetensors": b"no"}),
            lambda files, obj: obj["document"]["assets"][0].update(url="file:///tmp/test.png"),
            lambda files, obj: obj["document"]["nodes"][0].update(id="canvas"),
            lambda files, obj: obj["document"]["nodes"][0].update(model="E:/weights/test"),
            lambda files, obj: obj["document"]["edges"][0].update(to="missing"),
            lambda files, obj: obj["document"]["timeline"]["clips"][0].update(duration=-3),
            lambda files, obj: obj["document"]["assetInfo"].update({"https://example.org/example": {}}),
            lambda files, obj: obj["document"].update(schema=50),
            lambda files, obj: obj.update(format="other"),
            lambda files, obj: files.popitem(),
            lambda files, obj: files.update({next(reversed(files)): b"corrupt"}),
        ):
            with self.subTest(change=mutate.__code__.co_firstlineno):
                await self.send(rewrite(raw, mutate), 400)
                self.assert_untouched()

    async def test_corrupt_and_oversized_packages(self):
        raw = await self.pack()
        await self.send(b"not a zip", 400)
        await self.send(raw[:-1], 400)
        with patch.object(bundle, "MAX_BYTES", len(raw) - 1):
            await self.send(raw, 413)
        with patch.object(bundle, "MAX_MEDIA", 2):
            await self.send(raw, 413)
        wrong_type = await self.reader.post("/api/bundles", data=raw)
        self.assertEqual(wrong_type.status, 415)
        self.assert_untouched()

    async def test_missing_files_and_stale_or_invalid_version(self):
        self.assertEqual((await self.writer.get(self.path)).status, 400)
        self.assertEqual((await self.writer.get(self.path + "?version=3")).status, 409)
        (self.a / "outputs" / self.still).unlink()
        self.assertEqual((await self.writer.get(self.path + "?version=1")).status, 404)

    async def test_existing_movie_is_never_overwritten(self):
        raw = await self.pack()
        movie = (self.a / "outputs" / "exports" / self.movie).read_bytes()
        path = self.b / "outputs" / "exports" / (hashlib.sha256(movie).hexdigest()[:32] + ".mp4")
        path.write_bytes(b"unrelated")
        await self.send(raw, 400)
        self.assertEqual(path.read_bytes(), b"unrelated")
        self.assertEqual(list((self.b / "library/projects").iterdir()), [])
