"""Exercise launcher port selection without a desktop, real library or fixed listener."""
import asyncio
from contextlib import redirect_stderr, redirect_stdout
import io
import os
from pathlib import Path
import socket
import tempfile
import unittest
from unittest.mock import patch

import launch


class PortArguments(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ))
        os.environ.pop("YUKII_PORT", None)
        self.enterContext(patch.object(launch, "BASE", Path(self.enterContext(tempfile.TemporaryDirectory()))))
        self.state = self.enterContext(patch("launch.service_state", return_value="ready"))
        self.open = self.enterContext(patch("launch.open_studio"))
        for target in ("launch.http.client.HTTPConnection", "launch.startup_lock", "launch.subprocess.Popen"):
            self.enterContext(patch(target, side_effect=AssertionError(target)))
        self.out = self.enterContext(redirect_stdout(io.StringIO()))
        self.err = self.enterContext(redirect_stderr(io.StringIO()))

    def test_boundaries_and_explicit_default_are_connect_only(self):
        os.environ["YUKII_PORT"] = "private-invalid"
        for value in ("1", "65535"):
            self.assertEqual(launch.main(["--port", value]), 0)
            self.open.assert_called_once_with(False, f"http://127.0.0.1:{value}/")
            self.open.reset_mock()
        self.state.return_value = "free"
        self.assertEqual(launch.main([f"--port={launch.PORT}"]), 1)
        os.environ["YUKII_PORT"] = str(launch.PORT)
        self.assertEqual(launch.main([]), 1)
        self.open.assert_not_called()
        self.assertNotIn("private", self.out.getvalue())

    def test_invalid_ports_are_rejected_before_file_or_network_access(self):
        bad = ("", "0", "01234", "65536", "+23", "-23", "３４", "2٣", "7.5", " 87", "94 ", "86\n",
               "9" * 5000, "https://private.invalid/secret", "127.0.0.1:41235", "private\x1b[31m")
        with patch("launch._local_file", side_effect=AssertionError("opened a file")):
            for value in bad:
                with self.subTest(value=value[:32]):
                    os.environ["YUKII_PORT"] = "41235"
                    self.assertEqual(launch.main(["--port=" + value, "private.png"]), 1)
                    os.environ["YUKII_PORT"] = value
                    self.assertEqual(launch.main(["--list-projects"]), 1)
            os.environ["YUKII_PORT"] = "41235"
            for args in (["--port"], ["--port", ""], ["--por", "41235"], ["--port=41235"] * 2,
                         ["--port", "41235", "--port=54321"], ["--port", "--browser"]):
                with self.subTest(args=args):
                    self.assertEqual(launch.main(args), 1)
        self.state.assert_not_called()
        self.open.assert_not_called()
        self.assertEqual(self.err.getvalue(), "")
        for fragment in ("private", "secret", "41235", "54321", "65536", "01234", "３４", "\x1b", "9" * 30):
            self.assertNotIn(fragment, self.out.getvalue())


class LocalPortTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        from aiohttp.test_utils import TestClient, TestServer
        from server import create_app

        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.dict(os.environ, YUKII_RUNTIME="editor"))
        os.environ.pop("YUKII_PORT", None)

        async def editor(name):
            root = self.root / name
            app = create_app([], root / "outputs", library=root / "library")
            client = await self.enterAsyncContext(TestClient(TestServer(app, host="127.0.0.1")))
            self.assertNotEqual(client.port, launch.PORT)
            return client

        self.left, self.right = await editor("left"), await editor("right")
        self.assertNotEqual(self.left.port, self.right.port)
        # Even a regression that ignores both overrides must target a disposable library.
        self.enterContext(patch.multiple(launch, BASE=self.root, PORT=self.left.port,
                                         URL=str(self.left.make_url("/"))))
        self.open = self.enterContext(patch("launch.open_studio"))
        self.enterContext(patch("launch.subprocess.Popen", side_effect=AssertionError("unexpected startup")))

    async def invoke(self, port, args, *, env=None, status=0):
        connect = socket.create_connection
        self.open.reset_mock()

        def checked(address, *args, **kwargs):
            self.assertEqual(address, ("127.0.0.1", port), "launcher attempted another listener")
            return connect(address, *args, **kwargs)

        with (patch.dict(os.environ), patch("socket.create_connection", side_effect=checked) as calls,
              redirect_stdout(io.StringIO()) as out, redirect_stderr(io.StringIO()) as err):
            if env is not None:
                os.environ["YUKII_PORT"] = str(env)
            self.assertEqual(await asyncio.to_thread(launch.main, args), status, out.getvalue())
        self.assertTrue(calls.called)
        self.assertEqual(err.getvalue(), "")
        self.assertEqual((launch.PORT, launch.URL), (self.left.port, str(self.left.make_url("/"))))
        if status or "--list-projects" in args:
            self.open.assert_not_called()
        return out.getvalue().strip()

    async def projects(self, client):
        response = await client.get("/api/projects")
        self.assertEqual(response.status, 200)
        return (await response.json())["projects"]

    async def test_lists_and_frame_links_use_only_the_chosen_library(self):
        a, b = self.left, self.right
        keys = []
        for client, title in ((a, "晨光"), (b, "海岸")):
            doc = dict(schema=2, nodes=[], edges=[], groups=[], assets=[], timeline=None)
            response = await client.post("/api/projects", json=dict(title=title, document=doc))
            self.assertEqual(response.status, 201)
            keys.append((await response.json())["id"])
        catalogue = ["--list-projects"]
        self.assertEqual(await self.invoke(b.port, catalogue, env=b.port), keys[1] + "  海岸")
        self.assertEqual(await self.invoke(a.port, [*catalogue, "--port", str(a.port)], env=b.port),
                         keys[0] + "  晨光")
        args = ["--project", keys[1], "--frame=27", "--browser", f"--port={b.port}"]
        await self.invoke(b.port, args, env=a.port)
        self.open.assert_called_once_with(True, f"{b.make_url('/')}?project={keys[1]}&timeline=1&frame=27")
        await self.invoke(b.port, ["--project", keys[1]], env=b.port)
        self.open.assert_called_once_with(False, f"{b.make_url('/')}?project={keys[1]}")
        # A subsequent invocation without an override retains the original default.
        self.assertEqual(await self.invoke(a.port, catalogue), keys[0] + "  晨光")

    async def test_media_and_portable_copy_stay_in_the_target_library(self):
        from PIL import Image

        a, b = self.left, self.right
        still = self.root / "海湾.png"
        Image.new("RGB", (24, 16), "navy").save(still)
        await self.invoke(b.port, ["--browser", str(still)], env=b.port)
        original, = await self.projects(b)
        link = "/api/projects/" + original["id"]
        self.open.assert_called_once_with(True, f"{b.make_url('/')}?project={original['id']}&roughcut=1")
        record = await (await b.get(link)).json()
        asset, = record["document"]["assets"]
        self.assertEqual(await (await b.get(asset["url"])).read(), still.read_bytes())
        bundle = await b.get(link + "/bundle?version=1")
        self.assertEqual(bundle.status, 200)
        package = self.root / "copy.yukii.zip"
        package.write_bytes(await bundle.read())
        await self.invoke(b.port, [str(package), "--port", str(b.port)], env=a.port)
        copies = await self.projects(b)
        self.assertEqual(len(copies), 2)
        copy, = [entry for entry in copies if entry["id"] != original["id"]]
        self.open.assert_called_once_with(False, f"{b.make_url('/')}?project={copy['id']}")
        self.assertEqual(await (await b.get(link)).json(), record)
        self.assertEqual(await self.projects(a), [])
        self.assertEqual((await a.get(asset["url"])).status, 404)

    async def test_refused_connection_never_falls_back_or_starts_a_service(self):
        # Reserve the port without listening so no third process can claim it.
        with socket.socket() as reserved:
            reserved.bind(("127.0.0.1", 0))
            port = reserved.getsockname()[1]
            self.assertNotEqual(port, 7821)
            await self.invoke(port, ["--port", str(port)], env=self.right.port, status=1)
            await self.invoke(port, ["--list-projects"], env=port, status=1)
        for client in (self.left, self.right):
            self.assertEqual(await self.projects(client), [])
