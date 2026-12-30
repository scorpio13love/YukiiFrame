"""Reference cards outlive projects and remain local to the selected library."""
import io
from pathlib import Path
import tempfile
import unittest

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
from PIL import Image

import cast
import projects


class CastTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.api = await self._client()
        self.png = io.BytesIO()
        Image.new("RGB", (24, 12), "#8cdedc").save(self.png, format="PNG")
        image = await self.api.post("/api/assets", data=self.png.getvalue())
        self.key = (await image.json())["id"]
        self.data = dict(name="日出", category="scene", prompt="山顶的晨光", image=self.key)

    async def _client(self):
        app = web.Application()
        projects.install(app, self.root)
        app.add_routes(cast.routes(self.root))
        client = TestClient(TestServer(app))
        await client.start_server()
        self.addAsyncCleanup(client.close)
        return client

    async def test_persist_version_conflict_and_remove(self):
        r = await self.api.post("/api/cast", json=self.data)
        self.assertEqual(r.status, 201)
        row = await r.json()
        self.assertEqual(row, dict(self.data, id=row["id"], available=True, version=1))
        new = await self._client()
        self.assertEqual((await (await new.get("/api/cast")).json())["items"], [row])
        url = "/api/cast/" + row["id"] + "?version="
        changed = dict(self.data, category="actor", name="演员")
        updated = await self.api.put(url + "1", json=changed)
        self.assertEqual((await updated.json())["version"], 2)
        self.assertEqual((await new.put(url + "1", json=self.data)).status, 409)
        self.assertEqual((await new.delete(url + "1")).status, 409)
        self.assertEqual((await new.delete(url + "2")).status, 200)
        self.assertEqual((await self.api.delete(url + "2")).status, 404)
        asset = await self.api.get("/api/assets/" + self.key)
        self.assertEqual(await asset.read(), self.png.getvalue())

    async def test_invalid_or_unsafe_metadata(self):
        for invalid in [dict(name=" "), dict(name="x"*65), dict(prompt=None), dict(prompt="x"*2001),
                        dict(image="a"*64), dict(image="../file"), dict(image="/outputs/x.png"),
                        dict(category="audio"), dict(local_path="path"), dict(version=2)]:
            response = await self.api.post("/api/cast", json=dict(self.data, **invalid))
            self.assertEqual(response.status, 400)
        self.assertEqual((await self.api.post("/api/cast", data=b"x"*32769)).status, 413)
        self.assertFalse((self.root / "cast.json").exists())

    async def test_missing_media_and_wrong_type(self):
        await self.api.post("/api/cast", json=self.data)
        path = projects.asset_path(self.root, self.key)
        path.rename(path.with_suffix(".wav"))
        row = (await (await self.api.get("/api/cast")).json())["items"][0]
        self.assertFalse(row["available"])
        self.assertEqual((await self.api.post("/api/cast", json=self.data)).status, 400)

    async def test_invalid_catalog_preserved(self):
        path = self.root / "cast.json"
        path.write_bytes(b"{")
        self.assertEqual((await self.api.post("/api/cast", json=self.data)).status, 400)
        self.assertEqual(path.read_bytes(), b"{")

    async def test_views_are_ordered_hashes_and_legacy_edits_cannot_silently_remove_them(self):
        extras = []
        for color, angle in [("red", "side"), ("green", "back"), ("blue", "detail")]:
            encoded = io.BytesIO()
            Image.new("RGB", (16, 24), color).save(encoded, format="PNG")
            reply = await self.api.post("/api/assets", data=encoded.getvalue())
            extras.append(dict(image=(await reply.json())["id"], angle=angle))
        old = await (await self.api.post("/api/cast", json=self.data)).json()
        item = dict(self.data, category="actor", angle="front", views=extras)
        created = await self.api.post("/api/cast", json=item)
        self.assertEqual(created.status, 201)
        row = await created.json()
        api = await self._client()
        self.assertEqual((await (await api.get("/api/cast")).json())["items"], [row, old])
        url = "/api/cast/" + row["id"] + "?version=1"
        self.assertEqual((await api.put(url, json=self.data)).status, 409)
        projects.asset_path(self.root, extras[0]["image"]).unlink()
        missing, other = (await (await api.get("/api/cast")).json())["items"]
        self.assertEqual(missing["missing"], [extras[0]["image"]])
        self.assertFalse(missing["available"])
        self.assertTrue(other["available"])
        self.assertEqual((await api.put(url, json=item)).status, 400)
        self.assertEqual((await api.put(url, json=dict(self.data, views=[]))).status, 200)

    async def test_rejects_untrusted_view_mappings(self):
        view = dict(image=self.key, angle="front")
        for invalid in [dict(angle=[]), dict(angle="wrong"), dict(views=None), dict(views="string"),
                        dict(views=[view]), dict(views=[{}, {}, {}, {}]), dict(views=[1]),
                        dict(views=[dict(view, angle={})]), dict(views=[dict(view, image=None)]),
                        dict(views=[dict(view, image="../asset")]), dict(views=[dict(view, path="file")])]:
            self.assertEqual((await self.api.post("/api/cast", json=dict(self.data, **invalid))).status, 400)
        self.assertFalse((self.root / "cast.json").exists())
