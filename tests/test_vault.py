"""Reference protection, non-destructive cleanup and signature matching."""
import io
from pathlib import Path
import tempfile
import unittest

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
from PIL import Image, ImageDraw

import projects
import vault


class VaultTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.output = self.root / "outputs"
        self.output.mkdir()
        self.published = set()
        self.client = await self.new_client()
        self.version = 0

    async def new_client(self):
        app = web.Application()
        projects.install(app, self.root)
        app.add_routes(vault.routes(self.root, self.output, lambda key, ext: (key, ext) in self.published))
        client = TestClient(TestServer(app))
        await client.start_server()
        self.addAsyncCleanup(client.close)
        return client

    async def upload(self, color="red", width=80):
        image = Image.new("RGB", (width, width), color)
        ImageDraw.Draw(image).ellipse((width//2, width//2, width*3//4, width*3//4), "white")
        data = io.BytesIO()
        image.save(data, "PNG")
        result = await self.client.post("/api/assets", data=data.getvalue())
        self.assertEqual(result.status, 200)
        return (await result.json())["url"]

    async def change(self, action, status=200, **data):
        data.setdefault("version", self.version)
        result = await self.client.post("/api/vault", json=dict(data, action=action))
        self.assertEqual(result.status, status, await result.text())
        payload = await result.json()
        self.version = payload.get("version", self.version)
        return payload

    async def rows(self):
        response = await self.client.get("/api/vault")
        self.assertEqual(response.status, 200)
        payload = await response.json()
        return {i["url"]: i for i in payload["items"]}

    async def test_non_destructive_trash_survives_restart_without_moving_files(self):
        url = await self.upload()
        await self.change("mkdir", folder="A/B")
        await self.change("move", urls=[url], folder="A/B")
        await self.change("rename", urls=[url], name="桥")
        await self.change("star", urls=[url])
        original = await (await self.client.get(url)).read()
        await self.change("trash", urls=[url])
        self.client = await self.new_client()
        self.assertTrue((await self.rows())[url]["trash"])
        self.assertEqual(original, await (await self.client.get(url)).read())
        await self.change("rmdir", 409, folder="A/B")
        await self.change("restore", urls=[url])
        row = (await self.rows())[url]
        self.assertNotIn("trash", row)
        self.assertTrue(row["star"])
        self.assertEqual((row["folder"], row["name"]), ("A/B", "桥"))
        await self.change("move", urls=[url], folder="")
        await self.change("rmdir", folder="A/B")

    async def test_project_snapshot_reference_library_and_job_protection(self):
        url, other, spare = await self.upload(), await self.upload("blue"), await self.upload("green")
        doc = dict(nodes=[dict(type="gen", edit_mask=url)], assets=[])
        record = projects._save(self.root, None, dict(title="Studio", document=doc))
        await self.change("trash", 409, urls=[url, spare])
        self.assertNotIn("trash", (await self.rows())[spare])
        projects._create_snapshot(self.root, record["id"], dict(title="Still", version=1))
        projects._save(self.root, record["id"], dict(title="Studio", version=1, document={}))
        projects._write_json(self.root / "cast.json", [{"views": [{"image": other.split("/")[-1]}]}])
        (self.root / "runs").mkdir()
        projects._write_json(self.root / "runs" / "job.json", {"steps": [{"extra_images": [spare]}]})
        rows = await self.rows()
        for key, label in [(url, "存档"), (other, "参考库"), (spare, "后台任务")]:
            self.assertIn(label, rows[key]["uses"])
            await self.change("trash", 409, urls=[key])
        (self.root / "projects" / "corrupt.json").write_text("[", encoding="utf-8")
        await self.change("trash", 409, urls=[await self.upload("grey")])

    async def test_snapshot_race_and_invalid_requests(self):
        url = await self.upload()
        await self.change("star", urls=[url])
        await self.change("trash", 409, version=0, urls=[url])
        for name in ("a/b/c/d/e", "../a", "", 42, "bad\\dir", "x"*41):
            await self.change("mkdir", 400, folder=name)
        for urls in ([], [url, url], ["file:///test.png"], [None], ["https://example.org/photo"]):
            await self.change("trash", 400, urls=urls)
        await self.change("move", 400, urls=[url], folder="??")
        await self.change("trash", urls=[url])
        projects._save(self.root, None, dict(title="Project", document={"assets": [{"url": url}]}))
        self.assertNotIn("trash", (await self.rows())[url])
        await self.change("trash", 409, urls=[url])

    async def test_compare_images_and_only_index_published_outputs(self):
        url, other, different = await self.upload(), await self.upload("#fa0500", 160), await self.upload("blue")
        asset = projects.asset_path(self.root, url.split("/")[-1])
        for key in ("a"*32, "b"*32):
            (self.output / f"{key}.png").write_bytes(asset.read_bytes())
        self.published.add(("a"*32, "png"))
        self.assertEqual(set(await self.rows()), {url, other, different, "/outputs/"+"a"*32+".png"})
        result = await self.change("similar", urls=[url, other, different, "/api/assets/"+"e"*64])
        self.assertEqual(result, dict(scanned=3, skipped=1, groups=[[url, other]]))
        self.assertEqual(self.version, 0)
