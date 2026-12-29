"""Bounded local video timing. Only explicit index requests read packet timestamps."""
import asyncio
import json
import math
from pathlib import Path
import re

from aiohttp import web

import projects
import render


MAX_REQUEST = 1024
MAX_FRAMES = 60_000
MAX_INDEX_BYTES = 8 * 1024 * 1024


def _one_field(pairs):
    if len(pairs) != 1:
        raise ValueError
    return dict(pairs)


def _source(data, library, output):
    if not isinstance(data, dict) or data.keys() != {"url"} or not isinstance(data["url"], str):
        raise ValueError
    url = data["url"]
    if match := projects._EXPORT_URL.fullmatch(url):
        path = projects._directory(output, "exports") / match[1]
    else:
        path = render._source(url, library, output)
    if not projects.MIME.get(path.suffix[1:], "").startswith("video/"):
        raise ValueError
    if path.is_symlink() or not path.is_file() or path.resolve() != path.absolute():
        raise FileNotFoundError
    return path.absolute()


def _positive(value):
    if type(value) not in (int, float, str):
        return None
    try:
        number = float(value)
    except (OverflowError, ValueError):
        return None
    return number if math.isfinite(number) and number > 0 else None


def _rate(value):
    if isinstance(value, str) and (match := re.fullmatch(r"([0-9]{1,12})/([0-9]{1,12})", value)):
        n, d = map(int, match.groups())
        return n / d if n and d else None
    return _positive(value)


def _metadata(raw):
    info = json.loads(raw)
    streams = info.get("streams") if isinstance(info, dict) else None
    if not isinstance(streams, list) or not streams or not isinstance(streams[0], dict):
        raise ValueError
    stream = streams[0]
    if stream.get("codec_type") != "video":
        raise ValueError
    fps = _rate(stream.get("avg_frame_rate")) or _rate(stream.get("r_frame_rate"))
    duration = _positive(stream.get("duration"))
    if duration is None and isinstance(info.get("format"), dict):
        duration = _positive(info["format"].get("duration"))
    if fps is None or duration is None:
        raise ValueError
    count = stream.get("nb_frames")
    # Some containers omit the count. Rounding fps * duration would mislabel VFR video.
    frames = int(count) if re.fullmatch(r"[1-9][0-9]{0,14}", str(count)) else None
    return dict(fps=fps, duration=duration, frames=frames)


def _command():
    _, ffprobe = render.tools()
    # Narrow the renderer's whitelist to video containers, excluding even image sequences.
    options = list(render.INPUT_OPTIONS)
    options[options.index("-format_whitelist") + 1] = "mov,matroska,webm"
    return [ffprobe, "-v", "error", *options, "-threads", "1", "-select_streams", "V:0"]


async def _probe(path):
    raw = await render._process([
        *_command(),
        "-show_entries", "stream=codec_type,avg_frame_rate,r_frame_rate,nb_frames,duration:format=duration",
        "-of", "json", "-i", str(path),
    ], 10)
    return _metadata(raw)


def _ticks(value):
    if type(value) is int and 0 <= value < 2**63:
        return value
    raise ValueError


