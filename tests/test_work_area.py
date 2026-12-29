"""Frame ranges, durable export records and reusing a movie as an input."""
import asyncio
import hashlib
import io
import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
from PIL import Image

import project_bundle
import projects
import render


STILL = "a" * 32 + ".png"
# ISO base media signature for the same MIME checks as a local upload.
MP4 = b"\0\0\0\x14ftypisom\0\0\0\1isom"


def cut(*durations, fps=10):
    clips = [dict(id=f"c{i}", kind="image", url="/outputs/" + STILL, duration=d)
             for i, d in enumerate(durations)]
    return dict(width=128, height=64, fps=fps, clips=clips, audio=[])


def edit():
    seq = cut(1.25, 1, fps=24)
    seq["clips"][1]["transition"] = dict(type="wipeleft", duration=.5)
    seq["workArea"] = dict(first=15, end=30)
    return seq


class FrameRanges(unittest.TestCase):
    def test_cumulative_rounding_and_transition_overlap(self):
        for seq, frames in ((cut(.15, .15), 3), (cut(.2500004), 2), (cut(.2500006), 3),
                            (edit(), 42), (cut(600, fps=60), 36000)):
            with self.subTest(frames=frames, seq=seq):
                area = dict(first=frames - 1, end=frames)
                seq["workArea"] = area
                self.assertIs(projects.work_area(seq), area)
                projects.check_sequence(seq)
                area["first"] = 0
                projects.check_sequence(seq)
                area["end"] += 1
                with self.assertRaises(ValueError):
                    projects.work_area(seq)

    def test_strict_shape_frame_types_and_visual_bounds(self):
        legacy = dict(clips=[{}])
        self.assertIsNone(projects.work_area(legacy))
        self.assertNotIn("workArea", legacy)
        for area in (None, [], {}, dict(first=0), dict(end=1), dict(first=0, end=1, fps=10),
                     dict(first=False, end=1), dict(first=0, end=True), dict(first=.0, end=1),
                     dict(first=0, end=1.), dict(first="0", end=1), dict(first=-1, end=1),
                     dict(first=1, end=1), dict(first=2, end=1), dict(first=0, end=43)):
            with self.subTest(area=area), self.assertRaises(ValueError):
                projects.work_area(dict(edit(), workArea=area, audio=[dict(duration=100)]))
        invalid_transition = cut(1, 1, fps=1)
        invalid_transition["clips"][1]["transition"] = dict(type="dissolve", duration=.1)
        for seq in (cut(), cut(.05, 1), cut(300, 301), cut(1, fps=True), cut(1, fps=61),
                    cut(float("nan")), cut(True), invalid_transition, dict(clips=[{}], fps=10)):
            with self.subTest(seq=seq), self.assertRaises(ValueError):
                projects.work_area(dict(seq, workArea=dict(first=0, end=1)))


