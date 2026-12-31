"""Exercise real H3 through an isolated Chrome project and timeline."""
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
        source = args.remake or args.reference
        process = await asyncio.create_subprocess_exec(
            "node", str(ROOT / "tests" / "h3-canvas.cjs"), str(source.resolve()) if source else "",
            str(args.frames), args.size, str(args.segments), str(args.end.resolve()) if args.end else "",
            str(args.steps or 0), "crop" if args.crop else "", "light" if args.light else "",
            "split" if args.split else "",
            "resume" if args.resume else "",
            "remake" if args.remake else "",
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
        expected = (args.frames - 1) * args.segments + 1
        if (video["nb_read_frames"] != str(expected) or video["avg_frame_rate"] != "24/1"
                or abs(float(audio["duration"]) - expected/24) > .04
                or f'{video["width"]}x{video["height"]}' != args.size
                or audio["channels"] != 2 or int(audio["nb_read_frames"]) < 1):
            raise RuntimeError("H3 timing or audio not preserved")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--models", action="append", type=Path, required=True)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--reference", type=Path)
    source.add_argument("--remake", type=Path, help="Extract both reference frames from a local video")
    source.add_argument("--text-only", action="store_true", help="Generate a video directly from the H3 prompt")
    parser.add_argument("--frames", type=int, choices=(5, 22, 39, 56), default=22)
    parser.add_argument("--size", choices=("384x224", "384x384", "224x384", "640x384",
                                          "384x640", "512x512", "1280x720"), default="384x384")
    parser.add_argument("--segments", type=int, choices=range(1, 5), default=1)
    parser.add_argument("--end", type=Path, help="Optional local still for the final frame")
    parser.add_argument("--light", action="store_true", help="Bind the optional INT8 video VAE")
    parser.add_argument("--split", action="store_true", help="Insert each segment as a timeline clip")
    parser.add_argument("--resume", action="store_true", help="Cancel after one segment and retry the same node")
    parser.add_argument("--crop", action="store_true", help="Adjust the first frame in the crop editor")
    parser.add_argument("--steps", type=int, choices=range(1, 41), help="Use regular sampling instead of Turbo")
    args = parser.parse_args()
    if args.text_only and (args.crop or args.end):
        parser.error("--crop and --end require --reference")
    if args.remake and args.end:
        parser.error("--remake already supplies the end frame")
    asyncio.run(main(args))
