"""Bounded local video timing metadata. Never scan the full stream to count frames."""
import asyncio
import json
import math
from pathlib import Path
import re

from aiohttp import web

import projects
import render


MAX_REQUEST = 1024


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


async def _probe(path):
    _, ffprobe = render.tools()
    # Narrow the renderer's whitelist to video containers, excluding even image sequences.
    options = list(render.INPUT_OPTIONS)
    options[options.index("-format_whitelist") + 1] = "mov,matroska,webm"
    raw = await render._process([
        ffprobe, "-v", "error", *options, "-threads", "1", "-select_streams", "V:0",
        "-show_entries", "stream=codec_type,avg_frame_rate,r_frame_rate,nb_frames,duration:format=duration",
        "-of", "json", "-i", str(path),
    ], 10)
    return _metadata(raw)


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
