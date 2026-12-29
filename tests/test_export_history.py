import asyncio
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


class TestExportHistory(unittest.IsolatedAsyncioTestCase):
    async def start(self):
        app = web.Application()
        projects.install(app, self.root)
        project_bundle.install(app, self.root, self.output)
        render.install(app, self.root, self.output)
        client = TestClient(TestServer(app))
        await client.start_server()
        self.addAsyncCleanup(client.close)
        return client

    async def asyncSetUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name) / "library"
        self.output = Path(temp.name) / "outputs"
        self.client = await self.start()
        self.image = "a" * 32 + ".png"
        Image.new("RGB", (96, 64)).save(self.output / self.image)
        self.clip = dict(id="clip", url="/outputs/" + self.image, kind="image",
                         name="画面", duration=.5, start=0)
        self.seq = dict(width=128, height=64, fps=24, clips=[self.clip], audio=[])
        self.doc = dict(schema=2, nodes=[], edges=[], groups=[], assets=[], timeline=self.seq)
        self.project, self.other = [await self.create_project() for _ in range(2)]
        self.key = self.project["id"]
        self.route = "/api/projects/" + self.key
        self.index = self.root / "export_history" / (self.key + ".json")
        self.resume = asyncio.Event()
        self.resume.set()

        async def fake_render(plan, job, dest, binaries):
            await self.resume.wait()
            dest.write_bytes(b"\x00\x00\x00\x14ftypisom\x00\x00\x00\x01isom")

        self.enterContext(patch.object(render, "tools", return_value=("ffmpeg", "ffprobe")))
        self.enterContext(patch.object(render, "_render", side_effect=fake_render))

    async def create_project(self):
        r = await self.client.post("/api/projects", json={"title": "test", "document": self.doc})
        self.assertEqual(r.status, 201)
        return await r.json()

    async def submit(self, project, body=None, status=202):
        headers = {"X-Yukii-Project": project} if project is not None else {}
        r = await self.client.post("/api/exports", json=body or self.seq, headers=headers)
        result = await r.json()
        self.assertEqual(r.status, status, result)
        return result

    async def finish(self, job):
        async with asyncio.timeout(4):
            while job["status"] in ("queued", "running"):
                await asyncio.sleep(.01)
                job = await self.get("/api/exports/" + job["id"])
        self.assertEqual(job["status"], "done", job)
        return job

    async def get(self, path):
        r = await self.client.get(path)
        self.assertEqual(r.status, 200, await r.text())
        return await r.json()

    async def test_maximum_camera_track_preserved_in_export_history(self):
        frames = [dict(t=i / 7, x=.1234567890123456, y=.8765432109876543, zoom=1 + i / 3)
                  for i in range(8)]
        clips = [dict(self.clip, id=f"c{i}", fit="cover", camera=frames, name="景" * 251 + ".png",
                      assetId="a" * 64, originNodeId="b" * 36) for i in range(64)]
        cues = [dict(id=str(i), start=i, end=i + 1, position="middle", style="box", text="镜" * 100)
                for i in range(64)]
        seq = dict(self.seq, clips=clips, captions=cues, captionsHidden=True)
        self.assertGreater(projects._size(seq), 128 * 1024)
        self.assertLess(projects._size(seq), projects.MAX_SEQUENCE)
        job = await self.finish(await self.submit(self.key, seq))
        await self.client.close()
        self.client = await self.start()
        row, = (await self.get(self.route + "/exports"))["exports"]
        self.assertEqual(row["url"], job["url"])
        self.assertEqual(row["sequence"], seq)
        self.assertEqual((await self.get(self.route))["document"]["exports"][0], row)
        for invalid in (dict(camera=None), dict(camera=[dict(frames[0], y=False)]), dict(fit="contain")):
            await self.submit(self.key, dict(self.seq, clips=[dict(clips[0], **invalid)]), 400)
        sidecar = json.loads(self.index.read_bytes())
        sidecar["exports"][0]["sequence"]["clips"][0]["camera"][1]["x"] = 2
        self.index.write_text(json.dumps(sidecar), encoding="utf-8")
        self.assertEqual((await self.get(self.route + "/exports"))["exports"], [])

    async def test_transition_history_restarts_snapshots_and_drops_only_invalid_rows(self):
        clips = [self.clip, dict(self.clip, id="b", transition=dict(type="wipeleft", duration=.125)),
                 dict(self.clip, id="c", transition=dict(type="wiperight", duration=.25))]
        seq = dict(self.seq, clips=clips)
        first = await self.finish(await self.submit(self.key, seq))
        second = await self.finish(await self.submit(self.key))
        for bad in (dict(seq, clips=clips[1:]), dict(seq, fps=4),
                    dict(seq, clips=[self.clip, dict(clips[1], transition=None)])):
            await self.submit(self.key, bad, 400)
        await self.client.close()
        self.client = await self.start()
        rows = (await self.get(self.route + "/exports"))["exports"]
        self.assertEqual([r["url"] for r in rows], [second["url"], first["url"]])
        self.assertEqual(rows[1]["sequence"], seq)
        snapshot = await self.client.post(self.route + "/snapshots", json=dict(title="转场", version=1))
        saved = await self.get(self.route + "/snapshots/" + (await snapshot.json())["id"])
        self.assertEqual(saved["document"]["exports"], rows)
        sidecar = json.loads(self.index.read_bytes())
        sidecar["exports"][1]["sequence"]["clips"][1]["transition"]["type"] = "unknown"
        self.index.write_text(json.dumps(sidecar), encoding="utf-8")
        self.assertEqual((await self.get(self.route + "/exports"))["exports"], rows[:1])
        self.assertEqual((await self.get(self.route))["document"]["exports"], rows[:1])

    async def test_clip_speed_survives_export_history_and_restarts(self):
        await self.submit(self.key, dict(self.seq, clips=[dict(self.clip, speed=1)]), 400)
        video = "a" * 32 + ".mp4"
        (self.output / video).write_bytes(b"fixture")
        clip = dict(self.clip, kind="video", speed=2, url="/outputs/" + video, sourceDuration=1,
                    fadeIn=.2, fadeOut=.3, volume=.65)
        seq = dict(self.seq, clips=[clip])
        job = await self.finish(await self.submit(self.key, seq))
        await self.client.close()
        self.client = await self.start()
        row, = (await self.get(self.route + "/exports"))["exports"]
        self.assertEqual(row["url"], job["url"])
        self.assertEqual(row["sequence"], seq)
        for speed in (False, .249, -1, 4.01, float("nan"), float("inf"), "2"):
            with self.assertRaises(ValueError):
                projects.check_sequence(dict(seq, clips=[dict(clip, speed=speed)]))
        for invalid in (dict(fadeIn=True), dict(fadeIn=.201), dict(fadeOut=-1), dict(fadeOut="0.2"),
                        dict(volume=1.01), dict(volume=False), dict(volume=-.05), dict(volume="1")):
            with self.assertRaises(ValueError):
                projects.check_sequence(dict(seq, clips=[dict(clip, **invalid)]))

    async def test_old_video_gain_does_not_lose_movies_on_next_export(self):
        movie = "b" * 32 + ".mp4"
        (self.output / movie).write_bytes(b"fixture")
        clip = dict(self.clip, kind="video", url="/outputs/" + movie, volume=1.5)
        await self.submit(self.key, dict(self.seq, clips=[clip]), 400)
        first = await self.finish(await self.submit(self.key))
        index = json.loads(self.index.read_text(encoding="utf-8"))
        index["exports"][0]["sequence"]["clips"] = [clip]
        self.index.write_text(json.dumps(index), encoding="utf-8")
        row, = (await self.get(self.route + "/exports"))["exports"]
        self.assertEqual(row["sequence"]["clips"][0]["volume"], 1)
        await self.finish(await self.submit(self.key))
        rows = (await self.get(self.route + "/exports"))["exports"]
        self.assertIn(first["url"], [r["url"] for r in rows])
        self.assertEqual(len(rows), 2)

    async def test_projects_and_queue_are_isolated_across_restart(self):
        self.resume.clear()
        a = await self.submit(self.key)
        b = await self.submit(self.key)
        c = await self.submit(self.other["id"])
        self.assertEqual(await self.get(self.route + "/exports"), {"active": 2, "exports": []})
        other = "/api/projects/" + self.other["id"] + "/exports"
        self.assertEqual(await self.get(other), {"active": 1, "exports": []})
        self.resume.set()
        jobs = [await self.finish(job) for job in (a, b, c)]
        await self.client.close()
        self.client = await self.start()
        history = await self.get(self.route + "/exports")
        self.assertEqual(history["active"], 0)
        self.assertEqual([r["url"] for r in history["exports"]], [jobs[1]["url"], jobs[0]["url"]])
        self.assertEqual((await self.get(other))["exports"][0]["url"], jobs[2]["url"])
        self.assertEqual(history["exports"][0]["sequence"], self.seq)
        self.assertEqual(set(history["exports"][0]), {"url", "sequence", "created"})
        reopened = await self.get(self.route)
        self.assertEqual(reopened["document"], dict(self.doc, exports=history["exports"]))
        self.assertEqual(reopened["version"], 1)
        self.assertEqual(reopened["updated_at"], self.project["updated_at"])
        self.assertEqual(projects._read_raw(self.root, self.key), self.project)
        stale = dict(self.project, title="autosave")
        self.assertEqual((await self.client.put(self.route, json=stale)).status, 200)
        self.assertEqual(await self.get(self.route + "/exports"), history)

    async def test_mixed_legacy_and_sidecar_records_in_snapshots_and_packages(self):
        first = await self.finish(await self.submit(None))
        self.assertEqual((await self.get(self.route + "/exports"))["exports"], [])
        second = await self.finish(await self.submit(self.key))
        legacy = dict(url=first["url"], sequence=self.seq, created=2)
        duplicate = dict(url=second["url"], sequence=self.seq, created=1)
        old_doc = dict(self.doc, exports=[legacy, duplicate, legacy])
        r = await self.client.put(self.route, json=dict(self.project, document=old_doc))
        self.assertEqual(r.status, 200)
        history = (await self.get(self.route + "/exports"))["exports"]
        self.assertEqual([row["url"] for row in history], [second["url"], first["url"]])
        snapshot = await self.client.post(self.route + "/snapshots", json={"version": 2, "title": "saved"})
        archived = await self.get(self.route + "/snapshots/" + (await snapshot.json())["id"])
        self.assertEqual(archived["document"]["exports"], history)
        archive = await self.client.get(self.route + "/bundle?version=2")
        self.assertEqual(archive.status, 200)
        with zipfile.ZipFile(io.BytesIO(await archive.read())) as z:
            self.assertEqual(json.loads(z.read("project.json"))["document"]["exports"], history)
        (self.output / "exports" / (first["id"] + ".mp4")).unlink()
        self.assertEqual((await self.get(self.route + "/exports"))["exports"], [history[0]])

    async def test_header_validation_and_sequence_limits(self):
        await self.submit("bad", status=404)
        await self.submit("f" * 32, status=404)
        await self.submit(self.key, dict(self.seq, project="foreign"), status=400)
        for changes in ({"name": "a" * projects.MAX_SEQUENCE}, {"url": "file:///secret"},
                        {"path": "folder"}, {"name": None}):
            await self.submit(self.key, dict(self.seq, clips=[dict(self.clip, **changes)]), status=400)
        self.assertFalse(self.index.exists())
        self.assertEqual((await self.client.get("/api/projects/bad/exports")).status, 404)
        self.assertEqual(await self.get(self.route + "/exports"), {"active": 0, "exports": []})

    async def test_cover_in_exports_and_snapshot(self):
        seq = dict(self.seq, clips=[dict(self.clip, fit="cover")])
        await self.finish(await self.submit(self.key, seq))
        r = await self.client.post(self.route + "/snapshots", json={"version": 1, "title": "cover"})
        archived = await self.get(self.route + "/snapshots/" + (await r.json())["id"])
        self.assertEqual(archived["document"]["exports"][0]["sequence"], seq)
        await self.submit(self.key, dict(self.seq, clips=[dict(self.clip, fit="stretch")]), 400)
        audio = dict(self.clip, kind="audio", fit="contain")
        with self.assertRaises(ValueError):
            projects.check_sequence(dict(self.seq, audio=[audio]))

    async def test_limit_to_twenty_and_budget_for_next_save(self):
        for i in range(22):
            url = f"/exports/{i:032x}.mp4"
            (self.output / url.lstrip("/")).write_bytes(b"video")
            projects.record_export(self.root, self.key, self.output, url, self.seq)
        exports = (await self.get(self.route + "/exports"))["exports"]
        self.assertEqual(len(exports), 20)
        self.assertEqual(exports[-1]["url"], f"/exports/{2:032x}.mp4")
        self.assertEqual(len(json.loads(self.index.read_text(encoding="utf-8"))["exports"]), 20)
        with patch.object(projects, "MAX_PROJECT", 2048 + projects._size(self.project) + 20):
            self.assertFalse((await self.get(self.route + "/exports"))["exports"])
        self.assertEqual((await self.get(self.route + "/exports"))["exports"], exports)

    async def test_write_error_does_not_lose_media_or_previous_records(self):
        await self.finish(await self.submit(self.key))
        old = self.index.read_bytes()
        with self.assertLogs("yukii.render", level="WARNING"):
            with patch("projects.os.fsync", side_effect=OSError("disk full")):
                job = await self.finish(await self.submit(self.key))
        self.assertIn("warning", job)
        self.assertEqual((await self.client.get(job["url"])).status, 200)
        self.assertEqual(self.index.read_bytes(), old)
        self.assertEqual(list(self.index.parent.iterdir()), [self.index])
        self.assertEqual((await self.get(self.route + "/exports"))["active"], 0)

    async def test_bad_or_foreign_sidecar_is_ignored(self):
        await self.finish(await self.submit(self.key))
        body = json.loads(self.index.read_text(encoding="utf-8"))
        row = body["exports"][0]
        for data in ("broken", json.dumps(dict(body, project_id=self.other["id"])),
                     json.dumps(dict(body, exports=[None, dict(row, url="/exports/../../../bad.mp4"),
                                                    dict(row, sequence={"malformed": 1})]))):
            self.index.write_text(data, encoding="utf-8")
            self.assertEqual((await self.get(self.route + "/exports"))["exports"], [])
            self.assertEqual((await self.get(self.route))["version"], 1)
