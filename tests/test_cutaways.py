"""Replacement shots keep the original edit, including its audio and timing."""
import copy
import hashlib
import io
import json
import tempfile
import unittest
import zipfile
from pathlib import Path

from aiohttp import web
from PIL import Image

import project_bundle
import projects


MAIN = dict(id="main", kind="image", url="/outputs/" + "a" * 32 + ".png", duration=1)
STILL = dict(id="still", kind="image", url="/outputs/" + "b" * 32 + ".png",
             at=1 / 24, duration=1 / 60)
VIDEO = dict(id="video", kind="video", url="/outputs/" + "c" * 32 + ".mp4", at=.25,
             duration=.75, start=.5, sourceDuration=2, speed=2, fit="contain",
             fadeIn=.7, fadeOut=.7, name="近景", originNodeId="imageNode", assetId="take")
CUT = dict(width=128, height=64, fps=24, clips=[MAIN], audio=[], workArea=dict(first=0, end=24))


class CutawayValidation(unittest.TestCase):
    def test_optional_unsorted_single_frames_and_offscreen_tail(self):
        legacy = dict(CUT)
        projects.check_sequence(legacy)
        self.assertEqual(projects.cutaways(legacy), [])
        self.assertNotIn("cutaways", legacy)
        empty = []
        self.assertIs(projects.cutaways(dict(cutaways=empty)), empty)
        tiny = dict(VIDEO, id="tiny", at=0, start=0, duration=1 / 60, speed=.25,
                    sourceDuration=1 / 240, fadeIn=0, fadeOut=1 / 60)
        tail = dict(STILL, id="tail", at=600 - 1 / 60, duration=600 - (600 - 1 / 60),
                    disabled=True, fit="cover")
        shots = [tail, STILL, VIDEO, tiny] + [dict(STILL, id=str(i), at=i + 1) for i in range(12)]
        seq = dict(CUT, cutaways=shots)
        before = copy.deepcopy(seq)
        self.assertIs(projects.cutaways(seq), shots)
        projects.check_sequence(seq)
        self.assertEqual(seq, before)
        self.assertRaises(ValueError, projects.work_area, dict(seq, workArea=dict(first=0, end=25)))
        shots.append(dict(STILL, id="extra", at=40))
        self.assertRaises(ValueError, projects.cutaways, seq)

    def test_tolerance_disabled_shots_and_unique_ids(self):
        a = dict(STILL, at=0, duration=1)
        b = dict(VIDEO, at=1 - .5e-6, disabled=True, sourceDuration=2 - .5e-6)
        projects.cutaways(dict(cutaways=[b, a]))
        for invalid in (dict(b, at=1 - 2e-6), dict(b, at=0), dict(b, id=a["id"]),
                        dict(b, sourceDuration=2 - 2e-6)):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                projects.cutaways(dict(cutaways=[invalid, a]))
        for track in ("clips", "audio", "captions", "overlays"):
            with self.subTest(track=track), self.assertRaises(ValueError):
                projects.cutaways({track: [{"id": STILL["id"]}], "cutaways": [STILL]})

    def test_invalid_media_types_metadata_and_timing(self):
        for shots in (None, {}, True, "array", [None], [[]]):
            with self.subTest(shots=shots), self.assertRaises(ValueError):
                projects.cutaways(dict(cutaways=shots))
        for key in STILL:
            incomplete = STILL.copy()
            del incomplete[key]
            with self.subTest(missing=key), self.assertRaises(ValueError):
                projects.cutaways(dict(cutaways=[incomplete]))
        for change in (dict(id=" "), dict(id=2), dict(name=[]), dict(originNodeId=42),
                       dict(assetId={}), dict(kind="audio"), dict(url=VIDEO["url"]),
                       dict(url="https://example.org/photo.png"), dict(url="/outputs/../photo.png"),
                       dict(url="/api/assets/" + "a" * 63), dict(at=-1), dict(at=600),
                       dict(at=float("nan")), dict(duration=False), dict(duration=.016),
                       dict(duration=601), dict(start=.01), dict(sourceDuration=1), dict(speed=1),
                       dict(fit="blur"), dict(disabled=0), dict(opacity=1), dict(transition={}),
                       dict(fadeIn=-.1), dict(fadeOut=.02), dict(fadeIn=True)):
            with self.subTest(change=change), self.assertRaises(ValueError):
                projects.cutaways(dict(cutaways=[dict(STILL, **change)]))
        no_length = VIDEO.copy()
        del no_length["sourceDuration"]
        self.assertRaises(ValueError, projects.cutaways, dict(cutaways=[no_length]))
        for change in (dict(sourceDuration=None), dict(sourceDuration=float("inf")), dict(start=-1),
                       dict(start=86401, sourceDuration=86410), dict(speed=True), dict(speed=.249),
                       dict(speed=4.1, sourceDuration=10), dict(volume=0), dict(muted=True)):
            with self.subTest(change=change), self.assertRaises(ValueError):
                projects.cutaways(dict(cutaways=[dict(VIDEO, **change)]))
        short = dict(kind="video", id="v", url=VIDEO["url"], at=0, duration=1 / 60, sourceDuration=1 / 60)
        projects.cutaways(dict(cutaways=[short]))
        projects.cutaways(dict(cutaways=[dict(short, speed=4, sourceDuration=4 / 60)]))


