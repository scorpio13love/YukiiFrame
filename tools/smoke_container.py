#!/usr/bin/env python3
"""Check a running YukiiFrame Linux container after it becomes healthy.

Run from the repository root in a POSIX shell
    docker compose exec -T yukiiframe python - < tools/smoke_container.py

Or in PowerShell
    Get-Content -Raw tools/smoke_container.py | docker compose exec -T yukiiframe python -

Only the Python standard library and the container's FFmpeg tools are needed.
No model inference or project edits. Exit 0 on success, 1 on the first failure.
"""

import http.client
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile


class CheckFailed(Exception):
    """Messages here are fixed descriptions, never server or subprocess output."""


def require(condition, description):
    if not condition:
        raise CheckFailed(description)


def check_user():
    require(sys.platform == "linux", "run this inside the Linux container")
    require(os.geteuid() != 0, "expected an unprivileged process")


def check_writable(directory):
    # No project filenames or persistent fixtures, even if a check fails.
    with tempfile.TemporaryFile(dir=directory) as stream:
        stream.write(b"ok")
        stream.flush()
        stream.seek(0)
        require(stream.read() == b"ok", "temporary file readback failed")


def check_models():
    target = "/app/models"
    found = False
    with open("/proc/self/mountinfo", encoding="utf-8", errors="replace") as mounts:
        for entry in mounts:
            # Fields 5 and 6 are the mount point and per-mount options. The
            # backing filesystem may itself be writable for a read-only bind.
            destination, options = entry.split()[4:6]
            if destination == target or destination.startswith(target + "/"):
                found |= destination == target
                require("ro" in options.split(","), "model mount is writable")
    require(found, "missing model bind mount")
    require(os.path.isdir(target) and os.access(target, os.R_OK | os.X_OK),
            "model directory is not readable")


def run_tool(*args):
    return subprocess.run(args, check=True, timeout=30, stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL).stdout


def check_media():
    with tempfile.TemporaryDirectory(dir="/tmp") as scratch:
        movie = str(Path(scratch) / "sample.mp4")
        run_tool(
            "ffmpeg", "-nostdin", "-v", "error",
            "-f", "lavfi", "-i", "color=c=blue:s=96x64:r=12:d=1",
            "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo:d=1",
            "-c:v", "libx264", "-threads:v", "1", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-t", "1", "-movflags", "+faststart", movie,
        )
        info = json.loads(run_tool(
            "ffprobe", "-v", "error", "-count_frames", "-show_entries",
            "stream=codec_type,codec_name,width,height,nb_read_frames,channels,sample_rate:format=duration",
            "-of", "json", movie,
        ))
    streams = {s["codec_type"]: s for s in info["streams"]}
    video, audio = streams.get("video", {}), streams.get("audio", {})
    require(video.get("codec_name") == "h264" and video.get("width") == 96
            and video.get("height") == 64 and int(video["nb_read_frames"]) == 12,
            "unexpected H.264 video stream")
    require(audio.get("codec_name") == "aac" and audio.get("channels") == 2
            and int(audio["sample_rate"]) == 48000 and int(audio["nb_read_frames"]) > 0,
            "unexpected AAC audio stream")
    require(abs(float(info["format"]["duration"]) - 1) < .05, "unexpected MP4 duration")


def get(path, *types):
    # Direct loopback requests only. Do not follow redirects or use host proxies.
    conn = http.client.HTTPConnection("127.0.0.1", 7821, timeout=30)
    try:
        conn.request("GET", path)
        response = conn.getresponse()
        require(response.status == 200, "HTTP request failed for " + path)
        require(response.getheader("X-YukiiFrame") == "1", "unexpected service")
        require(response.headers.get_content_type() in types, "unexpected MIME type for " + path)
        return response.read()
    finally:
        conn.close()


def check_health():
    data = json.loads(get("/api/health", "application/json"))
    require(data.get("service") == "YukiiFrame" and data.get("status") == "ok",
            "service did not report ready")


def check_static():
    assets = {
        "html": ("index",),
        "css": ("studio", "library", "timeline", "navigator", "versions", "strips", "models", "roughcut"),
        "js": ("studio", "graph", "layout", "workspace", "timeline", "library", "transfer",
               "navigator", "versions", "captions", "strips", "models", "roughcut", "imports", "transitions"),
    }
    types = {"html": ("text/html",), "css": ("text/css",),
             "js": ("text/javascript", "application/javascript")}
    for extension, names in assets.items():
        for name in names:
            filename = f"{name}.{extension}"
            path = "/" if filename == "index.html" else "/" + filename
            body = get(path, *types[extension])
            require(body and body == (Path("/app/web") / filename).read_bytes(),
                    "unexpected content for " + path)


def check_api():
    for key in ("projects", "jobs", "models"):
        data = json.loads(get("/api/" + key, "application/json"))
        require(isinstance(data.get(key), list), "unexpected response for " + key)
    device = json.loads(get("/api/device", "application/json"))
    require(isinstance(device.get("loaded"), list) and isinstance(device.get("gpu"), dict),
            "missing model residency or device status")


def main():
    checks = (
        ("non-root user", check_user),
        ("read-only models", check_models),
        ("writable library", lambda: check_writable("/app/.local/library")),
        ("writable outputs", lambda: check_writable("/app/outputs")),
        ("FFmpeg H.264/AAC", check_media),
        ("health", check_health),
        ("static assets", check_static),
        ("read-only API requests", check_api),
    )
    for label, check in checks:
        try:
            check()
        except Exception as error:
            # Never echo file paths, user data, ffmpeg logs or HTTP payloads.
            reason = str(error) if isinstance(error, CheckFailed) else type(error).__name__
            print(f"FAIL {label} ({reason})", file=sys.stderr)
            return 1
        print(f"PASS {label}", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
