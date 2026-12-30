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

from projects import asset_path, captions, check_sequence, clip_camera, clip_fit, install, transition_offsets


class CameraTests(unittest.TestCase):
    def setUp(self):
        self.first = dict(t=0, x=0, y=1, zoom=1)
        self.last = dict(t=1, x=1, y=0, zoom=4)
        self.clip = dict(kind="image", fit="cover", camera=[self.first, self.last])

    def test_static_and_animated_camera_preserve_precision(self):
        self.assertIsNone(clip_camera({"kind": "audio"}))
        self.assertIsNone(clip_camera({"kind": "image", "fit": "cover"}))
        self.assertEqual(clip_camera(dict(self.clip, camera=[self.first])), [self.first])
        points = [dict(t=i / 7, x=1 - i / 7, y=i / 7, zoom=1 + i / 3) for i in range(8)]
        self.assertEqual(clip_camera(dict(self.clip, kind="video", camera=points)), points)
        close = [self.first, dict(self.last, t=.5), dict(self.first, t=.5000000001), self.last]
        self.assertEqual(clip_camera(dict(self.clip, camera=close)), close)

    def test_camera_only_on_covered_visuals(self):
        for clip in (dict(self.clip, fit=None), dict(self.clip, fit="contain"), dict(self.clip, fit="blur"),
                     dict(kind="image", camera=[self.first]), dict(fit="cover", camera=[self.first]),
                     dict(self.clip, kind="audio"), dict(self.clip, kind="unknown")):
            with self.subTest(clip=clip), self.assertRaises(ValueError):
                clip_camera(clip)

    def test_camera_shape_order_and_numeric_ranges(self):
        for bad in ([1, 0], [], [0], [0, True], [0, 1.01], [-1, 0], [0, float("nan")], "in", None):
            with self.assertRaises(ValueError):
                clip_camera(dict(self.clip, camera=[dict(self.first, ease=bad), self.last]))
        with self.assertRaises(ValueError):
            clip_camera(dict(self.clip, camera=[self.first, dict(self.last, ease=[0, 1])]))
        mid = dict(t=.5, x=.5, y=.5, zoom=2)
        invalid = [None, 0, False, {}, "pan", [], [None], [self.last], [self.first, mid], [mid, self.last],
                   [self.first, mid, mid, self.last], [self.first, mid, dict(mid, t=.4), self.last],
                   [dict(self.first, unknown=True)], [dict(self.first, t=i / 8) for i in range(9)]]
        for key in mid:
            invalid.append([{k: v for k, v in self.first.items() if k != key}])
            low, high = (1, 4) if key == "zoom" else (0, 1)
            for v in (True, False, "1", None, [], {}, float("nan"), float("inf"), -float("inf"),
                      low - 1e-10, high + 1e-10):
                invalid.append([self.first, {**mid, key: v}, self.last])
        for frames in invalid:
            with self.subTest(frames=frames), self.assertRaises(ValueError):
                clip_camera(dict(self.clip, camera=frames))


