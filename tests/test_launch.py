"""No UI or process launch. The integration case uses a temporary loopback port."""
import asyncio
import hashlib
import http.client
import json
import os
from pathlib import Path, PureWindowsPath
import subprocess
import tempfile
import unittest
from unittest.mock import MagicMock, patch
from urllib.parse import quote
import uuid
import wave

import launch


SRT = ("7\r\n00:00:00,001 --> 00:00:01.234\r\n 原文  \r\n第二行\r\n\r\n"
       "00:00:01,234 --> 00:00:01,284\r\n落日")


class LaunchTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ))
        os.environ.pop("YUKII_PORT", None)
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

    def sample(self, name="图 & 1#.JPEG", data=b"\xff\xd8\xff" + b"x" * 16):
        path = self.base / name
        path.write_bytes(data)
        return path

    def asset_reply(self, path, **changes):
        key = hashlib.sha256(path.read_bytes()).hexdigest()
        kind = launch.MEDIA[path.suffix[1:].lower()].split("/")[0]
        record = dict(id=key, kind=kind, size_bytes=path.stat().st_size, url="/api/assets/" + key,
                      name="ignored", extra="untrusted data")
        reply = MagicMock(status=200, will_close=False)
        reply.getheader.return_value = "1"
        reply.read.return_value = json.dumps({**record, **changes}).encode()
        return reply

    def test_launcher_matches_media_contract(self):
        import projects

        self.assertEqual(launch.MEDIA, {**projects.MIME, "jpeg": "image/jpeg"})
        self.assertEqual(launch.MAX_ASSET, projects.MAX_ASSET)

    def test_media_title_reserves_count_and_respects_html_utf16_limit(self):
        suffix = " 等 64 份素材"
        available = 80 - len(suffix)
        self.assertEqual(launch._media_title("长" * 180, 64), "长" * available + suffix)
        self.assertEqual(launch._media_title("🎥" * 100, 1), "🎥" * 40)
        prefix = "景" * (available - 2)
        self.assertEqual(launch._media_title(prefix + "🎥结束", 64), prefix + "🎥" + suffix)
        self.assertEqual(launch._media_title(prefix + "景🎥", 64), prefix + "景" + suffix)
        self.assertEqual(launch._media_title(prefix + "👩‍🎨", 64), prefix + suffix)
        self.assertEqual(launch._media_title(prefix + "👍🏽", 64), prefix + suffix)
        self.assertEqual(launch._media_title(prefix + "🇨🇳", 64), prefix + suffix)
        self.assertEqual(launch._media_title("  ", 1), "新项目")
        path = self.sample("小组👩‍🎨.jpeg")
        self.assertEqual(launch._media_files([path])[0][0], path)

    @patch("launch.service_state", return_value="ready")
    @patch("launch.http.client.HTTPConnection")
    def test_media_streaming_order_repeats_and_safe_project(self, connection, state):
        first = self.sample(data=b"\xff\xd8\xff" + b"x" * (1024 ** 2))
        video = self.sample("片段.mov", b"0000ftypqt  ")
        sound = self.sample("节奏.wav", b"RIFF0000WAVE")
        copy = self.sample("另存.jpg", first.read_bytes())
        files = [first, video, sound, copy, sound]
        probe, reply = self.responses()
        conn = connection.return_value
        conn.getresponse.side_effect = [probe, *(self.asset_reply(path) for path in files), reply]
        uploads, projects = [], []

        def request(method, url, **options):
            if method == "GET":
                self.assertEqual(url, "/api/health")
                return
            self.assertIs(conn.auto_open, False)
            if url == "/api/assets":
                path = files[len(uploads)]
                self.assertEqual(options["headers"], {
                    "Content-Type": launch.MEDIA[path.suffix[1:].lower()],
                    "Content-Length": str(path.stat().st_size),
                    "X-File-Name": quote(path.name, safe=""),
                })
                parts = list(options["body"])
                self.assertTrue(all(0 < len(chunk) <= 1024 ** 2 for chunk in parts))
                self.assertEqual(b"".join(parts), path.read_bytes())
                uploads.append(path)
            else:
                self.assertEqual((url, options["headers"]["Content-Type"]), ("/api/projects", "application/json"))
                self.assertEqual(uploads, files)
                projects.append(json.loads(options["body"]))

        conn.request.side_effect = request
        self.assertEqual(launch.main([str(first), "--browser", *map(str, files[1:])]), 0)
        connection.assert_called_once_with("127.0.0.1", launch.PORT, timeout=5)
        conn.close.assert_called_once()
        self.popen.assert_not_called()
        self.browser.assert_called_once_with(f"{launch.URL}?project={'a'*32}&roughcut=1")
        project, = projects
        self.assertEqual(project["title"], first.stem + " 等 5 份素材")
        self.assertNotIn(self.base.name, str(project))
        self.assertNotIn("untrusted data", str(project))
        self.assertNotIn(first.name, str(self.print.call_args_list))
        progress = [c.args[0] for c in self.print.call_args_list if c.args[0].startswith("正在上传素材")]
        self.assertEqual(progress, [f"正在上传素材 {i}/5…" for i in range(1, 6)])
        self.assertNotIn(self.base.name, str(self.print.call_args_list))
        doc = project["document"]
        self.assertEqual([a["name"] for a in doc["assets"]], [p.name for p in files[:3]])
        self.assertEqual([n["asset"]["name"] for n in doc["nodes"]], [p.name for p in files])
        self.assertEqual([(n["x"], n["y"]) for n in doc["nodes"]],
                         [(0, 0), (350, 0), (700, 0), (1050, 0), (0, 365)])
        self.assertEqual(len({uuid.UUID(n["id"]) for n in doc["nodes"] if n["type"] == "asset"}), 5)
        self.assertEqual({k: v for k, v in doc.items() if k not in ("nodes", "assets")},
                         dict(schema=2, edges=[], groups=[], timeline=None, view=None))

    @patch("launch.service_state")
    def test_all_media_checked_before_startup(self, state):
        good = self.sample()
        directory = self.base / "folder.png"
        directory.mkdir()
        self.assertEqual(len(launch._media_files([good] * 64)), 64)
        for bad in (self.package, directory, self.base / "missing.mp3", self.sample("notes.txt"),
                    self.sample("invalid.srt", b"not a subtitle"),
                    self.sample("empty.png", b""), self.sample("text.png", b"plain text" * 2),
                    "//example/share/remote.mp4", "https://example.org/movie.mp4"):
            self.assertEqual(launch.main([str(good), str(bad)]), 1)
        self.assertEqual(launch.main([str(good)] * 65), 1)
        with patch.object(launch, "MAX_ASSET", 10):
            self.assertEqual(launch.main([str(good)]), 1)
        with patch("launch.stat.S_ISLNK", return_value=True):
            self.assertEqual(launch.main([str(good)]), 1)
        self.assertNotIn(self.base.name, str(self.print.call_args_list))
        state.assert_not_called()
        self.browser.assert_not_called()
        self.popen.assert_not_called()

    def test_srt_encodings_cues_and_limits(self):
        import projects

        for encoding, bom in (("utf-8", b""), ("utf-8-sig", b""), ("gb18030", b""),
                              ("utf-16-le", b"\xff\xfe"), ("utf-16-be", b"\xfe\xff")):
            with self.subTest(encoding=encoding):
                cues = launch._parse_srt(bom + SRT.encode(encoding))
                projects.captions(dict(captions=cues))
                self.assertEqual(len({uuid.UUID(cue.pop("id")) for cue in cues}), 2)
                self.assertEqual(cues, [
                    dict(start=.001, end=1.234, text=" 原文  \n第二行", position="bottom", style="plain"),
                    dict(start=1.234, end=1.284, text="落日", position="bottom", style="plain")])
        caption = "00:09:59,950 --> 00:10:00,000\n" + "🎥" * 100
        self.assertEqual(launch._parse_srt(caption.encode())[0]["end"], 600)
        blocks = [f"00:00:{i // 10:02},{i % 10}00 --> 00:00:{i // 10:02},{i % 10}99\nok"
                  for i in range(65)]
        self.assertEqual(len(launch._parse_srt("\n\n".join(blocks[:64]).encode())), 64)
        with self.assertRaises(launch.BundleError):
            launch._parse_srt("\n\n".join(blocks).encode())
        with self.assertRaises(launch.BundleError):
            launch._parse_srt((caption + "!").encode())

    @patch("launch.http.client.HTTPConnection")
    @patch("launch.service_state")
    def test_bad_srt_never_starts_service_or_uploads(self, state, connection):
        media = str(self.sample())
        sub = self.sample("private.SRT", SRT.encode())
        path = str(sub)
        for args in ([path, path], [path, path, media], [str(self.package), path],
                     ["//example/share/private.srt"], ["https://example.org/private.srt"],
                     [media, path, str(self.package)], [path, *([media] * 65)],
                     [media, "//example/share/private.srt"], [media, "https://example.org/private.srt"],
                     [media, str(self.base / "missing.srt")]):
            self.assertEqual(launch.main(args), 1)
        self.assertEqual(len(launch._prepare_media([path, *([media] * 64)])[0]), 64)
        sub.write_bytes(SRT.encode().ljust(launch.MAX_SRT, b"\n"))
        self.assertEqual(len(launch._prepare_media([media, path])[1][2]), 2)
        for data in (b"", b" " * (launch.MAX_SRT + 1), b"1", b"\xef\xbb\xbf" + SRT.encode("gb18030"),
                     b"\xff\xfe" + SRT.encode("utf-16-le")[:-1], b" \r\n", b"\xff\xff\xff",
                     b"00:00:00,000 --> 00:00:01,000\n", b"1\n00:00:00,000 --> 00:00:00,049\nbad",
                     b"00:00:00 --> 00:00:00,055\nbad", b"00:00:00,000 --> 00:10:00,001\nbad",
                     b"00:00:00,000 --> 00:00:00,055 --> 00:00:01,000\nbad",
                     SRT.replace("01,234", "01,233").encode(), SRT.replace("落日", "a\tb").encode(),
                     SRT.replace("落日", "a\x00b").encode(), (SRT + "\nline2\nline3").encode()):
            sub.write_bytes(data)
            self.assertEqual(launch.main([path]), 1)
            self.assertEqual(launch.main([media, path]), 1)
        self.assertNotIn("private", str(self.print.call_args_list))
        self.assertNotIn("原文", str(self.print.call_args_list))
        self.assertNotIn(self.base.name, str(self.print.call_args_list))
        connection.assert_not_called()
        state.assert_not_called()
        self.browser.assert_not_called()
        self.popen.assert_not_called()

    @patch("launch.http.client.HTTPConnection")
    def test_srt_link_or_replacement_aborts_before_upload(self, connection):
        media = self.sample()
        subtitle = self.sample("private.srt", SRT.encode())
        with patch.object(Path, "lstat", return_value=MagicMock(st_mode=0, st_file_attributes=0x400)):
            with self.assertRaisesRegex(launch.BundleError, "本地普通文件"):
                launch._local_file(subtitle, subtitle=True)

        def replace():
            self.sample("replacement.srt", SRT.encode()).replace(subtitle)
            return "ready"

        with patch("launch.service_state", side_effect=replace):
            self.assertEqual(launch.main([str(subtitle)]), 1)
            self.assertEqual(launch.main([str(subtitle), str(media)]), 1)
        connection.assert_not_called()
        self.assertNotIn(subtitle.name, str(self.print.call_args_list))
        self.popen.assert_not_called()

    @patch("launch.service_state", return_value="ready")
    @patch("launch.http.client.HTTPConnection")
    def test_srt_only_desktop_launch_sends_no_file_or_filename(self, connection, state):
        subtitle = self.sample("secret name.SRT", SRT.encode("utf-16"))
        conn = connection.return_value
        conn.getresponse.side_effect = self.responses()
        self.popen.return_value.wait.return_value = 0
        with patch("launch.browsers", return_value=[("edge", self.base / "msedge.exe")]):
            self.assertEqual(launch.main([str(subtitle)]), 0)
        probe, create = conn.request.call_args_list
        self.assertEqual(probe.args, ("GET", "/api/health"))
        self.assertEqual(create.args, ("POST", "/api/projects"))
        self.assertEqual(create.kwargs["headers"], {"Content-Type": "application/json"})
        data = json.loads(create.kwargs["body"])
        self.assertEqual(data["title"], "字幕分镜")
        self.assertEqual([c["text"] for c in data["document"]["timeline"]["captions"]], [" 原文  \n第二行", "落日"])
        args, = self.popen.call_args.args
        self.assertIn(f"--app={launch.URL}?project={'a'*32}&storyboard=1", args)
        self.assertNotIn(subtitle.stem, str(data) + str(args) + str(self.print.call_args_list))
        self.assertNotIn("原文", str(self.print.call_args_list))
        self.browser.assert_not_called()

    @patch("launch.http.client.HTTPConnection")
    def test_file_replaced_during_startup_is_not_sent(self, connection):
        first = self.sample()
        replacement = self.sample("other.jpeg")

        def swap():
            replacement.replace(first)
            return "ready"

        conn = connection.return_value
        conn.getresponse.return_value = self.responses()[0]
        with patch("launch.service_state", side_effect=swap):
            self.assertEqual(launch.main([str(first)]), 1)
        conn.request.assert_called_once_with("GET", "/api/health")
        self.browser.assert_not_called()

    @patch("launch.service_state", return_value="ready")
    def test_second_upload_failure_never_creates_project(self, state):
        path = self.sample()
        redirect, closed, missing, big = [self.asset_reply(path) for _ in range(4)]
        redirect.status = 307
        closed.will_close = True
        missing.getheader.return_value = None
        big.read.return_value += b" " * 4096
        for bad in (redirect, closed, missing, big, http.client.RemoteDisconnected(),
                    self.asset_reply(path, kind="video"), self.asset_reply(path, size_bytes=0),
                    self.asset_reply(path, id="b"*64), self.asset_reply(path, url="https://example.org/")):
            with patch("launch.http.client.HTTPConnection") as connection:
                conn = connection.return_value
                conn.request.side_effect = lambda *args, **kw: list(kw.get("body", []))
                conn.getresponse.side_effect = [self.responses()[0], self.asset_reply(path), bad]
                self.assertEqual(launch.main([str(path)] * 2), 1)
                self.assertEqual([c.args[1] for c in conn.request.call_args_list],
                                 ["/api/health", "/api/assets", "/api/assets"])
                connection.assert_called_once()
        self.assertIn("第 2 份素材", str(self.print.call_args_list))
        self.browser.assert_not_called()
        self.popen.assert_not_called()

    @patch("launch.service_state", return_value="ready")
    def test_project_response_loss_warns_without_retry(self, state):
        path = self.sample()
        _, redirect = self.responses()
        redirect.status = 302
        _, invalid = self.responses()
        invalid.read.return_value = json.dumps({"id": "b"*32 + "&unsafe"}).encode()
        _, big = self.responses()
        big.read.return_value += b" " * (1024 ** 2)
        for bad in (TimeoutError(), http.client.RemoteDisconnected(), redirect, invalid, big):
            with patch("launch.http.client.HTTPConnection") as connection:
                self.print.reset_mock()
                conn = connection.return_value
                conn.request.side_effect = lambda *args, **kw: list(kw.get("body", []))
                conn.getresponse.side_effect = [self.responses()[0], self.asset_reply(path), bad]
                self.assertEqual(launch.main([str(path)]), 1)
                self.assertEqual([c.args[1] for c in conn.request.call_args_list],
                                 ["/api/health", "/api/assets", "/api/projects"])
                connection.assert_called_once()
                self.assertIn("本机项目", str(self.print.call_args_list))
                self.assertNotIn(self.base.name, str(self.print.call_args_list))
        self.browser.assert_not_called()
        self.popen.assert_not_called()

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
            reply.getheader.return_value = "1"
            self.assertEqual(launch.service_state(), "busy")
            reply.read.return_value = b'{"service":"other","status":"ok"}'
            self.assertEqual(launch.service_state(), "busy")
            reply.read.return_value = b'{"service":"YukiiFrame","status":"ok"}'
            reply.getheader.return_value = None
            self.assertEqual(launch.service_state(), "busy")
            reply.getheader.return_value = "1"
            self.assertEqual(launch.service_state(), "ready")
            reply.read.return_value += b" " * 4096
            self.assertEqual(launch.service_state(), "busy")
            reply.read.return_value = b"broken"
            self.assertEqual(launch.service_state(), "busy")
            connection.assert_called_with("127.0.0.1", 7821, timeout=1)
            conn.request.assert_called_with("GET", "/api/health")
            reply.read.assert_called_with(4097)

    @patch("launch.startup_lock")
    @patch("launch.http.client.HTTPConnection")
    def test_configured_port_never_starts_or_falls_back(self, connection, lock):
        conn = connection.return_value
        for source in ("cli", "env"):
            for port in (launch.PORT, 17821):
                args = ["--port", str(port)] if source == "cli" else []
                if source == "env":
                    os.environ["YUKII_PORT"] = str(port)
                for problem in (ConnectionRefusedError, TimeoutError, None):
                    with self.subTest(source=source, port=port, problem=problem):
                        connection.reset_mock()
                        conn.connect.side_effect = problem
                        conn.getresponse.return_value.status = 302
                        self.assertEqual(launch.main([*args, str(self.package)]), 1)
                        connection.assert_called_once_with("127.0.0.1", port, timeout=1)
                        if problem:
                            conn.request.assert_not_called()
                        else:
                            conn.request.assert_called_once_with("GET", "/api/health")
        lock.assert_not_called()
        self.browser.assert_not_called()
        self.popen.assert_not_called()

    @patch("launch.http.client.HTTPConnection")
    def test_port_precedence_and_defaults_are_per_call(self, connection):
        defaults = launch.PORT, launch.URL
        connection.return_value.getresponse.return_value = self.responses()[0]
        for env, args, port in (("private", ["--port=1"], 1), ("17821", ["--port", "65535"], 65535),
                                ("17821", [], 17821), (None, [], launch.PORT)):
            with self.subTest(env=env, args=args), patch.dict(os.environ):
                if env is not None:
                    os.environ["YUKII_PORT"] = env
                self.assertEqual(launch.main(["--browser", *args]), 0)
                connection.assert_called_once_with("127.0.0.1", port, timeout=1)
                self.browser.assert_called_once_with(f"http://127.0.0.1:{port}/")
                self.assertEqual((launch.PORT, launch.URL), defaults)
                self.browser.reset_mock()
                connection.reset_mock()
        self.popen.assert_not_called()
        self.assertNotIn("private", str(self.print.call_args_list))

    @patch("launch.http.client.HTTPConnection")
    @patch("launch._local_file")
    def test_invalid_port_never_echoed_or_used(self, local, connection):
        for value in ("", "0", "01", "65536", "-7", "+1", " 1", "1\n", "２", "1.0", "9" * 5000,
                      "private.invalid", "127.0.0.1:17821"):
            with self.subTest(value=value), patch.dict(os.environ, YUKII_PORT=value):
                self.assertEqual(launch.main([str(self.package)]), 1)
                os.environ["YUKII_PORT"] = "17821"
                self.assertEqual(launch.main(["--port=" + value, str(self.package)]), 1)
        for args in (["--port"], ["--port", "12", "--port", "12"], ["--port=12", "--port=13"]):
            self.assertEqual(launch.main(args), 1)
        self.assertNotIn("private", str(self.print.call_args_list))
        local.assert_not_called()
        connection.assert_not_called()
        self.browser.assert_not_called()
        self.popen.assert_not_called()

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
    def setUp(self):
        self.enterContext(patch.dict(os.environ))
        os.environ.pop("YUKII_PORT", None)

    async def test_standalone_srt_keeps_all_64_cues_in_an_empty_project(self):
        from aiohttp.test_utils import TestClient, TestServer
        from server import create_app

        with tempfile.TemporaryDirectory() as folder, patch.dict("os.environ", YUKII_RUNTIME="editor"):
            root = Path(folder)
            subtitle = root / "保密文件名.srt"
            blocks = [f"{i+1}\n00:00:{i//10:02},{i%10}00 --> 00:00:{i//10:02},{i%10}99\n原字幕 {i}"
                      for i in range(64)]
            subtitle.write_bytes("\n\n".join(blocks).encode("gb18030"))
            app = create_app([], root / "outputs", library=root / "library")
            async with TestClient(TestServer(app, host="127.0.0.1")) as client:
                self.assertNotEqual(client.port, launch.PORT)
                url = str(client.make_url("/"))
                with (patch.multiple(launch, BASE=root, PORT=client.port, URL=url),
                      patch("launch.webbrowser.open", return_value=True) as browser,
                      patch("launch.subprocess.Popen", side_effect=AssertionError("unexpected launch")),
                      patch("builtins.print") as log):
                    code = await asyncio.to_thread(launch.main, ["--browser", str(subtitle)])
                self.assertEqual(code, 0)
                project, = (await (await client.get("/api/projects")).json())["projects"]
                browser.assert_called_once_with(f"{url}?project={project['id']}&storyboard=1")
                saved = await (await client.get("/api/projects/" + project["id"])).json()
                self.assertEqual(saved["title"], "字幕分镜")
                self.assertNotIn(root.name, str(saved))
                self.assertNotIn(subtitle.stem, str(saved) + str(log.call_args_list))
                self.assertNotIn("原字幕", str(log.call_args_list))
                doc = saved["document"]
                for field in ("nodes", "edges", "groups", "assets"):
                    self.assertEqual(doc[field], [])
                timeline = doc["timeline"]
                captions = timeline.pop("captions")
                self.assertEqual(timeline, dict(width=1280, height=720, fps=24, clips=[], audio=[]))
                self.assertEqual(len({c["id"] for c in captions}), 64)
                self.assertEqual([(c["start"], c["end"], c["text"]) for c in captions],
                                 [(i / 10, (100*i + 99) / 1000, f"原字幕 {i}") for i in range(64)])

    async def test_srt_with_media_creates_timed_cues_without_uploading_subtitle(self):
        from aiohttp.test_utils import TestClient, TestServer
        from PIL import Image
        from server import create_app

        with tempfile.TemporaryDirectory() as folder, patch.dict("os.environ", YUKII_RUNTIME="editor"):
            root = Path(folder)
            first, last, subtitle = root / "开场.png", root / "结尾.png", root / "私密字幕.SRT"
            Image.new("RGB", (20, 12), "blue").save(first)
            Image.new("RGB", (20, 12), "red").save(last)
            subtitle.write_bytes(SRT.encode("gb18030"))
            app = create_app([], root / "outputs", library=root / "library")
            async with TestClient(TestServer(app, host="127.0.0.1")) as client:
                url = str(client.make_url("/"))
                self.assertNotEqual(client.port, launch.PORT)
                with (patch.multiple(launch, BASE=root, PORT=client.port, URL=url),
                      patch("launch.webbrowser.open", return_value=True) as browser,
                      patch("launch.subprocess.Popen", side_effect=AssertionError("unexpected launch")),
                      patch("builtins.print") as log):
                    args = [str(subtitle), str(first), "--browser", str(last), str(first)]
                    code = await asyncio.to_thread(launch.main, args)
                self.assertEqual(code, 0)
                project, = (await (await client.get("/api/projects")).json())["projects"]
                browser.assert_called_once_with(f"{url}?project={project['id']}&roughcut=1")
                link = "/api/projects/" + project["id"]
                saved = await (await client.get(link)).json()
                self.assertEqual(saved["title"], "开场 等 3 份素材")
                self.assertNotIn(root.name, str(saved))
                self.assertNotIn(subtitle.stem, str(saved) + str(log.call_args_list))
                self.assertNotIn("原文", str(log.call_args_list))
                doc = saved["document"]
                self.assertEqual([a["name"] for a in doc["assets"]], [first.name, last.name])
                self.assertEqual([n["asset"]["name"] for n in doc["nodes"]], [first.name, last.name, first.name])
                timeline = doc["timeline"]
                cues = timeline.pop("captions")
                self.assertEqual(timeline, dict(width=1280, height=720, fps=24, clips=[], audio=[]))
                self.assertEqual([c["text"] for c in cues], [" 原文  \n第二行", "落日"])
                bundle = await client.get(link + "/bundle?version=1")
                self.assertEqual(bundle.status, 200)
                archive = await bundle.read()
                imported = await client.post("/api/bundles", data=archive, headers={"Content-Type": "application/zip"})
                self.assertEqual(imported.status, 201, await imported.text())
                self.assertEqual((await imported.json())["document"]["timeline"]["captions"], cues)

    async def test_real_media_upload_dedup_bundle_and_failed_second_upload(self):
        from aiohttp.test_utils import TestClient, TestServer
        from PIL import Image
        from server import create_app

        with tempfile.TemporaryDirectory() as folder, patch.dict("os.environ", YUKII_RUNTIME="editor"):
            root = Path(folder)
            still, audio, copy = root / "开场 & 1.PNG", root / "对白.wav", root / "结尾.png"
            Image.new("RGB", (20, 12), "blue").save(still)
            copy.write_bytes(still.read_bytes())
            with wave.open(str(audio), "wb") as stream:
                stream.setparams((1, 2, 8000, 0, "NONE", ""))
                stream.writeframes(bytes(16000))
            damaged = root / "broken.png"
            damaged.write_bytes(still.read_bytes()[:12])
            app = create_app([], root / "outputs", library=root / "library")
            async with TestClient(TestServer(app, host="127.0.0.1")) as client:
                url = str(client.make_url("/"))
                self.assertNotEqual(client.port, launch.PORT)
                with (patch.multiple(launch, BASE=root, PORT=client.port, URL=url),
                      patch("launch.webbrowser.open", return_value=True) as browser,
                      patch("launch.subprocess.Popen", side_effect=AssertionError("unexpected launch")),
                      patch("builtins.print")):
                    code = await asyncio.to_thread(launch.main, ["--browser", str(still), str(damaged)])
                    self.assertEqual(code, 1)
                    self.assertEqual((await (await client.get("/api/projects")).json())["projects"], [])
                    browser.assert_not_called()
                    files = [still, audio, copy]
                    code = await asyncio.to_thread(launch.main, ["--browser", *map(str, files)])
                self.assertEqual(code, 0)
                project, = (await (await client.get("/api/projects")).json())["projects"]
                browser.assert_called_once_with(f"{url}?project={project['id']}&roughcut=1")
                link = "/api/projects/" + project["id"]
                saved = await (await client.get(link)).json()
                self.assertNotIn(root.name, str(saved))
                doc = saved["document"]
                self.assertEqual([a["kind"] for a in doc["assets"]], ["image", "audio"])
                for path, node in zip(files, doc["nodes"], strict=True):
                    self.assertEqual(node["asset"]["name"], path.name)
                    response = await client.get(node["asset"]["url"])
                    self.assertEqual(await response.read(), path.read_bytes())
                bundle = await client.get(link + "/bundle?version=1")
                self.assertEqual(bundle.status, 200)
                self.assertTrue((await bundle.read()).startswith(b"PK"))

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