class WorkAreaProjects(unittest.IsolatedAsyncioTestCase):
    async def start(self, base):
        app = web.Application()
        library, output = base / "library", base / "outputs"
        projects.install(app, library)
        project_bundle.install(app, library, output)
        render.install(app, library, output)
        client = TestClient(TestServer(app))
        await client.start_server()
        self.addAsyncCleanup(client.close)
        return client

    async def asyncSetUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.source = Path(tmp.name) / "source"
        self.library, self.output = self.source / "library", self.source / "outputs"
        self.client = await self.start(self.source)
        Image.new("RGB", (96, 64)).save(self.output / STILL)
        self.doc = dict(schema=2, nodes=[], edges=[], groups=[], assets=[], timeline=edit())
        response = await self.client.post("/api/projects", json=dict(title="区间", document=self.doc))
        self.assertEqual(response.status, 201)
        self.key = (await response.json())["id"]
        self.route = "/api/projects/" + self.key
        self.movie = "e" * 32
        self.file = self.output / "exports" / (self.movie + ".mp4")
        self.asset_route = f"{self.route}/exports/{self.movie}/asset"
        self.sequence = dict(edit(), workArea=dict(first=22, end=42))

    def record_movie(self):
        self.file.write_bytes(MP4)
        projects.record_export(self.library, self.key, self.output, "/exports/" + self.file.name, self.sequence)

    async def test_export_and_snapshot_keep_full_cut_and_separate_ranges(self):
        async def encode(plan, job, dest, binaries):
            dest.write_bytes(MP4)

        with patch.object(render, "tools", return_value=("ffmpeg", "ffprobe")), \
                patch.object(render, "_render", side_effect=encode):
            response = await self.client.post("/api/exports", json=self.sequence,
                                              headers={"X-Yukii-Project": self.key})
            self.assertEqual(response.status, 202, await response.text())
            job = await response.json()
            async with asyncio.timeout(5):
                while job["status"] in ("queued", "running"):
                    await asyncio.sleep(.01)
                    job = await (await self.client.get("/api/exports/" + job["id"])).json()
            self.assertEqual(job["status"], "done", job)
        reopened = await (await self.client.get(self.route)).json()
        doc = reopened["document"]
        self.assertEqual(doc["timeline"], self.doc["timeline"])
        self.assertEqual(doc["exports"][0]["sequence"], self.sequence)
        path = self.route + "/snapshots"
        snap = await self.client.post(path, json=dict(title="工作区间", version=1))
        sid = (await snap.json())["id"]
        saved = await (await self.client.get(path + "/" + sid)).json()
        self.assertEqual(saved["document"], doc)
        file = self.library / "snapshots" / self.key / (sid + ".json")
        corrupt = json.loads(file.read_bytes())
        corrupt["document"]["exports"][0]["sequence"]["workArea"]["end"] = 45
        file.write_text(json.dumps(corrupt), encoding="utf-8")
        self.assertEqual((await self.client.get(path + "/" + sid)).status, 400)
        self.assertEqual((await (await self.client.get(path)).json())["snapshots"], [])

    async def test_invalid_update_or_export_does_not_replace_old_draft(self):
        invalid = dict(edit(), workArea=dict(first=10, end=43))
        for doc in (dict(timeline=invalid), dict(exports=[dict(sequence=invalid)])):
            body = dict(title="无效", version=1, document=doc)
            self.assertEqual((await self.client.put(self.route, json=body)).status, 400)
        result = await self.client.post("/api/exports", json=invalid, headers={"X-Yukii-Project": self.key})
        self.assertEqual(result.status, 400)
        record = await (await self.client.get(self.route)).json()
        self.assertEqual(record["document"], self.doc)
        legacy = dict(timeline=dict(clips=[dict(id="partial")]))
        body = dict(title="旧草稿", version=1, document=legacy)
        self.assertEqual((await self.client.put(self.route, json=body)).status, 200)
        self.assertEqual((await (await self.client.get(self.route)).json())["document"], legacy)

    async def test_bundle_validates_before_publishing_and_preserves_both_ranges(self):
        self.record_movie()
        target = self.source.parent / "destination"
        reader = await self.start(target)
        response = await self.client.get(self.route + "/bundle?version=1")
        self.assertEqual(response.status, 200)
        raw = await response.read()
        headers = {"Content-Type": "application/zip"}
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            files = {name: archive.read(name) for name in archive.namelist()}
        manifest = files.pop("project.json")
        for field in ("timeline", "exports"):
            obj = json.loads(manifest)
            doc = obj["document"]
            seq = doc["timeline"] if field == "timeline" else doc["exports"][0]["sequence"]
            seq["workArea"]["end"] = 43
            stream = io.BytesIO()
            with zipfile.ZipFile(stream, "w") as archive:
                archive.writestr("project.json", json.dumps(obj))
                for name, data in files.items():
                    archive.writestr(name, data)
            bad = await reader.post("/api/bundles", data=stream.getvalue(), headers=headers)
            self.assertEqual(bad.status, 400)
            self.assertFalse(any(path.is_file() for path in target.rglob("*")))
        response = await reader.post("/api/bundles", data=raw, headers=headers)
        self.assertEqual(response.status, 201)
        record = await response.json()
        doc = record["document"]
        self.assertEqual(doc["timeline"]["workArea"], self.doc["timeline"]["workArea"])
        row, = doc["exports"]
        self.assertEqual(row["sequence"]["workArea"], self.sequence["workArea"])
        self.assertEqual(len(row["sequence"]["clips"]), 2)
        # The imported history lives in the project itself, without a local sidecar.
        path = f"/api/projects/{record['id']}/exports/{Path(row['url']).stem}/asset"
        self.assertEqual((await reader.post(path, json={})).status, 200)

    async def test_copy_is_independent_deduplicated_and_does_not_edit_project(self):
        self.record_movie()
        before = await (await self.client.get(self.route)).json()
        responses = await asyncio.gather(*(self.client.post(self.asset_route, json={}) for _ in range(2)))
        digest = hashlib.sha256(MP4).hexdigest()
        url = "/api/assets/" + digest
        for response in responses:
            self.assertEqual(response.status, 200, await response.text())
            self.assertEqual(await response.json(), dict(id=digest, name="成片 · eeeeee.mp4", url=url,
                                                         kind="video", size_bytes=len(MP4)))
        self.assertEqual([p.name for p in (self.library / "assets").iterdir()], [digest + ".mp4"])
        self.assertEqual(await (await self.client.get(self.route)).json(), before)
        self.file.write_bytes(b"replaced")
        self.assertEqual(await (await self.client.get(url)).read(), MP4)

    async def test_damaged_existing_asset_is_neither_reused_nor_overwritten(self):
        self.record_movie()
        digest = hashlib.sha256(MP4).hexdigest()
        existing = self.library / "assets" / (digest + ".mp4")
        damaged = MP4[:-1] + b"x"
        existing.write_bytes(damaged)
        self.assertEqual((await self.client.post(self.asset_route, json={})).status, 415)
        self.assertEqual(existing.read_bytes(), damaged)
        self.assertEqual(list(existing.parent.iterdir()), [existing])

    async def test_no_unowned_missing_oversize_or_invalid_movie(self):
        self.record_movie()
        other = await self.client.post("/api/projects", json=dict(title="其他", document=self.doc))
        for path in (self.asset_route.replace(self.key, (await other.json())["id"]),
                     self.asset_route.replace(self.key, "0" * 32),
                     self.asset_route.replace(self.movie, "f" * 32),
                     self.asset_route.replace(self.movie, self.file.name)):
            self.assertEqual((await self.client.post(path, json={})).status, 404)
        self.assertEqual((await self.client.post(self.asset_route, json=dict(url="/other"))).status, 400)
        self.assertEqual((await self.client.post(self.asset_route, data=b"{}")).status, 415)
        with patch.object(projects, "MAX_ASSET", len(MP4) - 1):
            self.assertEqual((await self.client.post(self.asset_route, json={})).status, 413)
        self.file.write_bytes((self.output / STILL).read_bytes())
        self.assertEqual((await self.client.post(self.asset_route, json={})).status, 415)
        self.file.unlink()
        self.assertEqual((await self.client.post(self.asset_route, json={})).status, 404)
        self.assertEqual(list((self.library / "assets").iterdir()), [])
