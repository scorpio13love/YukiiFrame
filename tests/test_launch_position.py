"""Local project links and a read-only catalogue. No desktop or fixed port."""
import asyncio
from contextlib import redirect_stderr, redirect_stdout
import io
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import MagicMock, call, patch

import launch

KEY = "abc012ef" * 4


class PositionTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ))
        os.environ.pop("YUKII_PORT", None)
        self.enterContext(patch.object(launch, "BASE", Path(self.enterContext(tempfile.TemporaryDirectory()))))
        self.out = self.enterContext(redirect_stdout(io.StringIO()))
        self.err = self.enterContext(redirect_stderr(io.StringIO()))
        self.state = self.enterContext(patch("launch.service_state", return_value="ready"))
        self.connection = self.enterContext(patch("launch.http.client.HTTPConnection"))
        self.open = self.enterContext(patch("launch.open_studio"))
        self.start = self.enterContext(patch("launch.subprocess.Popen"))

    def test_project_and_display_frame_in_either_mode(self):
        url = launch.URL + "?project=" + KEY
        for args, browser, suffix in [
            (["--project", KEY], False, ""),
            (["--browser", "--project=" + KEY], True, ""),
            (["--project", KEY, "--frame", "1"], False, "&timeline=1&frame=1"),
            (["--frame=36000", "--project", KEY, "--browser"], True, "&timeline=1&frame=36000"),
        ]:
            self.assertEqual(launch.main(args), 0)
            self.open.assert_called_once_with(browser, url + suffix)
            self.open.reset_mock()
        self.start.assert_not_called()
        self.assertNotIn(KEY, self.out.getvalue())

    def test_server_started_once_and_busy_port_does_not_open(self):
        self.state.side_effect = ["free", "ready", "busy"]
        self.start.return_value.wait.return_value = 0
        self.start.return_value.poll.return_value = 0
        args = ["--project", KEY, "--browser", "--frame", "85"]
        self.assertEqual(launch.main(args), 0)
        self.assertEqual(launch.main(args), 1)
        self.start.assert_called_once()
        self.open.assert_called_once_with(True, launch.URL + "?project=" + KEY + "&timeline=1&frame=85")

    def test_reject_unsafe_or_ambiguous_arguments_before_startup(self):
        secret = "https://private.invalid/secret.png"
        project = ["--project", KEY]
        cases = [
            ["--frame", "1"], ["--project"], ["--project", "--frame", "2"],
            project + ["--frame"], project * 2, project + ["--frame", "1"] * 2,
            ["--proj", KEY], ["--project=" + secret], ["--browser=" + secret],
            ["--private=" + secret], project + [secret], project + ["private.yukii.zip"],
            ["--list-projects", "--browser"], ["--list-projects", secret],
            ["--list-projects"] * 2, ["--list-projects", *project],
        ]
        cases.extend(["--project", value] for value in
                     ("", KEY.upper(), KEY[:-1], KEY + "0", KEY + "\n", "ａ" * 32, KEY + "&x=secret"))
        cases.extend(project + ["--frame", value] for value in
                     ("0", "-1", "+2", "0001", "3.5", "２", "36001", "1\n", "1&x=private", "9" * 5000))
        with patch("launch.startup_lock") as lock, patch("launch._local_file") as file:
            for args in cases:
                with self.subTest(args=args):
                    self.assertEqual(launch.main(args), 1)
            lock.assert_not_called()
            file.assert_not_called()
        self.assertNotIn("private", self.out.getvalue())
        self.assertNotIn(KEY, self.out.getvalue())
        self.assertEqual(self.err.getvalue(), "")
        self.connection.assert_not_called()
        self.open.assert_not_called()
        self.start.assert_not_called()
        self.state.assert_not_called()

    @staticmethod
    def reply(body, status=200, marker="1"):
        reply = MagicMock(status=status, will_close=False)
        reply.getheader.return_value = marker
        reply.read.return_value = json.dumps(body).encode()
        return reply

    def test_catalogue_verifies_same_connection_and_never_opens_browser(self):
        conn = self.connection.return_value
        title = "开场\r\n\x1b[31m字幕\x07\u202e\u0085\u2028尾声"
        conn.getresponse.side_effect = [
            self.reply({"service": "YukiiFrame", "status": "ok"}),
            self.reply({"projects": [dict(id=KEY, title=title, path="private")]}),
        ]
        self.assertEqual(launch.main(["--list-projects"]), 0)
        self.connection.assert_called_once_with("127.0.0.1", launch.PORT, timeout=5)
        self.assertFalse(conn.auto_open)
        self.assertEqual(conn.request.call_args_list, [call("GET", "/api/health"), call("GET", "/api/projects")])
        conn.close.assert_called_once()
        line, = self.out.getvalue().splitlines()
        self.assertTrue(line.startswith(KEY) and line.isprintable())
        self.assertIn("开场", line)
        self.assertIn("尾声", line)
        self.assertNotIn("private", line)
        self.open.assert_not_called()
        self.start.assert_not_called()
        self.state.assert_not_called()

    def test_catalogue_rejects_missing_service_redirects_and_malformed_results(self):
        conn = self.connection.return_value
        health = self.reply({"service": "YukiiFrame", "status": "ok"})
        for responses in [
            [ConnectionRefusedError("private")], [self.reply({}, 302)],
            [self.reply({"service": "YukiiFrame", "status": "ok"}, marker=None)],
            [health, self.reply({}, 302)], [health, self.reply({"projects": []}, marker=None)],
            [health, self.reply({"projects": "private"})],
            [health, self.reply({"projects": [dict(id=KEY, title="private"), dict(id="bad", title="x")]})],
        ]:
            conn.reset_mock()
            conn.getresponse.side_effect = responses
            self.assertEqual(launch.main(["--list-projects"]), 1)
            self.assertEqual(conn.request.call_count, len(responses))
        self.assertNotIn("private", self.out.getvalue())
        self.open.assert_not_called()
        self.start.assert_not_called()


class LocalProjectTests(unittest.IsolatedAsyncioTestCase):
    async def test_read_only_catalogue_and_open_on_ephemeral_port(self):
        from aiohttp.test_utils import TestClient, TestServer
        from server import create_app

        with tempfile.TemporaryDirectory() as temp, patch.dict("os.environ", YUKII_RUNTIME="editor"):
            root = Path(temp)
            app = create_app([], root / "outputs", library=root / "library")
            async with TestClient(TestServer(app, host="127.0.0.1")) as client:
                self.assertNotEqual(client.port, launch.PORT)
                url = str(client.make_url("/"))
                doc = dict(schema=2, nodes=[], edges=[], groups=[], assets=[], timeline=None)
                record = await (await client.post("/api/projects", json=dict(title="沿岸灯塔", document=doc))).json()
                key = record["id"]
                with (patch.object(launch, "BASE", root),
                      patch("launch.webbrowser.open", return_value=True) as browser,
                      patch("launch.subprocess.Popen", side_effect=AssertionError("unexpected launch")),
                      patch("builtins.print") as output):
                    port = ["--port", str(client.port)]
                    self.assertEqual(await asyncio.to_thread(launch.main, port + ["--list-projects"]), 0)
                    output.assert_called_once_with(key + "  沿岸灯塔")
                    browser.assert_not_called()
                    self.assertFalse((root / ".local").exists())
                    args = ["--browser", "--project", key, "--frame", "85"]
                    self.assertEqual(await asyncio.to_thread(launch.main, port + args), 0)
                    browser.assert_called_once_with(f"{url}?project={key}&timeline=1&frame=85")
                self.assertEqual(await (await client.get("/api/projects/" + key)).json(), record)
