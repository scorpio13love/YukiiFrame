"""Picture-in-picture documents, export history and portable project bundles."""
import hashlib
import io
import json
import tempfile
import unittest
import zipfile
from pathlib import Path

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
from PIL import Image

import project_bundle
import projects


STILL = dict(id="still", kind="image", url="/outputs/" + "a" * 32 + ".png",
             x=0, y=1, scale=.08, opacity=0, at=2.125, duration=3)
VIDEO = dict(id="movie", kind="video", url="/outputs/" + "b" * 32 + ".mp4",
             x=.45, y=.5, scale=1, opacity=1, at=.1, start=.25, duration=1.75,
             sourceDuration=2, fadeIn=1 / 3, fadeOut=1.75 - 1 / 3, assetId="v1",
             originNodeId="imageNode", name="细节")
MAIN = dict(id="main", kind="image", url="/outputs/" + "c" * 32 + ".png", duration=1)
CUT = dict(width=1280, height=720, fps=24, clips=[MAIN], audio=[])


class OverlayValidation(unittest.TestCase):
    def test_paint_order_optional_fields_and_outside_cut(self):
        legacy = dict(CUT)
        self.assertEqual(projects.overlays(legacy), [])
        projects.check_sequence(legacy)
        self.assertNotIn("overlays", legacy)
        # Layer order is independent of start times. Main cut remains one second.
        layers = [STILL, VIDEO, dict(VIDEO, id="last", start=86400, sourceDuration=86400.05,
                                    at=599.9500001, duration=.05, fadeIn=0, fadeOut=0)]
        layers += [dict(STILL, id=str(i), at=0, start=0, duration=600) for i in range(9)]
        seq = dict(CUT, overlays=layers)
        self.assertIs(projects.overlays(seq), layers)
        projects.check_sequence(seq)
        self.assertEqual(layers[:2], [STILL, VIDEO])
        self.assertNotIn("start", STILL)
        self.assertEqual(len(seq["clips"]), 1)
        with self.assertRaises(ValueError):
            projects.overlays(dict(overlays=layers + [dict(STILL, id="13")]))

    def test_invalid_layers(self):
        for track in ("clips", "audio"):
            with self.subTest(track=track), self.assertRaises(ValueError):
                projects.overlays({track: [{"id": STILL["id"]}], "overlays": [STILL]})
        for value in (None, {}, "image", [None], [STILL, STILL]):
            with self.subTest(value=value), self.assertRaises(ValueError):
                projects.overlays(dict(overlays=value))
        for field in STILL:
            partial = STILL.copy()
            del partial[field]
            with self.subTest(missing=field), self.assertRaises(ValueError):
                projects.overlays(dict(overlays=[partial]))
        for invalid in (dict(id=" "), dict(id=[]), dict(name=1), dict(originNodeId={}),
                        dict(assetId=3), dict(kind="audio"), dict(kind="video"),
                        dict(start=.1), dict(sourceDuration=3), dict(time=0), dict(x=True),
                        dict(y=float("nan")), dict(scale=.079), dict(scale=1.01),
                        dict(opacity=float("inf")), dict(opacity=-.01), dict(at=-1),
                        dict(duration=.049), dict(at=597.00001), dict(duration=601),
                        dict(fadeIn=-.1), dict(fadeIn=1.1, fadeOut=2), dict(fadeOut=True),
                        dict(transition={}), dict(speed=1), dict(volume=0), dict(muted=True),
                        dict(url=Path("external.png").resolve().as_uri()), dict(url="https://example.org/i.png"),
                        dict(url="/outputs/../image.png"), dict(url="/api/assets/" + "a" * 63),
                        dict(url=STILL["url"] + "?x"), dict(url=VIDEO["url"])):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                projects.overlays(dict(overlays=[dict(STILL, **invalid)]))
        for invalid in (dict(sourceDuration=1.999), dict(sourceDuration=None),
                        dict(sourceDuration=True), dict(start=-1), dict(start=86401, sourceDuration=86410)):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                projects.overlays(dict(overlays=[dict(VIDEO, **invalid)]))


class TrackValidation(unittest.TestCase):
    def test_track_order_overlap_and_controls(self):
        lower = dict(STILL, track=0, at=0, duration=1)
        second = dict(lower, id="second", at=1)
        upper = dict(lower, id="upper", track=1)
        body = dict(CUT, videoTracks=[{}, {"hidden": True, "name": "title"}], overlays=[lower,second,upper])
        projects.check_sequence(body)
        for changes in [
            dict(mainMuted=1), dict(videoTracks=[{}, {"muted": "yes"}]), dict(videoTracks=[{}, {"locked": 0}]),
            dict(videoTracks=[{}]*13), dict(videoTracks=[{}, {"name": "a"*33}]), dict(videoTracks=[]),
            dict(overlays=[dict(lower, track=False)]), dict(overlays=[lower,dict(second,at=.9)]),
            dict(overlays=[upper,lower]), dict(overlays=[dict(lower,track=2)])
        ]:
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                projects.check_sequence(dict(body, **changes))


