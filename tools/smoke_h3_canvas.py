"""Exercise real H3 Turbo through an isolated Chrome project and timeline."""
import argparse
import asyncio
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

from aiohttp.test_utils import TestServer

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from render import tools
from server import create_app


async def main(args):
    (ROOT / ".local").mkdir(exist_ok=True)
    root = Path(tempfile.mkdtemp(prefix="h3-canvas-", dir=ROOT / ".local"))
    print(root.name, flush=True)
    app = create_app(args.models, root / "outputs", library=root / "library")
    async with TestServer(app, host="127.0.0.1") as server:
        env = dict(os.environ, YUKII_URL=str(server.make_url("/")).rstrip("/"))
        process = await asyncio.create_subprocess_exec(
            "node", str(ROOT / "tests" / "h3-canvas.cjs"), str(args.reference.resolve()),
            str(args.frames), args.size,
            cwd=root, env=env)
        if await process.wait():
            raise RuntimeError("Chrome check failed")
    _, probe = tools()
    for path in (root / "generated.mp4", root / "export.mp4"):
        streams = json.loads(subprocess.check_output([
            probe, "-v", "error", "-count_frames", "-show_streams", "-of", "json", str(path)]))["streams"]
        video = next(s for s in streams if s["codec_type"] == "video")
        audio = next(s for s in streams if s["codec_type"] == "audio")
        print(path.name, video["width"], video["height"], video["nb_read_frames"], audio["channels"])
        if (video["nb_read_frames"] != str(args.frames) or video["avg_frame_rate"] != "24/1"
                or f'{video["width"]}x{video["height"]}' != args.size
                or audio["channels"] != 2 or int(audio["nb_read_frames"]) < 1):
            raise RuntimeError("H3 timing or audio not preserved")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--models", action="append", type=Path, required=True)
    parser.add_argument("--reference", type=Path, required=True)
    parser.add_argument("--frames", type=int, choices=(5, 22, 39, 56), default=22)
    parser.add_argument("--size", choices=("384x224", "384x384", "224x384"), default="384x384")
    asyncio.run(main(parser.parse_args()))
