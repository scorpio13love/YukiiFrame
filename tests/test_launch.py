"""No UI or process launch. The integration case uses a temporary loopback port."""
import asyncio
import http.client
import json
from pathlib import Path, PureWindowsPath
import subprocess
import tempfile
import unittest
from unittest.mock import MagicMock, patch

import launch


class LaunchTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name) / "画布 demo"
        self.base.mkdir()
        self.enterContext(patch.object(launch, "BASE", self.base))
        self.popen = self.enterContext(patch.object(launch.subprocess, "Popen"))
        self.browser = self.enterContext(patch.object(launch.webbrowser, "open"))
        self.print = self.enterContext(patch("builtins.print"))
        self.package = self.base / "剪辑 & 留白 01.yukii.zip"
        self.package.write_bytes(b"PK\x03\x04")

    def responses(self):
        probe = MagicMock(status=200, will_close=False)
        probe.getheader.return_value = "1"
        probe.read.return_value = b'{"status":"ok","service":"YukiiFrame"}'
        reply = MagicMock(status=201)
        reply.getheader.return_value = "1"
        reply.read.return_value = json.dumps({"id": "a"*32, "document": {"timeline": None}}).encode()
        return probe, reply

    @patch("launch.service_state", return_value="ready")
    @patch("launch.http.client.HTTPConnection")
    def test_large_import_uses_verified_socket_and_no_filename(self, connection, state):
        content = b"PK\x03\x04" + b"x" * (2 * 1024 ** 2)
        self.package.write_bytes(content)
        conn = connection.return_value
        conn.getresponse.side_effect = self.responses()
        blocks = []

        def request(method, path, **options):
            if method == "POST":
                self.assertIs(conn.auto_open, False)
                self.assertEqual(path, "/api/bundles")
                self.assertEqual(options["headers"], {"Content-Type": "application/zip",
                                                       "Content-Length": str(len(content))})
                blocks.extend(options["body"])

        conn.request.side_effect = request
        self.assertEqual(launch.main(["--browser", str(self.package)]), 0)
        connection.assert_called_once_with("127.0.0.1", launch.PORT, timeout=5)
        self.assertEqual([c.args for c in conn.request.call_args_list], [
            ("GET", "/api/health"), ("POST", "/api/bundles")])
        self.assertEqual(b"".join(blocks), content)
        self.assertTrue(all(len(chunk) <= 1024**2 for chunk in blocks))
        conn.close.assert_called_once()
        self.browser.assert_called_once_with(launch.URL + "?project=" + "a"*32)
        self.popen.assert_not_called()
        self.assertNotIn(self.package.name, str(self.print.call_args_list))

    @patch("launch.service_state", return_value="ready")
    @patch("launch.http.client.HTTPConnection")
    def test_drag_drop_opens_app_with_project_only(self, connection, state):
        probe, reply = self.responses()
        reply.read.return_value = json.dumps({"id": "f"*32, "document": {"timeline": {"clips": []}}}).encode()
        connection.return_value.getresponse.side_effect = [probe, reply]
        self.popen.return_value.wait.return_value = 0
        with patch("launch.browsers", return_value=[("edge", self.base / "msedge.exe")]):
            self.assertEqual(launch.main([str(self.package)]), 0)
        args, = self.popen.call_args.args
        self.assertIn(f"--app={launch.URL}?project={'f'*32}&timeline=1", args)
        self.assertFalse(any(self.package.name in arg for arg in args))
        self.assertFalse(self.popen.call_args.kwargs.get("shell"))
        self.browser.assert_not_called()

    @patch("launch.service_state")
    def test_invalid_file_rejected_before_startup(self, state):
        directory = self.base / "folder.yukii.zip"
        directory.mkdir()
        empty = self.base / "empty.yukii.zip"
        empty.touch()
        self.assertEqual(launch.MAX_BUNDLE, 4 * 1024**3)
        for args in ([directory], [empty], [self.base / "missing.yukii.zip"],
                     [self.base / "notes.zip"], [self.package, self.package]):
            self.assertEqual(launch.main(list(map(str, args))), 1)
        with patch("launch.MAX_BUNDLE", 3):
            self.assertEqual(launch.main([str(self.package)]), 1)
        with patch("launch.stat.S_ISLNK", return_value=True):
            self.assertEqual(launch.main([str(self.package)]), 1)
        state.assert_not_called()
        self.browser.assert_not_called()
        self.popen.assert_not_called()

    def test_network_and_device_paths_rejected_before_filesystem_access(self):
        with patch("launch.os.path.abspath", side_effect=AssertionError("filesystem accessed")):
            # Exercise both spellings of UNC, extended UNC and device roots.
            roots = ("//server/share", "//?/UNC/server/share", "//./disk")
            names = [(root + "/a.yukii.zip").replace("/", sep) for root in roots for sep in ("\\", "/")]
            for path in (*names, "smb://server/share/a.yukii.zip", "https://example.org/test.yukii.zip"):
                with self.assertRaises(launch.BundleError):
                    launch._local_package(path)
        with patch("launch.os") as os_mock, patch("ctypes.windll", create=True) as win:
            os_mock.name = "nt"
            win.kernel32.GetDriveTypeW.return_value = 4
            mapped = PureWindowsPath("Z:", "/demo.yukii.zip")
            with self.assertRaises(launch.BundleError):
                launch._check_volume(mapped)
            win.kernel32.GetDriveTypeW.assert_called_once_with(mapped.anchor)

    @patch("launch.service_state", return_value="ready")
    def test_reject_redirect_spoof_and_closed_probe(self, state):
        for problem in ("redirect", "wrong-app", "close", "missing-header"):
            probe, _ = self.responses()
            if problem == "redirect":
                probe.status = 302
            elif problem == "wrong-app":
                probe.read.return_value = b'{"status":"ok","service":"other"}'
            elif problem == "close":
                probe.will_close = True
            else:
                probe.getheader.return_value = None
            with patch("launch.http.client.HTTPConnection") as connection:
                conn = connection.return_value
                conn.getresponse.return_value = probe
                self.assertEqual(launch.main([str(self.package)]), 1)
                conn.request.assert_called_once_with("GET", "/api/health")
        self.popen.assert_not_called()
        self.browser.assert_not_called()

    @patch("launch.service_state", return_value="ready")
    def test_uncertain_result_never_retries_or_terminates_existing_server(self, state):
        for problem in (http.client.RemoteDisconnected(), TimeoutError(), 302, 400, 429, "invalid-id"):
            probe, reply = self.responses()
            if isinstance(problem, Exception):
                reply = problem
            elif isinstance(problem, int):
                reply.status = problem
            else:
                reply.read.return_value = json.dumps({"id": "f"*32 + "&other=1"}).encode()
            with patch("launch.http.client.HTTPConnection") as connection:
                conn = connection.return_value
                conn.getresponse.side_effect = [probe, reply]
                self.assertEqual(launch.main([str(self.package)]), 1)
                self.assertEqual([c.args[0] for c in conn.request.call_args_list], ["GET", "POST"])
                connection.assert_called_once()
                conn.close.assert_called_once()
        self.assertIn("避免重复导入", str(self.print.call_args_list))
        self.popen.assert_not_called()
        self.browser.assert_not_called()

    def test_probe_rejects_redirects_and_unrelated_processes(self):
        with patch.object(http.client, "HTTPConnection") as connection:
            conn = connection.return_value
            conn.connect.side_effect = ConnectionRefusedError
            self.assertEqual(launch.service_state(), "free")
            conn.connect.side_effect = None
            reply = conn.getresponse.return_value
            reply.status = 302
            self.assertEqual(launch.service_state(), "busy")
            reply.status = 200
            reply.read.return_value = b'{"jobs":[]}'
            reply.getheader.return_value = None
            self.assertEqual(launch.service_state(), "busy")
            reply.getheader.return_value = "1"
            self.assertEqual(launch.service_state(), "ready")
            reply.read.return_value = b"broken"
            self.assertEqual(launch.service_state(), "busy")
            connection.assert_called_with("127.0.0.1", 7821, timeout=1)
            conn.request.assert_called_with("GET", "/api/jobs")

    @patch("launch.service_state", return_value="ready")
    def test_browser_mode_reuses_running_service(self, state):
        self.assertEqual(launch.main(["--browser"]), 0)
        self.popen.assert_not_called()
        self.browser.assert_called_once_with(launch.URL)

    @patch("launch.service_state", return_value="busy")
    def test_port_conflict(self, state):
        self.assertEqual(launch.main([]), 1)
        self.popen.assert_not_called()
        self.browser.assert_not_called()

    @patch("launch.service_state", side_effect=["free", "ready"])
    def test_started_service_is_owned(self, state):
        server = self.popen.return_value
        server.wait.return_value = 0
        server.poll.return_value = 0
        self.assertEqual(launch.main(["--browser"]), 0)
        self.popen.assert_called_once_with(
            [launch.sys.executable, str(self.base / "server.py")], cwd=self.base)
        self.browser.assert_called_once_with(launch.URL)
        server.terminate.assert_not_called()

    @patch("launch.service_state", side_effect=["free", "free"])
    def test_start_failure_does_not_open_browser(self, state):
        self.popen.return_value.poll.return_value = 1
        self.assertEqual(launch.main(["--browser"]), 1)
        self.browser.assert_not_called()

    @patch("launch.service_state", side_effect=["free", "free"])
    @patch("launch.time.monotonic", side_effect=[1, 100])
    @patch("launch.startup_lock")
    def test_timeout_cleans_up_owned_server(self, lock, clock, state):
        self.popen.return_value.poll.return_value = None
        self.assertEqual(launch.main(["--browser"]), 1)
        self.popen.return_value.terminate.assert_called_once()
        self.browser.assert_not_called()

    def test_prefer_edge_then_chrome_in_isolated_profile(self):
        for relative in ("Microsoft/Edge/Application/msedge.exe", "Google/Chrome/Application/chrome.exe"):
            path = self.base / relative
            path.parent.mkdir(parents=True)
            path.touch()
        chrome = MagicMock()
        chrome.wait.side_effect = subprocess.TimeoutExpired("chrome", .35)
        self.popen.side_effect = [OSError("failed"), chrome]
        with patch.object(launch.sys, "platform", "win32"), patch.dict(
            launch.os.environ, {"ProgramFiles": str(self.base)}, clear=True
        ):
            launch.open_studio(False)
        self.assertEqual(self.popen.call_count, 2)
        for call, browser in zip(self.popen.call_args_list, ("edge", "chrome")):
            args = call.args[0]
            self.assertIn(f"--app={launch.URL}", args)
            self.assertIn(f"--user-data-dir={self.base / '.local' / 'browser' / browser}", args)
            self.assertFalse(any("debugging" in arg for arg in args))
        self.browser.assert_not_called()

    @patch("launch.browsers", return_value=[])
    def test_no_desktop_browser(self, candidates):
        launch.open_studio(False)
        self.browser.assert_called_once_with(launch.URL)


