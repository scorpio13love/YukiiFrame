"""CPU-only coverage of persisted canvas plans and reference decoding."""
import copy
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from PIL import Image

from run_spec import build_steps, load_image


OUTPUT = "/outputs/" + "a" * 32 + ".png"
ASSET = "/api/assets/" + "b" * 64


class StepsTest(unittest.TestCase):
    def setUp(self):
        self.text = dict(id="p", type="text", prompt="  湖畔 \n")
        self.base = dict(id="a", type="gen", model="lcm", seed=0, steps=5, size="768x512", versions=[])
        self.result = dict(id="r", type="result")
        self.child = dict(self.base, id="b", strength=.6, versions=[])
        self.video = dict(id="v", type="gen", model="svd", video=True, steps=25, seed=42)
        self.doc = dict(nodes=[self.text, self.base, self.result, self.child, self.video],
                        edges=[{"from": a, "to": b, "port": port} for a, b, port in [
                            ("p", "a", "text"), ("a", "r", "result"), ("p", "b", "text"),
                            ("r", "b", "image"), ("r", "v", "image")]])

    def test_shared_dependency_preserves_order_and_sparse_settings(self):
        self.video.update(image_fit="cover", video_size="1024x576", image_crop=dict(x=.5, y=.5, zoom=1),
                          segments=1, fps=7, motion_bucket_id=127, noise_aug_strength=.02)
        original = copy.deepcopy(self.doc)
        rows = build_steps(self.doc, ["a", "v", "b"])
        params = dict(model_id="lcm", prompt="湖畔", seed=0, steps=5, width=768, height=512)
        self.assertEqual(rows, [
            dict(id="a", title="02 · 文生图", video=False, source=None, count=1, params=params),
            dict(id="v", title="05 · 图生视频", video=True, source="a", count=1,
                 params=dict(model_id="svd", steps=25, seed=42, url="")),
            dict(id="b", title="04 · 图生图", video=False, source="a", count=1,
                 params=dict(params, url="", strength=.6))])
        self.assertEqual(self.doc, original)

    def test_supplied_video_options_do_not_alias_saved_document(self):
        opts = dict(image_crop=dict(x=0, y=.125, zoom=4), video_size="576x1024", fps=8,
                    noise_aug_strength=0, motion_bucket_id=220, segments=4)
        self.video.update(opts)
        self.result.update(type="asset", asset=dict(kind="image", url=ASSET))
        self.doc["edges"].pop(1)
        row, = build_steps(self.doc, ["v"])
        self.assertEqual(row["params"], dict(opts, model_id="svd", steps=25, seed=42, url=ASSET))
        self.assertEqual(row["count"], 4)
        self.assertIsNone(row["source"])
        row["params"]["image_crop"]["x"] = 1
        self.assertEqual(self.video["image_crop"]["x"], 0)
        self.video.update(image_fit="contain")
        with self.assertRaises(ValueError):
            build_steps(self.doc, ["v"])

    def test_h3_uses_inline_prompt_and_live_reference_without_svd_defaults(self):
        self.video.update(h3=True, model="h3", fps=24, frames=39, video_size="384x224",
                          turbo=True, steps=8, prompt=" 海风 ")
        _, row = build_steps(self.doc, ["a", "v"])
        self.assertEqual(row["source"], "a")
        self.assertEqual(row["count"], 1)
        self.assertEqual(row["params"], dict(model_id="h3", url="", seed=42, h3=True,
                                              fps=24, frames=39, video_size="384x224",
                                              turbo=True, steps=8, prompt="海风"))
        self.video.update(segments=2, video_size="640x384", end_image=ASSET,
                          end_image_crop=dict(x=.25, y=1, zoom=1.5),
                          image_crop=dict(x=0, y=.5, zoom=2))
        _, row = build_steps(self.doc, ["a", "v"])
        self.assertEqual(row["count"], 1)
        for key in ("frames", "segments", "video_size", "image_crop", "end_image", "end_image_crop"):
            self.assertEqual(row["params"][key], self.video[key])
        self.video.update(segments=5)
        with self.assertRaises(ValueError):
            build_steps(self.doc, ["a", "v"])

    def test_cached_latest_or_pinned_take(self):
        self.base["versions"] = [dict(id="first", url=OUTPUT), dict(id="last", kind="image", url=ASSET)]
        row, = build_steps(self.doc, ["b"])
        self.assertEqual(row["params"]["url"], ASSET)
        self.assertIsNone(row["source"])
        self.doc["pending"] = {"a": {}}
        with self.assertRaises(ValueError):
            build_steps(self.doc, ["b"])
        self.result["pinned"] = "first"
        self.assertEqual(build_steps(self.doc, ["b"])[0]["params"]["url"], OUTPUT)
        self.doc["pending"].clear()
        row, _ = build_steps(self.doc, ["v", "a"])
        self.assertIsNone(row["source"])
        self.assertEqual(row["params"]["url"], OUTPUT)
        self.result["pinned"] = "gone"
        with self.assertRaisesRegex(ValueError, "锁定"):
            build_steps(self.doc, ["a", "b"])

    def test_invalid_schedule(self):
        for ids in ([], None, "a", [1], [[]], ["a", "a"], ["missing"], ["p"], ["r"], ["b"],
                    ["b", "a"], [str(i) for i in range(65)]):
            with self.subTest(ids=ids), self.assertRaises(ValueError):
                build_steps(self.doc, ids)
        with self.assertRaises(ValueError):
            build_steps(dict(self.doc, pending={"v": {"id": "job"}}), ["a", "v"])
        self.base["versions"] = [dict(id="first", url=OUTPUT)]
        with self.assertRaisesRegex(ValueError, "顺序"):
            build_steps(self.doc, ["v", "a"])
        self.base["versions"][-1]["url"] = "https://example.org/remote.png"
        with self.assertRaises(ValueError):
            build_steps(self.doc, ["b"])

    def test_invalid_params_and_edges(self):
        for index, changes in [(0, dict(prompt=" ")), (0, dict(prompt="a"*2001)), (1, dict(model="")),
                               (1, dict(seed=True)), (1, dict(seed=2**31)), (1, dict(steps=0)),
                               (1, dict(size="512x257")), (1, dict(size="1024x2048")),
                               (3, dict(strength=float("nan"))), (3, dict(strength=True)),
                               (4, dict(segments=5)), (4, dict(video_size=[])), (4, dict(fps=False))]:
            doc = copy.deepcopy(self.doc)
            doc["nodes"][index].update(changes)
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                build_steps(doc, ["a", "b", "v"])
        edges = self.doc["edges"]
        for extra in [edges[0], {"from": "absent", "to": "a", "port": "image"},
                      {"from": "r", "to": "a", "port": "image"}, {"from": "p", "to": "v", "port": "text"}]:
            with self.subTest(edge=extra), self.assertRaises(ValueError):
                build_steps(dict(self.doc, edges=edges+[extra]), ["a", "v"])
        for i in range(len(edges)):
            if i == 3:  # Removing an optional image changes the mode to text-to-image.
                continue
            with self.subTest(removed=i), self.assertRaises(ValueError):
                build_steps(dict(self.doc, edges=edges[:i]+edges[i+1:]), ["a", "b", "v"])


class ImageTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.output = self.root / "outputs"
        self.output.mkdir()
        self.assets = self.root / "assets"
        self.assets.mkdir()

    def test_asset_exif_and_alpha_with_long_edge_limit(self):
        im = Image.new("RGBA", (2048, 400), (255, 0, 0, 0))
        im.paste("blue", (0, 0, 1024, 400))
        exif = im.getexif()
        exif[274] = 6
        im.save(self.assets / ("b"*64+".png"), exif=exif)
        rgb = load_image(self.root, self.output, ASSET)
        self.assertEqual((rgb.mode, rgb.size), ("RGB", (300, 1536)))
        self.assertEqual(rgb.getpixel((30, 100)), (0, 0, 255))
        self.assertEqual(rgb.getpixel((30, 1500)), (255, 255, 255))

    def test_outputs_and_references_do_not_upscale(self):
        for url in [OUTPUT, OUTPUT.replace(".png", ".input.png")]:
            path = self.root / url[1:]
            Image.new("RGBA", (30, 20), (0, 0, 0, 128)).save(path)
            rgb = load_image(self.root, self.output, url)
            self.assertEqual(rgb.size, (30, 20))
            self.assertEqual(rgb.getpixel((0, 0)), (127, 127, 127))

    def test_no_paths_network_or_untrusted_media(self):
        path = self.root / OUTPUT[1:]
        path.write_bytes(b"broken")
        for url in (None, OUTPUT, ASSET, str(path), "file://"+str(path), "https://example.com"+OUTPUT,
                    OUTPUT+"?x", OUTPUT+"/../a.png", OUTPUT.replace(".png", ".mp4"), ASSET+"%2f.."):
            with self.subTest(url=url), self.assertRaises(ValueError):
                load_image(self.root, self.output, url)

    def test_symlink_does_not_follow_a_valid_filename(self):
        path = self.root / "outside.png"
        Image.new("RGB", (20, 20)).save(path)
        link = self.root / OUTPUT[1:]
        try:
            link.symlink_to(path)
        except OSError as exc:
            # Windows accounts without Create symbolic links privilege.
            if getattr(exc, "winerror", None) != 1314:
                raise
            link.write_bytes(path.read_bytes())
            self.enterContext(patch.object(Path, "is_symlink", lambda p: p == link))
        with self.assertRaises(ValueError):
            load_image(self.root, self.output, OUTPUT)
