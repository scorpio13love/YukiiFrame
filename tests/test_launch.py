"""No UI, process launch or real network access is required."""
import http.client
from pathlib import Path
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
        self.enterContext(patch("builtins.print"))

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