class OverlayProjects(unittest.IsolatedAsyncioTestCase):
    async def start(self, base):
        library, output = base / "library", base / "outputs"
        (output / "exports").mkdir(parents=True)
        app = web.Application()
        app[projects.OUTPUT] = output
        projects.install(app, library)
        project_bundle.install(app, library, output)
        client = TestClient(TestServer(app))
        await client.start_server()
        self.addAsyncCleanup(client.close)
        return client

    async def asyncSetUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.source, self.target = Path(tmp.name) / "source", Path(tmp.name) / "target"
        self.writer = await self.start(self.source)
        self.reader = await self.start(self.target)

    async def test_draft_save_reopen_and_rejected_changes(self):
        legacy = dict(timeline=dict(clips=[dict(id="incomplete")]))
        response = await self.writer.post("/api/projects", json=dict(title="旧草稿", document=legacy))
        self.assertEqual(response.status, 201)
        key = (await response.json())["id"]
        path = "/api/projects/" + key
        self.assertEqual((await (await self.writer.get(path)).json())["document"], legacy)
        draft = dict(legacy, timeline=dict(legacy["timeline"], overlays=[STILL, VIDEO]))
        update = dict(title="新草稿", version=1, document=draft)
        self.assertEqual((await self.writer.put(path, json=update)).status, 200)
        invalid = dict(CUT, overlays=[dict(VIDEO, speed=2)])
        for doc in (dict(timeline=invalid), dict(exports=[dict(sequence=invalid)])):
            self.assertEqual((await self.writer.put(path, json=dict(update, version=2, document=doc))).status, 400)
        reopened = await (await self.writer.get(path)).json()
        self.assertEqual(reopened["version"], 2)
        self.assertEqual(reopened["document"], draft)

    async def bundle(self):
        output = self.source / "outputs"
        for item, color in ((STILL, "red"), (MAIN, "blue")):
            Image.new("RGB", (4, 4), color).save(self.source / item["url"][1:])
        # MP4 signature fixtures for MIME detection only. No decoder is involved.
        (self.source / VIDEO["url"][1:]).write_bytes(b"\0\0\0\x14ftypisom\0\0\0\1isom")
        movie = "d" * 32 + ".mp4"
        (output / "exports" / movie).write_bytes(b"\0\0\0\x14ftypmp42\0\0\0\1mp42")
        doc = dict(schema=2, assets=[], groups=[], nodes=[], edges=[], timeline=dict(CUT, overlays=[STILL]))
        saved = await self.writer.post("/api/projects", json=dict(title="画中画", document=doc))
        key = (await saved.json())["id"]
        # The generated video exists only in an independent export history entry.
        history = dict(CUT, overlays=[VIDEO, dict(STILL, opacity=.25)])
        projects.record_export(self.source / "library", key, output, "/exports/" + movie, history)
        path = "/api/projects/" + key
        reopened = await (await self.writer.get(path)).json()
        self.assertEqual(reopened["document"]["exports"][0]["sequence"], history)
        snap = await self.writer.post(path + "/snapshots", json=dict(title="保留", version=1))
        restored = await self.writer.get(path + "/snapshots/" + (await snap.json())["id"])
        self.assertEqual((await restored.json())["document"], reopened["document"])
        response = await self.writer.get(path + "/bundle?version=1")
        self.assertEqual(response.status, 200)
        return await response.read()

    async def test_bundle_rewrites_current_and_history_only_media(self):
        raw = await self.bundle()
        response = await self.reader.post("/api/bundles", data=raw, headers={"Content-Type": "application/zip"})
        self.assertEqual(response.status, 201)
        key = (await response.json())["id"]
        saved = await (await self.reader.get("/api/projects/" + key)).json()
        doc = saved["document"]
        mapped = {}
        for item in (STILL, VIDEO):
            original = (self.source / item["url"][1:]).read_bytes()
            url = "/api/assets/" + hashlib.sha256(original).hexdigest()
            self.assertEqual(await (await self.reader.get(url)).read(), original)
            mapped[item["id"]] = dict(item, url=url)
        self.assertEqual(doc["timeline"]["overlays"], [mapped["still"]])
        self.assertEqual(doc["exports"][0]["sequence"]["overlays"],
                         [mapped["movie"], dict(mapped["still"], opacity=.25)])
        # Content-addressed /api/assets URLs must survive another transfer.
        again = await self.reader.get("/api/projects/" + key + "/bundle?version=1")
        self.assertEqual(again.status, 200)
        with zipfile.ZipFile(io.BytesIO(await again.read())) as archive:
            files = json.loads(archive.read("project.json"))["files"]
        self.assertIn(mapped["still"]["url"], files)
        self.assertIn(mapped["movie"]["url"], files)

    async def test_invalid_bundle_rejected_before_publishing(self):
        raw = await self.bundle()
        with zipfile.ZipFile(io.BytesIO(raw)) as z:
            files = {name: z.read(name) for name in z.namelist()}
        original = files.pop("project.json")
        for track in ("timeline", "history"):
            manifest = json.loads(original)
            doc = manifest["document"]
            seq = doc["timeline"] if track == "timeline" else doc["exports"][0]["sequence"]
            seq["overlays"][0]["transition"] = dict(type="dissolve", duration=.5)
            stream = io.BytesIO()
            with zipfile.ZipFile(stream, "w") as z:
                z.writestr("project.json", json.dumps(manifest))
                for name, data in files.items():
                    z.writestr(name, data)
            response = await self.reader.post("/api/bundles", data=stream.getvalue(),
                                              headers={"Content-Type": "application/zip"})
            self.assertEqual(response.status, 400)
            for directory in ("library/projects", "library/assets", "outputs/exports"):
                self.assertEqual(list((self.target / directory).iterdir()), [])
