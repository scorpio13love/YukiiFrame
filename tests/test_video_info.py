"""Metadata-only probing through an isolated HTTP service."""
import asyncio
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

import render
import video_info


ENDPOINT = "/api/video-info"
INDEX = "/api/video-index"
ASSET = "/api/assets/" + "a" * 64
NAME = "b" * 32 + ".mp4"
SVD = "/outputs/" + NAME
EXPORT = "/exports/" + NAME


def response(**stream):
    return json.dumps({"streams": [dict(codec_type="video", **stream)],
                       "format": {"duration": "3.25"}}).encode()


class VideoInfoTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        root = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.library = root / "library"
        self.output = root / "outputs"
        self.asset = self.library / "assets" / ("a" * 64 + ".mov")
        self.svd = self.output / NAME
        self.export = self.output / "exports" / NAME
        for path in [self.asset, self.svd, self.export]:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b"placeholder")
        app = web.Application()
        video_info.install(app, self.library, self.output)
        self.client = TestClient(TestServer(app))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)

    async def info(self, url, status=200, endpoint=ENDPOINT):
        reply = await self.client.post(endpoint, json={"url": url})
        self.assertEqual(reply.status, status, await reply.text())
        result = await reply.json()
        if status != 200:
            self.assertEqual(result.keys(), {"error"})
            self.assertNotIn(str(self.library.parent), result["error"])
        return result

    def mock_probe(self):
        self.enterContext(patch("render.tools", return_value=("encoder", "probe")))
        return self.enterContext(patch("render._process", return_value=response(avg_frame_rate="30/1")))

    async def test_metadata_only_first_video_stream_and_fallback(self):
        process = self.mock_probe()
        process.return_value = response(avg_frame_rate="30000/1001", r_frame_rate="30/1",
                                        duration="2.002", nb_frames="60")
        for url, path in ((ASSET, self.asset), (SVD, self.svd), (EXPORT, self.export)):
            self.assertEqual(await self.info(url), dict(fps=30000/1001, duration=2.002, frames=60))
            args, timeout = process.await_args.args
            self.assertEqual((args[0], args[-1]), ("probe", str(path)))
            self.assertLessEqual(timeout, 20)
            self.assertEqual(args[args.index("-protocol_whitelist") + 1], "file")
            self.assertEqual(args[args.index("-select_streams") + 1], "V:0")
            self.assertNotIn("-count_frames", args)
            self.assertNotIn("-show_frames", args)
        process.return_value = response(avg_frame_rate="0/0", r_frame_rate="24000/1001", nb_frames="N/A")
        self.assertEqual(await self.info(ASSET), dict(fps=24000/1001, duration=3.25, frames=None))

    async def test_strict_local_sources_only(self):
        process = self.mock_probe()
        for url in (None, 1, {}, [], "https://example.invalid" + SVD, self.svd.as_uri(),
                    "//example.invalid/a", str(self.svd), "/outputs/../exports/" + NAME,
                    EXPORT + "?a=1", SVD + "#t=1", SVD.upper(), SVD + "\n", ASSET + ".mov"):
            await self.info(url, 400)
        self.asset.rename(self.asset.with_suffix(".png"))
        await self.info(ASSET, 400)
        await self.info("/outputs/" + "c" * 32 + ".mp4", 404)
        await self.info("/exports/" + "c" * 32 + ".mp4", 404)
        await self.info("/api/assets/" + "c" * 64, 404)
        for body in [b"", b"{}", b"null", b"[]", b"{", b'{"url":"x","url":"' + ASSET.encode() + b'"}',
                     json.dumps(dict(url=SVD, path=str(self.svd))).encode()]:
            reply = await self.client.post(ENDPOINT, data=body)
            self.assertEqual(reply.status, 400)
            self.assertEqual((await reply.json()).keys(), {"error"})
        await self.info(" " * 2000, 413)
        process.assert_not_called()

    async def test_symbolic_links_are_not_probed(self):
        process = self.mock_probe()
        for path, url in [(self.asset, ASSET), (self.svd, SVD), (self.export, EXPORT)]:
            other = path.rename(path.with_suffix(".private"))
            try:
                path.symlink_to(other)
            except OSError:
                self.skipTest("Creating symbolic links is disabled")
            await self.info(url, 404)
        process.assert_not_called()

    async def test_no_raw_errors_or_invalid_metadata(self):
        process = self.mock_probe()
        for bad in (b"not json", b"[]", b"{}", b'{"streams":[null]}',
                    b'{"streams":[{"codec_type":"audio","avg_frame_rate":"24","duration":"1"}]}',
                    response(avg_frame_rate="NaN"), response(avg_frame_rate="1/0"),
                    response(avg_frame_rate=False), response(avg_frame_rate="-2"),
                    b'{"streams":[{"codec_type":"video","avg_frame_rate":"24","duration":"inf"}]}'):
            process.return_value = bad
            await self.info(ASSET, 400)
        for error, status in [(TimeoutError, 504), (ValueError, 400), (OSError, 400)]:
            process.side_effect = error(str(self.asset))
            await self.info(ASSET, status)

    async def test_concurrency_limit_and_recovery(self):
        ready, release = asyncio.Event(), asyncio.Event()
        process = self.mock_probe()

        async def hold(*args):
            if process.await_count == 2:
                ready.set()
            await release.wait()
            return response(avg_frame_rate="24/1")

        process.side_effect = hold
        tasks = [asyncio.create_task(self.info(url)) for url in (SVD, ASSET)]
        try:
            await asyncio.wait_for(ready.wait(), 3)
            await self.info(EXPORT, 429)
            await self.info(EXPORT, 429, INDEX)
            self.assertEqual(process.await_count, 2)
        finally:
            release.set()
            await asyncio.gather(*tasks)
        self.assertEqual((await self.info(EXPORT))["fps"], 24)

    async def test_real_fractional_movie_and_svd(self):
        try:
            ffmpeg, _ = render.tools()
        except ValueError as error:
            self.skipTest(str(error))
        for path, url, rate, frames, fps in [
            (self.asset, ASSET, "30000/1001", 15, 30000/1001),
            (self.svd, SVD, "7", 14, 7),
            (self.export, EXPORT, "24", 36, 24),
        ]:
            await asyncio.to_thread(subprocess.run, [
                ffmpeg, "-nostdin", "-v", "error", "-y", "-f", "lavfi",
                "-i", f"color=c=red:size=64x36:rate={rate}", "-frames:v", str(frames),
                "-c:v", "libx264", "-threads", "1", "-pix_fmt", "yuv420p", str(path),
            ], check=True, timeout=15, creationflags=render.FLAGS)
            info = await self.info(url)
            self.assertAlmostEqual(info["fps"], fps, places=5)
            self.assertAlmostEqual(info["duration"], frames / fps, places=5)
            self.assertEqual(info["frames"], frames)
            index = await self.info(url, endpoint=INDEX)
            num, den = (map(int, rate.split("/")) if "/" in rate else (int(rate), 1))
            self.assertEqual(index, dict(variable=False, edges_us=[
                (i * den * 1_000_000 + num - 1) // num for i in range(frames + 1)]))

    async def test_real_variable_pts_with_reordered_b_frames_and_webm(self):
        try:
            ffmpeg, _ = render.tools()
        except ValueError as error:
            self.skipTest(str(error))
        # A two-tick gap at frame 3. x264's fixed pattern gives out-of-order PTS.
        for path, url, codec in [
            (self.svd, SVD, ["libx264", "-bf", "2", "-x264-params", "b-adapt=0:scenecut=0"]),
            (self.asset.with_suffix(".webm"), ASSET, ["libvpx-vp9"]),
        ]:
            if path.suffix == ".webm":
                self.asset.unlink()
            await asyncio.to_thread(subprocess.run, [
                ffmpeg, "-nostdin", "-v", "error", "-y", "-f", "lavfi",
                "-i", "testsrc2=s=64x36:r=10:d=1", "-vf", r"setpts=if(lt(N\,3)\,N\,N+2)",
                "-fps_mode", "vfr", "-c:v", *codec, "-threads", "1", str(path),
            ], check=True, timeout=15, creationflags=render.FLAGS)
            if url == SVD:
                pts = [p["pts"] for p in json.loads(await video_info._read_packets(path))["packets"]]
                self.assertNotEqual(pts, sorted(pts))
            self.assertEqual(await self.info(url, endpoint=INDEX), dict(
                edges_us=[n * 100_000 for n in [0, 1, 2, 5, 6, 7, 8, 9, 10, 11, 12]], variable=True))

    async def test_index_validation_and_unknown_tail(self):
        stream = dict(codec_type="video", codec_name="h264", start_pts=0, time_base="1/7",
                      nb_frames="2", duration_ts=2)
        key, next_frame = dict(flags="K__", pts=0), dict(flags="___", pts=1)
        data = dict(format={"start_time": "0.000000"}, packets=[key, next_frame], streams=[stream])
        with patch("video_info._read_packets") as probe:
            await self.info("http://example.invalid/clip", 400, INDEX)
            await self.info("/outputs/../exports/" + NAME, 400, INDEX)
            probe.assert_not_called()
            for bad in (
                dict(streams=[dict(stream, start_pts=1)]), dict(streams=[dict(stream, nb_frames="3")]),
                dict(streams=[dict(stream, time_base="1/0")]), dict(streams=[dict(stream, duration_ts=1)]),
                dict(streams=[dict(stream, time_base="1/2000000")]),
                dict(format={"start_time": "1.000000"}), dict(packets=[]), dict(packets=[key, key]),
                dict(packets=[key, {}]), dict(packets=[key, dict(next_frame, flags="_D_")]),
                dict(packets=[key, dict(next_frame, pts=False)]),
                dict(packets=[key, dict(next_frame, pts=-1)]),
                dict(streams=[{k: v for k, v in stream.items() if k != "duration_ts"}]),
                dict(streams=[{k: v for k, v in stream.items() if k != "nb_frames"}]),
            ):
                probe.return_value = json.dumps(dict(data, **bad)).encode()
                await self.info(SVD, 422, INDEX)
            probe.side_effect = TimeoutError
            await self.info(SVD, 504, INDEX)

    async def test_index_frame_limit(self):
        n = 60_000
        packets = [dict(flags="K__", pts=i, duration=1) for i in range(n + 1)]
        data = dict(format={"start_time": "0.000000"}, streams=[dict(
            codec_type="video", codec_name="h264", time_base="1/24", start_pts=0, duration_ts=n + 1)])
        with patch("video_info._read_packets") as probe:
            probe.return_value = json.dumps(dict(data, packets=packets)).encode()
            await self.info(SVD, 422, INDEX)
            data["streams"][0]["duration_ts"] = n
            probe.return_value = json.dumps(dict(data, packets=packets[:-1])).encode()
            result = await self.info(SVD, endpoint=INDEX)
            self.assertEqual(len(result["edges_us"]), n + 1)
            self.assertEqual(result["edges_us"][-1], 2_500_000_000)

    async def test_index_cancellation_and_excess_output_reap_subprocess(self):
        launch = asyncio.create_subprocess_exec
        children = []
        ready = asyncio.Event()

        async def capture(*args, **kwargs):
            children.append(await launch(*args, **kwargs))
            ready.set()
            return children[-1]

        with patch("asyncio.create_subprocess_exec", side_effect=capture), \
                patch("video_info._command") as command:
            command.return_value = [sys.executable, "-c", "import time; time.sleep(15)"]
            task = asyncio.create_task(video_info._read_packets(self.asset))
            await asyncio.wait_for(ready.wait(), 5)
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
            self.assertIsNotNone(children[0].returncode)
            command.return_value = [sys.executable, "-c", "import time; print('x'*65536); time.sleep(15)"]
            with patch("video_info.MAX_INDEX_BYTES", 512):
                await asyncio.wait_for(self.info(SVD, 422, INDEX), 5)
            self.assertIsNotNone(children[1].returncode)