class CutawayPersistence(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        base = Path(tmp.name)
        self.library, self.output = base / "library", base / "output"
        self.target, self.movies = base / "target", base / "movies"
        for library, output in ((self.library, self.output), (self.target, self.movies)):
            projects.install(web.Application(), library)
            (output / "exports").mkdir(parents=True)
        for item, color in ((MAIN, "blue"), (STILL, "red")):
            Image.new("RGB", (4, 4), color).save(self.output / Path(item["url"]).name)
        # Signature fixtures for content-type validation, never decoded.
        (self.output / Path(VIDEO["url"]).name).write_bytes(b"\0\0\0\x14ftypisom\0\0\0\1isom")
        self.movie = "d" * 32 + ".mp4"
        (self.output / "exports" / self.movie).write_bytes(b"\0\0\0\x14ftypmp42\0\0\0\1mp42")
        self.current = dict(CUT, cutaways=[dict(STILL, at=2, disabled=True)])
        # The disabled still and the archived video each have a single reference.
        self.history = dict(CUT, cutaways=[VIDEO, dict(STILL, url=MAIN["url"])])
        doc = dict(schema=2, nodes=[], edges=[], groups=[], assets=[], timeline=self.current)
        self.key = projects._save(self.library, None, dict(title="替换镜头", document=doc))["id"]
        projects.record_export(self.library, self.key, self.output, "/exports/" + self.movie, self.history)

    def test_save_reopen_snapshots_and_invalid_writes(self):
        saved = projects._read(self.library, self.key, self.output)
        doc = saved["document"]
        self.assertEqual(doc["timeline"], self.current)
        self.assertEqual(doc["exports"][0]["sequence"], self.history)
        invalid = dict(CUT, cutaways=[dict(VIDEO, sourceDuration=.5)])
        for document in (dict(timeline=invalid), dict(exports=[dict(sequence=invalid)])):
            with self.assertRaises(ValueError):
                projects._save(self.library, self.key, dict(title="失效", version=1, document=document))
        self.assertEqual(projects._read(self.library, self.key, self.output), saved)
        snap = projects._create_snapshot(self.library, self.key, dict(title="保留", version=1), self.output)
        restored = projects._snapshots(self.library, self.key, snap["id"])
        self.assertEqual(restored["document"], doc)
        file = self.library / "snapshots" / self.key / (snap["id"] + ".json")
        damaged = json.loads(file.read_bytes())
        damaged["document"]["exports"][0]["sequence"] = invalid
        file.write_text(json.dumps(damaged), encoding="utf-8")
        self.assertRaises(ValueError, projects._snapshots, self.library, self.key, snap["id"])
        self.assertEqual(projects._snapshots(self.library, self.key, None), {"snapshots": []})

    def test_damaged_history_is_skipped_without_changing_the_current_edit(self):
        path = self.library / "export_history" / (self.key + ".json")
        body = json.loads(path.read_bytes())
        shots = body["exports"][0]["sequence"]["cutaways"]
        shots[0]["sourceDuration"] = .01
        path.write_text(json.dumps(body), encoding="utf-8")
        doc = projects._read(self.library, self.key, self.output)["document"]
        self.assertEqual(doc["timeline"], self.current)
        self.assertEqual(doc["exports"], [])

    def packed(self):
        archive = io.BytesIO()
        project_bundle._pack(archive, self.library, self.output, self.key, 1)
        return archive

    def test_portable_shots_and_history_only_video_are_rewritten(self):
        imported = project_bundle._unpack(self.packed(), self.target, self.movies)
        doc = projects._read(self.target, imported["id"], self.movies)["document"]
        for seq, original in ((doc["timeline"], self.current), (doc["exports"][0]["sequence"], self.history)):
            expected = []
            for shot in original["cutaways"]:
                data = (self.output / Path(shot["url"]).name).read_bytes()
                key = hashlib.sha256(data).hexdigest()
                expected.append(dict(shot, url="/api/assets/" + key))
                self.assertEqual(projects.asset_path(self.target, key).read_bytes(), data)
            self.assertEqual(seq["cutaways"], expected)
            self.assertEqual(seq["workArea"], CUT["workArea"])
            projects.check_sequence(seq)

    def test_malformed_archived_or_active_shots_do_not_publish_files(self):
        with zipfile.ZipFile(self.packed()) as archive:
            files = {name: archive.read(name) for name in archive.namelist()}
        manifest = files.pop("project.json")
        for key in ("timeline", "exports"):
            obj = json.loads(manifest)
            doc = obj["document"]
            seq = doc["timeline"] if key == "timeline" else doc["exports"][0]["sequence"]
            seq["cutaways"].append(dict(seq["cutaways"][0], id="overlap"))
            raw = io.BytesIO()
            with zipfile.ZipFile(raw, "w") as archive:
                archive.writestr("project.json", json.dumps(obj))
                for name, data in files.items():
                    archive.writestr(name, data)
            with self.subTest(key=key), self.assertRaises(ValueError):
                project_bundle._unpack(raw, self.target, self.movies)
            for root in (self.target, self.movies):
                self.assertFalse(any(path.is_file() for path in root.rglob("*")))
