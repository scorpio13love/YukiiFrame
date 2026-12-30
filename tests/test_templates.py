"""Local template library API, independent of model weights and GPU runtimes."""
import asyncio
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

import templates


BASE = "/api/templates"


def edge(src, dst, port):
    return {"from": src, "to": dst, "port": port}


def template():
    nodes = [
        dict(type="text", prompt=""),
        dict(type="image"),
        dict(type="gen", video=False, size="768x512", strength=.65, steps=4, seed=0),
        dict(type="result"),
        dict(type="gen", video=True, steps=25, seed=2147483647, video_size="576x1024",
             image_fit="cover", image_crop=dict(x=0, y=.7, zoom=4), segments=3, fps=10,
             motion_bucket_id=111, noise_aug_strength=.07),
        dict(type="result"),
    ]
    return dict(format="yukii.template", version=1, name="晨光",
                nodes=[dict(n, x=i*304.25, y=-32) for i, n in enumerate(nodes)],
                edges=[edge(3, 4, "image"), edge(0, 2, "text"), edge(1, 2, "image"),
                       edge(2, 3, "result"), edge(4, 5, "result")],
                groups=[dict(name="图生图", ids=[0, 1, 2, 3]), dict(name="续拍", ids=[4, 5])])


class ValidationTest(unittest.TestCase):
    def invalid(self, data):
        with self.assertRaises(ValueError):
            templates.validate(data)

    def test_exact_fields_and_limits(self):
        data = template()
        templates.validate(data)
        for changes in [dict(version=True), dict(version=1.), dict(version=2), dict(format="yukii"),
                        dict(id="project"), dict(name=""), dict(name=" leading"), dict(name="结尾 "),
                        dict(name="长"*61), dict(nodes=[]), dict(nodes=data["nodes"]*22),
                        dict(edges=data["edges"]*52), dict(groups=data["groups"]*33)]:
            self.invalid(dict(data, **changes))
        for key in data:
            self.invalid({k: v for k, v in data.items() if k != key})
        for index, n in enumerate(data["nodes"]):
            for field in ("x", "type", "y"):
                bad = template()
                del bad["nodes"][index][field]
                self.invalid(bad)
            for field in ("model", "modelName", "url", "id", "versions", "asset", "pending", "pinned"):
                bad = template()
                bad["nodes"][index][field] = "private"
                self.invalid(bad)
        data["name"] = "灯"*60
        data["nodes"][0].update(prompt="湖"*2000, x=-100000, y=100000)
        data["nodes"][2].update(size="1024x256", strength=.1, steps=50)
        data["nodes"][4] = dict(type="gen", x=0, y=0, video=True, steps=1, seed=0)
        templates.validate(data)

    def test_h3_templates_allow_omitting_private_prompt_but_not_mixing_controls(self):
        data = template()
        video = dict(type="gen", x=0, y=0, video=True, seed=42, h3=True, frames=39,
                     video_size="224x384", fps=24, turbo=True, steps=8, prompt="")
        data["nodes"][4] = video
        templates.validate(data)
        video.update(segments=2, image_crop=dict(x=0, y=1, zoom=2), video_size="384x640")
        video.update(end_image_crop=dict(x=.4, y=.5, zoom=1.5))
        self.invalid(data)
        data["edges"].append({"from": 1, "to": 4, "port": "end_image"})
        templates.validate(data)
        for bad in ({"steps": 25}, {"prompt": "<lora:name>"}, {"segments": 5},
                    {"end_image": "/api/assets/" + "a" * 64},
                    {"end_image_crop": dict(x=0, y=0, zoom=6)},
                    {"model": "private"}, {"turbo": 1}, {"video_size": "576x1024"}):
            data["nodes"][4] = dict(video, **bad)
            self.invalid(data)

    def test_node_schema_and_video_framing(self):
        bad_fields = {
            0: dict(prompt=[None, False, "x"*2001], x=[True, float("nan"), 100001], y=[float("inf")]),
            1: dict(type=["asset", "audio", []]),
            2: dict(video=[1], steps=[True, 0, 51, 2.5], seed=[-1, 2**31, True], fps=[7],
                    size=["512X512", "512x257", "128x512", "512x1088", None], strength=[False, .05, 1.1]),
            4: dict(size=["512x512"], strength=[1], fps=[3, 15], noise_aug_strength=[float("nan"), -1],
                    motion_bucket_id=[256], segments=[0, 5, True], video_size=["512x512"], image_fit=["contain"],
                    image_crop=[dict(x=True, y=1, zoom=2), {}, None]),
        }
        for index, values in bad_fields.items():
            for field, variants in values.items():
                for value in variants:
                    with self.subTest(index=index, field=field, value=value):
                        doc = template()
                        doc["nodes"][index][field] = value
                        self.invalid(doc)

    def test_wiring_is_checked_independently_of_edge_order(self):
        data = template()
        for i in range(len(data["edges"])):
            self.invalid(dict(data, edges=data["edges"][:i] + data["edges"][i+1:]))
        for bad in [edge(True, 4, "image"), edge(-1, 4, "image"), edge(6, 4, "image"),
                    edge(0, 4, "text"), edge(1, 2, "image"), edge(5, 4, "image"),
                    edge(3, 4, []), dict(edge(3, 4, "image"), id="private")]:
            self.invalid(dict(data, edges=[bad] + data["edges"][1:]))
        self.invalid(dict(data, edges=data["edges"]+[edge(0, 2, "text")]))
        self.invalid(dict(data, nodes=data["nodes"]+[dict(type="result", x=0, y=0)]))
        # Both generators have their required text and output, but consume
        # one another's result through otherwise legal image inputs.
        cyclic = dict(data, nodes=[data["nodes"][i] for i in [0, 2, 3, 2, 3]], groups=[],
                      edges=[edge(0, 1, "text"), edge(0, 3, "text"), edge(1, 2, "result"),
                             edge(3, 4, "result"), edge(2, 3, "image"), edge(4, 1, "image")])
        with self.assertRaisesRegex(ValueError, "循环"):
            templates.validate(cyclic)
        data["edges"][0] = edge(1, 4, "image")
        templates.validate(data)  # One unfilled image slot may feed both generators.

    def test_group_membership(self):
        data = template()
        for item in [dict(name=" ", ids=[4, 5]), dict(name="组", ids=[4, 5], id="private"),
                     *(dict(name="组", ids=v) for v in ([0, 5], [4], [4, 4], [4, 6], [4, False], [4, []]))]:
            self.invalid(dict(data, groups=[data["groups"][0], item]))


class LibraryTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.library = Path(temp.name) / "library"
        self.folder = self.library / "templates"
        await self.start()

    async def start(self):
        app = web.Application()
        app.add_routes(templates.routes(self.library))
        self.client = TestClient(TestServer(app))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)

    async def request(self, method, url=BASE, status=200, **kwargs):
        res = await self.client.request(method, url, **kwargs)
        self.assertEqual(res.status, status, await res.text())
        result = await res.json()
        if status >= 400:
            self.assertTrue(result["error"])
        return result

    async def test_validate_never_writes_and_size_limit_includes_chunked_input(self):
        self.assertEqual(await self.request("POST", BASE+"/validate", json=template()), {"ok": True})
        for route in (BASE, BASE+"/validate"):
            await self.request("POST", route, 400, json=dict(template(), model_id="private"))
            await self.request("POST", route, 415, data="{}")
            for raw in (b'{"name":"bad", "name":"other"}', b'\xff', b'{', b'{"foo":NaN}'):
                await self.request("POST", route, 400, data=raw, headers={"Content-Type": "application/json"})
        headers = {"Content-Type": "application/json"}
        exact = json.dumps(template()).encode().ljust(templates.MAX_BYTES)
        await self.request("POST", BASE+"/validate", data=io.BytesIO(exact), headers=headers)
        await self.request("POST", BASE, 413, data=io.BytesIO(exact+b" "), chunked=True, headers=headers)
        self.assertEqual(await self.request("GET"), {"templates": []})
        self.assertFalse(self.folder.exists())

    async def test_duplicate_names_restart_rename_and_explicit_delete(self):
        data = template()
        a, b = await asyncio.gather(*(self.request("POST", status=201, json=data) for _ in range(2)))
        self.assertNotEqual(a, b)
        self.assertRegex(a["id"], "^[0-9a-f]{32}$")
        url = BASE+"/"+a["id"]
        await self.client.close()
        await self.start()
        self.assertEqual(await self.request("GET", url), data)
        for change in [dict(name="无效 "), dict(name="测试", nodes=[]), {}]:
            await self.request("PUT", url, 400, json=change)
        self.assertEqual(await self.request("PUT", url, json=dict(name="晚霞")), {"ok": True})
        self.assertEqual(await self.request("GET", url), dict(data, name="晚霞"))
        rows = (await self.request("GET"))["templates"]
        self.assertEqual(len(rows), 2)
        self.assertGreaterEqual(rows[0]["updated"], rows[1]["updated"])
        for row in rows:
            self.assertGreater(row.pop("updated"), 0)
            self.assertEqual(row, dict(id=row["id"], name="晚霞" if row["id"] == a["id"] else "晨光",
                                       nodes=6, images=1, stills=1, videos=1, texts=1))
        self.assertEqual(await self.request("DELETE", url), {"ok": True})
        await self.request("GET", url, 404)
        await self.request("DELETE", url, 404)
        await self.request("GET", BASE+"/bad-id", 404)
        self.assertEqual(await self.request("GET", BASE+"/"+b["id"]), data)

    async def test_failed_atomic_rename_retains_original_and_bad_file_is_isolated(self):
        created = await self.request("POST", status=201, json=template())
        url = BASE+"/"+created["id"]
        with patch.object(Path, "replace", side_effect=OSError("disk failure")):
            await self.request("PUT", url, 500, json=dict(name="新模板"))
        self.assertEqual(await self.request("GET", url), template())
        self.assertFalse(list(self.folder.glob("*.tmp")))
        (self.folder / ("f"*32 + ".json")).write_bytes(b'{"model":"private"}')
        await self.request("GET", BASE+"/"+"f"*32, 400)
        rows = (await self.request("GET"))["templates"]
        self.assertEqual([r["id"] for r in rows], [created["id"]])