def _index(raw):
    info = json.loads(raw)
    if not isinstance(info, dict):
        raise ValueError
    streams, packets, container = (info.get(key) for key in ("streams", "packets", "format"))
    if (not isinstance(streams, list) or len(streams) != 1 or not isinstance(streams[0], dict)
            or not isinstance(packets, list) or not 1 <= len(packets) <= MAX_FRAMES
            or not isinstance(container, dict) or container.get("start_time") != "0.000000"):
        raise ValueError
    stream = streams[0]
    if (stream.get("codec_type") != "video" or _ticks(stream.get("start_pts")) != 0
            or stream.get("codec_name") not in ("h264", "hevc", "vp8", "vp9", "av1", "prores", "mpeg4")):
        raise ValueError
    count = stream.get("nb_frames")
    if count is not None and str(count) != str(len(packets)):
        raise ValueError
    base = re.fullmatch(r"([1-9][0-9]{0,9})/([1-9][0-9]{0,9})", str(stream.get("time_base")))
    if not base:
        raise ValueError
    num, den = map(int, base.groups())
    # Decode order is not display order for B frames. A discarded preroll or
    # damaged packet breaks the one-visible-frame-per-packet assumption.
    times = {}
    for packet in packets:
        if not isinstance(packet, dict) or not re.fullmatch(r"[K_]+", str(packet.get("flags"))):
            raise ValueError
        pts = _ticks(packet.get("pts"))
        if pts in times:
            raise ValueError
        times[pts] = packet
    if 0 not in times or "K" not in times[0]["flags"]:
        raise ValueError
    starts = sorted(times)
    last = starts[-1]
    if "duration_ts" in stream:
        end = _ticks(stream["duration_ts"])
        if count is None and last + _ticks(times[last].get("duration")) != end:
            raise ValueError
    else:
        # Matroska/WebM often lack both duration_ts and nb_frames. A final
        # packet duration alone cannot distinguish EOF from truncated input.
        length = _ticks(times[last].get("duration"))
        duration = _positive(container.get("duration"))
        end = last + length
        if duration is None or abs(duration * den - end * num) > num:
            raise ValueError
    starts.append(end)
    # Calculate each absolute boundary once. Rounding an adjacent duration
    # repeatedly would drift at 7 fps and most broadcast frame rates.
    edges = [(t * num * 1_000_000 + den - 1) // den for t in starts]
    if edges[-1] > 2**53 - 1 or any(a >= b for a, b in zip(edges, edges[1:])):
        raise ValueError
    variable = any(b - a != starts[1] for a, b in zip(starts, starts[1:]))
    return dict(edges_us=edges, variable=variable)


async def _read_packets(path):
    # Cap both the packet count and the actual pipe data. Even an exit code
    # of zero can accompany demux errors and a partial packet list.
    proc = await asyncio.create_subprocess_exec(
        *_command(), "-read_intervals", f"%+#{MAX_FRAMES + 1}", "-show_entries",
        "packet=pts,duration,flags:packet_side_data=:stream=codec_type,codec_name,time_base,"
        "start_pts,duration_ts,nb_frames:format=start_time,duration",
        "-of", "json=compact=1", "-i", str(path), stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE, creationflags=render.FLAGS)

    async def read(pipe, limit):
        buf = bytearray()
        while chunk := await pipe.read(65536):
            if len(buf) + len(chunk) > limit:
                raise ValueError
            buf.extend(chunk)
        return buf

    readers = [asyncio.create_task(read(proc.stdout, MAX_INDEX_BYTES)),
               asyncio.create_task(read(proc.stderr, 0))]
    try:
        async with asyncio.timeout(20):
            raw, _ = await asyncio.gather(*readers)
            if await proc.wait():
                raise ValueError
            return raw
    finally:
        if proc.returncode is None:
            try:
                proc.kill()
            except ProcessLookupError:
                pass
        for task in readers:
            task.cancel()
        await asyncio.gather(*readers, return_exceptions=True)
        await proc.communicate()


def install(app, library: Path, output: Path):
    slots = asyncio.Semaphore(2)

    async def video_info(request):
        try:
            if (request.content_length or 0) > MAX_REQUEST:
                raise web.HTTPRequestEntityTooLarge(max_size=MAX_REQUEST, actual_size=request.content_length)
            body = await request.clone(client_max_size=MAX_REQUEST + 1).read()
            data = json.loads(body, object_pairs_hook=_one_field)
            if slots.locked():
                return web.json_response({"error": "视频信息读取繁忙，请稍后再试"}, status=429)
            async with slots:
                path = _source(data, library, output)
                if request.path == "/api/video-index":
                    try:
                        raw = await _read_packets(path)
                        return web.json_response(await asyncio.to_thread(_index, raw))
                    except (ValueError, RecursionError):
                        return web.json_response({"error": "无法确认完整的视频帧时间"}, status=422)
                return web.json_response(await _probe(path))
        except web.HTTPRequestEntityTooLarge:
            return web.json_response({"error": "视频信息请求过大"}, status=413)
        except FileNotFoundError:
            return web.json_response({"error": "本机视频不可用"}, status=404)
        except TimeoutError:
            return web.json_response({"error": "视频信息读取超时"}, status=504)
        except (ValueError, OSError, RecursionError):
            return web.json_response({"error": "无法读取本机视频信息"}, status=400)

    app.router.add_post("/api/video-info", video_info)
    app.router.add_post("/api/video-index", video_info)