class TransitionTests(unittest.TestCase):
    def test_hard_cuts_do_not_revalidate_legacy_drafts(self):
        self.assertEqual(transition_offsets([], [], None), [])
        self.assertEqual(transition_offsets(["scene", None], [], None), [0.0, 0.0])
        self.assertEqual(transition_offsets([{"duration": 1}], [], 24), [0.0])

    def test_transition_schema_and_seconds(self):
        first = dict(kind="image", duration=6)
        incoming = dict(type="dissolve", duration=.5)
        last = dict(kind="video", duration=6, transition=incoming)
        for kind, duration in (("dissolve", .1), ("wipeleft", .123456), ("wiperight", 5)):
            clip = dict(last, transition=dict(type=kind, duration=duration))
            self.assertEqual(transition_offsets([first, clip], [], 24), [0., duration])
        for invalid in (None, False, [], {}, "wipe", dict(type="dissolve"), dict(duration=.2),
                        dict(incoming, type="fade"), dict(incoming, type=[]), dict(incoming, extra=0),
                        *(dict(incoming, duration=x) for x in (True, None, "1", .099999, 5.000001, .1234561,
                                                               float("nan"), float("inf")))):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                transition_offsets([first, dict(last, transition=invalid)], [], 24)
        for clips, audio in (([last, first], []), ([first], [dict(kind="audio", transition=None)]),
                             ([first, dict(last, kind="audio")], []), ([None, last], [])):
            with self.assertRaises(ValueError):
                transition_offsets(clips, audio, 24)
        for fps in (None, False, "24", 0, 61, 24.0):
            with self.assertRaises(ValueError):
                transition_offsets([first, last], [], fps)

    def test_incoming_and_outgoing_share_a_clip_budget(self):
        first = dict(duration=1)
        middle = dict(duration=.6, transition=dict(type="wipeleft", duration=.4))
        last = dict(duration=1, transition=dict(type="dissolve", duration=.15))
        self.assertEqual(transition_offsets([first, middle, last], [], 20), [0., .4, .15])
        for clips in ([first, dict(middle, duration=.599999), last],
                      [dict(first, duration=.44), middle], [first, dict(last, duration=.19)]):
            with self.assertRaisesRegex(ValueError, "0.05"):
                transition_offsets(clips, [], 20)

    def test_quantized_boundaries_and_at_least_one_independent_frame(self):
        # At 8 fps this overlap spans 1.5 nominal frames. The two actual
        # boundaries produce either 4-2 or 3-2 frames, depending on the cut.
        last = dict(duration=1, transition=dict(type="wiperight", duration=.1875))
        self.assertEqual(transition_offsets([dict(duration=.5), last], [], 8), [0., .1875])
        with self.assertRaisesRegex(ValueError, "两帧"):
            transition_offsets([dict(duration=.375), last], [], 8)
        first = dict(duration=1)
        cut = dict(duration=1, transition=dict(type="dissolve", duration=.25))
        for clips in ([dict(duration=.3), cut], [first, dict(cut, duration=.3)],
                      [first, dict(cut, duration=.55), cut]):
            with self.assertRaisesRegex(ValueError, "一帧独立"):
                transition_offsets(clips, [], 8)
        self.assertEqual(transition_offsets([first, dict(cut, duration=.625), cut], [], 8), [0., .25, .25])

    def test_duration_limit_applies_after_subtracting_overlaps(self):
        first = dict(duration=301)
        cut = dict(duration=299.5, transition=dict(type="dissolve", duration=.5))
        self.assertEqual(transition_offsets([first, cut], [], 24), [0., .5])
        with self.assertRaisesRegex(ValueError, "10 分钟"):
            transition_offsets([first, dict(cut, duration=299.500001)], [], 24)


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

    async def test_video_framing_in_draft_versions_pending_and_snapshot_copy(self):
        framing = dict(video_size="576x1024", image_crop=dict(x=1, y=.2, zoom=3))
        node = dict(id="g", type="gen", video=True)
        gen = dict(node, **framing, versions=[dict(kind="video", params=framing)])
        document = dict(nodes=[gen], pending={"g": dict(params=framing)})
        projects = "/api/projects"
        created = await self.client.post(projects, json=dict(title="竖屏", document=document))
        self.assertEqual(created.status, 201)
        record = await created.json()
        route = projects + "/" + record["id"]
        for params, video in [(dict(video_size=None), True), (dict(video_size="1024x1024"), True),
                              (dict(image_crop=dict(x=True, y=0, zoom=1)), True),
                              (dict(framing, image_fit="contain"), True), (framing, False)]:
            base = dict(node, video=video)
            for bad in (dict(nodes=[dict(base, **params)]),
                        dict(nodes=[dict(base, versions=[dict(params=params)])]),
                        dict(nodes=[base], pending={"g": dict(params=params)})):
                with self.subTest(bad=bad):
                    result = await self.client.put(route, json=dict(record, document=bad))
                    self.assertEqual(result.status, 400)
        self.assertEqual(await (await self.client.get(route)).json(), record)
        snap = await self.client.post(route + "/snapshots", json=dict(title="取景", version=1))
        self.assertEqual(snap.status, 201)
        sid = (await snap.json())["id"]
        snapshot = await (await self.client.get(route + "/snapshots/" + sid)).json()
        self.assertEqual(snapshot["document"], dict(nodes=[gen]))
        copy = await self.client.post(projects, json=snapshot)
        self.assertEqual(copy.status, 201)
        self.assertEqual((await copy.json())["document"], snapshot["document"])
        gen["image_crop"]["zoom"] = 0
        invalid = await self.client.post(projects, json=dict(title="副本", document=document))
        self.assertEqual(invalid.status, 400)

    async def test_removed_video_generator_preserves_pending_crop_receipt(self):
        params = dict(video_size="576x1024", image_crop=dict(x=.25, y=.5, zoom=2))
        doc = dict(nodes=[], pending={"removed": dict(id="job", params=params)})
        route = "/api/projects"
        result = await self.client.post(route, json=dict(title="继续跟踪", document=doc))
        self.assertEqual(result.status, 201)
        record = await result.json()
        self.assertEqual(record["document"], doc)
        params["image_crop"]["zoom"] = 6
        invalid = await self.client.put(route + "/" + record["id"], json=dict(record, document=doc))
        self.assertEqual(invalid.status, 400)

    async def test_unframed_legacy_drafts_stay_permissive(self):
        doc = dict(nodes=[None, dict(type="gen", video=True, fps=0, versions=[None, dict(params=None)])],
                   pending={"missing": dict(params=dict(image_fit="unknown"))})
        result = await self.client.post("/api/projects", json=dict(title="旧草稿", document=doc))
        self.assertEqual(result.status, 201)
        self.assertEqual((await result.json())["document"], doc)

    async def test_blur_is_a_timeline_only_visual_fit(self):
        still = dict(id="a", kind="image", url="/api/assets/" + "a" * 64, duration=1, fit="blur")
        video = dict(id="b", kind="video", url="/api/assets/" + "b" * 64, duration=2, fit="blur",
                     speed=.5, transition=dict(type="wipeleft", duration=.5))
        seq = dict(width=720, height=1280, fps=24, clips=[still, video], audio=[])
        check_sequence(seq)
        self.assertEqual([clip_fit(c) for c in seq["clips"]], ["blur", "blur"])
        self.assertEqual(clip_fit(dict(kind="image")), "contain")
        self.assertIsNone(clip_fit(dict(kind="audio")))
        gen = dict(id="gen", type="gen", video=True, image_fit="contain")
        document = dict(nodes=[gen], timeline=seq)
        response = await self.client.post("/api/projects", json=dict(title="补边", document=document))
        self.assertEqual(response.status, 201)
        record = await response.json()
        route = "/api/projects/" + record["id"]
        snap = await self.client.post(route + "/snapshots", json=dict(title="竖屏", version=1))
        self.assertEqual(snap.status, 201)
        sid = (await snap.json())["id"]
        camera = [dict(t=0, x=.5, y=.5, zoom=1)]
        for invalid in (dict(still, camera=camera), dict(video, camera=None), dict(still, kind="audio"),
                        dict(still, kind="other")):
            with self.assertRaises(ValueError):
                clip_fit(invalid)
            bad = (dict(seq, audio=[invalid]) if invalid["kind"] == "audio"
                   else dict(seq, clips=[still, invalid]))
            with self.assertRaises(ValueError):
                check_sequence(bad)
            for doc in (dict(timeline=bad), dict(timeline=seq, exports=[dict(sequence=bad)])):
                r = await self.client.put(route, json=dict(record, document=doc))
                self.assertEqual(r.status, 400)
        for bad in (dict(image_fit="blur"), dict(fit="blur")):
            for doc in (dict(nodes=[{**gen, **bad}]), dict(nodes=[dict(gen, versions=[dict(params=bad)])]),
                        dict(nodes=[gen], pending={"gen": dict(params=bad)})):
                r = await self.client.put(route, json=dict(record, document=doc))
                self.assertEqual(r.status, 400)
        await self.client.close()
        client = await self.start()
        project = await (await client.get(route)).json()
        snapshot = await (await client.get(f"{route}/snapshots/{sid}")).json()
        self.assertEqual(project, record)
        self.assertEqual(snapshot["document"], document)

    async def test_project_and_snapshot_retain_camera_and_reject_invalid_updates(self):
        static = dict(t=0, x=.5, y=1, zoom=1.125)
        camera = [static, dict(t=1 / 3, x=1 / 7, y=0, zoom=2), dict(t=1, x=1, y=1, zoom=4)]
        clip = dict(id="a", kind="video", url="/api/assets/" + "a" * 64, duration=1,
                    fit="cover", camera=camera, speed=.5, fadeIn=.2)
        seq = dict(width=1280, height=720, fps=24, clips=[clip])
        check_sequence(seq)
        r = await self.client.post("/api/projects", json=dict(title="镜头", document=dict(timeline=seq)))
        self.assertEqual(r.status, 201)
        record = await r.json()
        route = "/api/projects/" + record["id"]
        snap = await self.client.post(route + "/snapshots", json=dict(title="推近", version=1))
        self.assertEqual(snap.status, 201)
        sid = (await snap.json())["id"]
        for bad in (dict(seq, clips=[dict(clip, camera=None)]), dict(seq, clips=[dict(clip, fit="contain")]),
                    dict(seq, clips=[dict(clip, editGroup="-" * 36)]),
                    dict(seq, audio=[dict(kind="audio", url=clip["url"], duration=1,
                                          editGroup="00000000-0000-0000-0000-000000000000")]),
                    dict(seq, clips=[dict(clip, camera=[dict(static, x=True)])]),
                    dict(seq, audio=[dict(clip, kind="audio")]), dict(seq, audio=[clip])):
            with self.assertRaises(ValueError):
                check_sequence(bad)
            for doc in (dict(timeline=bad), dict(timeline=seq, exports=[dict(sequence=bad)])):
                result = await self.client.put(route, json=dict(record, document=doc))
                self.assertEqual(result.status, 400)
        self.assertEqual(await (await self.client.get(route)).json(), record)
        edit = dict(seq, clips=[dict(clip, camera=[static])])
        saved = await self.client.put(route, json=dict(record, document=dict(timeline=edit)))
        self.assertEqual(saved.status, 200)
        await self.client.close()
        client = await self.start()
        project = await (await client.get(route)).json()
        snapshot = await (await client.get(f"{route}/snapshots/{sid}")).json()
        self.assertEqual(project["document"]["timeline"], edit)
        self.assertEqual(snapshot["document"]["timeline"], seq)

    async def test_project_and_named_snapshot_retain_valid_transitions(self):
        first = dict(id="a", kind="image", url="/api/assets/" + "a" * 64, duration=1)
        next_clip = dict(first, id="b", transition=dict(type="wipeleft", duration=.4))
        seq = dict(width=1280, height=720, fps=24, clips=[first, next_clip])
        check_sequence(seq)
        res = await self.client.post("/api/projects", json=dict(title="转场", document=dict(timeline=seq)))
        self.assertEqual(res.status, 201)
        record = await res.json()
        route = "/api/projects/" + record["id"]
        snap = await self.client.post(route + "/snapshots", json=dict(title="初剪", version=1))
        self.assertEqual(snap.status, 201)
        sid = (await snap.json())["id"]
        for bad in (dict(seq, clips=[next_clip]), dict(seq, fps=1),
                    dict(seq, clips=[first, dict(next_clip, transition={})]),
                    dict(seq, audio=[dict(first, kind="audio", transition=None)])):
            with self.assertRaises(ValueError):
                check_sequence(bad)
            for doc in (dict(timeline=bad), dict(timeline=seq, exports=[dict(sequence=bad)])):
                r = await self.client.put(route, json=dict(record, document=doc))
                self.assertEqual(r.status, 400)
        self.assertEqual(await (await self.client.get(route)).json(), record)
        edited = dict(seq, clips=[first, dict(next_clip, transition=dict(type="wiperight", duration=.2))])
        result = await self.client.put(route, json=dict(record, document=dict(timeline=edited)))
        self.assertEqual(result.status, 200)
        await self.client.close()
        reopened = await self.start()
        project = await (await reopened.get(route)).json()
        snapshot = await (await reopened.get(f"{route}/snapshots/{sid}")).json()
        self.assertEqual(project["document"]["timeline"], edited)
        self.assertEqual(snapshot["document"]["timeline"], seq)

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