class LocalImportTests(unittest.IsolatedAsyncioTestCase):
    async def test_import_real_package_to_fresh_copy_on_ephemeral_port(self):
        from aiohttp.test_utils import TestClient, TestServer
        from server import create_app

        with tempfile.TemporaryDirectory() as folder, patch.dict("os.environ", YUKII_RUNTIME="editor"):
            root = Path(folder)
            app = create_app([], root / "outputs", library=root / "library")
            async with TestClient(TestServer(app, host="127.0.0.1")) as client:
                url = str(client.make_url("/"))
                self.assertNotEqual(client.port, launch.PORT)
                doc = dict(schema=2, nodes=[], edges=[], groups=[], assets=[],
                           timeline=dict(width=160, height=96, fps=24, clips=[], audio=[]))
                r = await client.post("/api/projects", json={"title": "短片", "document": doc})
                self.assertEqual(r.status, 201)
                source = (await r.json())["id"]
                response = await client.get(f"/api/projects/{source}/bundle?version=1")
                self.assertEqual(response.status, 200)
                package = root / "本地演示 & 测试.yukii.zip"
                package.write_bytes(await response.read())
                with (patch.multiple(launch, BASE=root, PORT=client.port, URL=url),
                      patch("launch.webbrowser.open", return_value=True) as browser,
                      patch("launch.subprocess.Popen", side_effect=AssertionError("unexpected launch")),
                      patch("builtins.print")):
                    code = await asyncio.to_thread(launch.main, ["--browser", str(package)])
                self.assertEqual(code, 0)
                projects = (await (await client.get("/api/projects")).json())["projects"]
                self.assertEqual(len(projects), 2)
                imported, = [p for p in projects if p["id"] != source]
                self.assertIn("导入副本", imported["title"])
                browser.assert_called_once_with(f"{url}?project={imported['id']}&timeline=1")
                saved = await (await client.get("/api/projects/" + imported["id"])).json()
                self.assertEqual(saved["document"]["timeline"], doc["timeline"])
