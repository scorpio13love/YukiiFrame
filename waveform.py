"""Bounded, in-memory waveform previews of local audio assets."""
import asyncio
from collections import OrderedDict
import math
from pathlib import Path
import re

from aiohttp import web

import projects
import render

RATE = 48000
MAX_PEAKS = 2048
MAX_CACHE = 32
MAX_REQUEST = 4096
QUEUE_TIMEOUT = 5


def _range(data):
    if not isinstance(data, dict) or data.keys() != {"url", "start", "duration"}:
        raise ValueError("需要音频素材、入点和时长")
    match = re.fullmatch(r"/api/assets/([0-9a-f]{64})", data["url"]) if isinstance(data["url"], str) else None
    if not match:
        raise ValueError("仅支持素材库中的音频")
    start = render._number(data, "start", 0, 86400)
    # At 4x, ten minutes of timeline audio can span forty minutes of source.
    duration = render._number(data, "duration", .001, 2400)
    return match[1], start, duration


def _source(library, asset_id, start, duration):
    path = projects.asset_path(library, asset_id)
    if not projects.MIME[path.suffix[1:]].startswith("audio/"):
        raise ValueError("仅支持音频素材")
    stat = path.stat()
    return path, (asset_id, stat.st_mtime_ns, stat.st_size, start, duration)


async def _extract(path: Path, start, duration):
    # Keep both channels. Summing to mono before measuring would erase
    # out-of-phase signals. Only one metadata line per bucket leaves FFmpeg.
    samples = round(duration * RATE)
    block = math.ceil(samples / MAX_PEAKS)
    count = math.ceil(samples / block)
    name = "lavfi.astats.Overall.Peak_level"
    filters = (f"aresample={RATE},atrim=end_sample={samples},"
               f"asetnsamples=n={block}:p=1,"
               "astats=metadata=1:reset=1:measure_perchannel=none:measure_overall=Peak_level,"
               f"ametadata=mode=print:key={name}:file=-")
    ffmpeg, _ = render.tools()
    raw = await render._process([
        ffmpeg, "-nostdin", "-v", "error", "-filter_threads", "1", *render.INPUT_OPTIONS,
        "-ss", f"{start:.6f}", "-t", f"{duration:.6f}", "-threads", "1", "-i", str(path),
        "-map", "0:a:0", "-af", filters, "-f", "null", "-"
    ], 45)
    prefix = (name + "=").encode()
    peaks = []
    for line in raw.splitlines():
        if not line.startswith(prefix):
            continue
        db = float(line[len(prefix):])
        peaks.append(round(10 ** (min(0, db) / 20), 5) if math.isfinite(db) else 0)
        if len(peaks) == count:
            break
    if not peaks:
        raise ValueError("此范围没有可读取的音频")
    # Pad a source that ends before the selected range, matching export.
    return peaks + [0] * (count - len(peaks))


def install(app, library):
    cache = OrderedDict()
    lock = asyncio.Lock()
    waiting = 0

    async def waveform(request):
        nonlocal waiting
        try:
            if (request.content_length or 0) > MAX_REQUEST:
                return web.json_response({"error": "波形请求过大"}, status=413)
            # Count decoded bytes too, including chunked and compressed JSON.
            data = await request.clone(client_max_size=MAX_REQUEST + 1).json()
            asset_id, start, duration = _range(data)
            _, key = _source(library, asset_id, start, duration)
            # A long decode must not stall already available previews.
            if key in cache:
                cache.move_to_end(key)
                return web.json_response({"peaks": cache[key]})
            if waiting >= 16:
                return web.json_response({"error": "波形队列已满"}, status=429)
            waiting += 1
            try:
                try:
                    async with asyncio.timeout(QUEUE_TIMEOUT):
                        await lock.acquire()
                except TimeoutError:
                    return web.json_response({"error": "波形队列繁忙，请稍后再试"}, status=503)
                try:
                    transport = request.transport
                    if transport is None or transport.is_closing():
                        return web.Response(status=204)
                    # The file or cache may have changed while queued.
                    path, key = _source(library, asset_id, start, duration)
                    if key not in cache:
                        cache[key] = await _extract(path, start, duration)
                        if len(cache) > MAX_CACHE:
                            cache.popitem(last=False)
                    cache.move_to_end(key)
                    peaks = cache[key]
                finally:
                    lock.release()
            finally:
                waiting -= 1
        except web.HTTPRequestEntityTooLarge:
            return web.json_response({"error": "波形请求过大"}, status=413)
        except FileNotFoundError:
            return web.json_response({"error": "音频不存在"}, status=404)
        except TimeoutError:
            return web.json_response({"error": "提取波形超时"}, status=504)
        except (ValueError, OSError, RecursionError):
            return web.json_response({"error": "无法读取该范围的音频波形"}, status=400)
        return web.json_response({"peaks": peaks})

    app.router.add_post("/api/waveform", waveform)
