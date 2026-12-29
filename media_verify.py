"""Check a resolved local original before trusting its decoded media."""
import asyncio
import hashlib
from pathlib import Path
import stat
import struct
import subprocess
from threading import Event

from PIL import Image, features

import render


TIMEOUT = 120
MAX_PIXELS = 64_000_000
MAX_FRAMES = 4096
MAX_ANIMATED_PIXELS = 500_000_000


def _stamp(path):
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode):
        raise OSError("Not a regular local file")
    return info.st_dev, info.st_ino, info.st_mtime_ns, info.st_ctime_ns, info.st_size


def _matches(path, expected, stop):
    with path.open("rb") as source:
        if expected is None:
            return True
        digest = hashlib.sha256()
        while not stop.is_set():
            block = source.read(1024 * 1024)
            if not block:
                return digest.hexdigest() == expected.lower()
            digest.update(block)
        return False


def _image(path, stop):
    formats = ("JPEG", "PNG", "GIF", "WEBP")
    feature = {".jpg": "jpg", ".png": "zlib", ".webp": "webp"}.get(path.suffix.lower())
    if feature and not features.check(feature):
        return "unsupported"
    try:
        # verify() checks structural data such as PNG CRCs, but does not
        # decode pixels. Reopen and force lazy and animated frames to load.
        with Image.open(path, formats=formats) as image:
            if image.width * image.height > MAX_PIXELS:
                return "unsupported"
            image.verify()
        pixels = 0
        with Image.open(path, formats=formats) as image:
            for i in range(MAX_FRAMES + 1):
                if stop.is_set():
                    return "timeout"
                if i:
                    try:
                        image.seek(i)
                    except EOFError:
                        return "decoded"
                size = image.width * image.height
                pixels += size
                if i >= MAX_FRAMES or size > MAX_PIXELS or pixels > MAX_ANIMATED_PIXELS:
                    return "unsupported"
                image.load()
    except (Image.DecompressionBombError, MemoryError):
        return "unsupported"
    except OSError as exc:
        if exc.errno is not None:
            raise
        return "unsupported" if "decoder" in str(exc) and "not available" in str(exc) else "broken"
    except (ValueError, EOFError, SyntaxError, OverflowError, struct.error, IndexError):
        return "broken"


async def _messages(pipe):
    # Drain even a noisy failing decoder without accumulating its full log.
    buf = bytearray()
    while chunk := await pipe.read(65536):
        buf.extend(chunk)
        del buf[:-32768]
    return bytes(buf).lower()


async def _movie(path, kind):
    try:
        ffmpeg, _ = render.tools()
        options = list(render.INPUT_OPTIONS)
        # In particular, exclude playlists, external protocols and image2.
        options[options.index("-format_whitelist") + 1] = "mov,matroska,webm,mp3,wav,flac,ogg,aac"
        tracks = ("-map", "0:V", "-map", "0:a?") if kind == "video" else ("-map", "0:a")
        proc = await asyncio.create_subprocess_exec(
            ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-nostats", "-progress", "pipe:1",
            "-xerror", "-abort_on", "empty_output_stream", "-err_detect", "explode", "-filter_threads", "1", *options,
            "-max_streams", "32", "-max_pixels", str(MAX_PIXELS), "-threads", "1", "-i", str(path),
            *tracks, "-threads", "1", "-f", "null", "-",
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=render.FLAGS)
    except (ValueError, OSError):
        return "unsupported"
    readers = [asyncio.create_task(_messages(pipe)) for pipe in (proc.stdout, proc.stderr)]
    try:
        progress, errors = await asyncio.gather(*readers)
        code = await proc.wait()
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
    if code or errors:
        if any(message in errors for message in (b"unknown decoder", b"decoder not found", b"no decoder",
                b"unsupported codec", b"not currently supported", b"not implemented", b"unknown encoder",
                b"encoder not found", b"unrecognized option", b"option not found", b"unknown option",
                b"cannot allocate memory", b"max_pixels", b"max_streams", b"exceeds specified max",
                b"maximum number of streams", b"exceeds max", b"error setting option abort_on",
                b"error loading shared libraries")) or (code and not errors):
            return "unsupported"
        if b"permission denied" in errors or b"input/output error" in errors:
            raise OSError("Unable to read local media")
        return "broken"
    # empty_output_stream checks every mapped track, including audio-only
    # inputs for which FFmpeg does not report a video frame counter.
    fields = dict(line.split(b"=", 1) for line in progress.splitlines() if b"=" in line)
    if fields.get(b"progress") != b"end":
        return "broken"
    if kind == "video":
        frames = fields.get(b"frame", b"").strip()
        if not frames.isdigit() or not frames.lstrip(b"0"):
            return "broken"
    return "decoded"


async def verify(path: Path, kind: str, digest: str | None) -> str:
    """Compare a known SHA-256 first, then decode through EOF without rendering."""
    if kind not in ("image", "video", "audio"):
        return "unsupported"
    path = path.absolute()
    before = await asyncio.to_thread(_stamp, path)
    stop = Event()
    try:
        async with asyncio.timeout(TIMEOUT):
            if not before[-1]:
                result = "changed" if digest is not None else "broken"
            elif not await asyncio.to_thread(_matches, path, digest, stop):
                result = "changed"
            elif kind == "image":
                result = await asyncio.to_thread(_image, path, stop)
            else:
                result = await _movie(path, kind)
    except TimeoutError:
        result = "timeout"
    finally:
        stop.set()
    if await asyncio.to_thread(_stamp, path) != before:
        raise OSError("Original changed during verification")
    return "verified" if result == "decoded" and digest is not None else result
