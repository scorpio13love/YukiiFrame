"""Run isolated Chrome tests. Only --film, --board and --postcard use real local models."""
import argparse
import asyncio
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

from aiohttp.test_utils import TestServer

BASE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BASE))
from server import create_app  # noqa: E402
from render import tools as render_tools  # noqa: E402
from video_engine import VideoEngine  # noqa: E402

CHECKS = ("timeline", "library", "canvas", "control", "jobs", "archives", "transfer",
          "export-history", "branch", "runplan", "background", "navigator", "shots", "batch", "versions", "receipts", "captions",
          "strips", "mix", "models", "rebind", "sequence", "roughcut", "intake", "transitions", "camera", "framing",
          "overlays", "templates", "workarea", "cutaways", "archive-review")

# Native SVD dimensions and matching presets available in the editor.
FILM_SIZES = {"1024x576": (1280, 720), "576x1024": (720, 1280), "768x768": (1080, 1080)}


def probe(path):
    raw = subprocess.check_output([
        render_tools()[1], "-v", "error", "-select_streams", "v:0",
        "-count_frames", "-show_entries",
        "stream=codec_name,width,height,r_frame_rate,nb_read_frames,duration",
        "-of", "json", str(path)
    ])
    return json.loads(raw)["streams"][0]


def verify_board(output):
    images = [file for file in output.glob("*.png") if not file.name.endswith(".input.png")]
    references = [file.read_bytes() for file in output.glob("*.input.png")]
    if len(images) != 3 or len(references) != 2 or references[0] != references[1]:
        raise SystemExit("Expected three images with a shared input for both child shots")
    movie, = (output / "exports").glob("*.mp4")
    edit = probe(movie)
    if (edit["codec_name"] != "h264" or edit["r_frame_rate"] != "24/1"
            or (edit["width"], edit["height"]) != (1280, 720)
            or int(edit["nb_read_frames"]) != 96 or abs(float(edit["duration"]) - 4) > .001):
        raise SystemExit("Unexpected two-shot render")
    print("Verified shared image inputs and two-shot H.264 timeline", edit)
    return movie


def verify_film(output, segments=1, video_size="1024x576"):
    native = tuple(map(int, video_size.split("x")))
    clips = sorted((probe(file) for file in output.glob("*.mp4")),
                   key=lambda item: int(item["nb_read_frames"]))
    movie, = (output / "exports").glob("*.mp4")
    if len(clips) != segments:
        raise SystemExit("Missing cumulative video versions")
    for index, clip in enumerate(clips):
        frames = 14 + index * 13
        if (clip["codec_name"] != "h264" or clip["r_frame_rate"] != "5/1"
                or (clip["width"], clip["height"]) != native
                or int(clip["nb_read_frames"]) != frames or abs(float(clip["duration"]) - frames / 5) > .001):
            raise SystemExit("SVD output does not match requested frame rate and dimensions")
    edit = probe(movie)
    duration = 1 + (14 + (segments - 1) * 13) / 5
    if (edit["codec_name"] != "h264" or edit["r_frame_rate"] != "24/1"
            or (edit["width"], edit["height"]) != FILM_SIZES[video_size]
            or abs(float(edit["duration"]) - duration) > .05
            or int(edit["nb_read_frames"]) != round(24 * duration)):
        raise SystemExit("Unexpected timeline render format or duration")
    print("Verified SVD and timeline H.264 streams", clips, edit)
    return movie


async def restart_after_segment(process, server, video, roots, root):
    """Recreate the entire service and video engine after publishing segment one."""
    while process.returncode is None:
        first = next((p for p in (root / "outputs").glob("*.mp4") if p.with_suffix(".json").is_file()), None)
        if first:
            break
        await asyncio.sleep(.1)
    else:
        return process.returncode
    await server.close()
    await asyncio.to_thread(video.unload)
    if len(list((root / "library" / "runs").glob("*.rgb"))) != 1:
        raise AssertionError("Expected one uncompressed segment checkpoint")
    app = create_app(roots, root / "outputs", library=root / "library")
    async with TestServer(app, host="127.0.0.1") as fresh:
        marker = root / "restart.tmp"
        marker.write_text(json.dumps({"url": str(fresh.make_url("/")), "first": first.stem}), encoding="utf8")
        marker.rename(root / "restart.json")
        code = await process.wait()
        if not code and any((root / "library" / "runs").glob("*.rgb")):
            raise AssertionError("Completed sequence retained its checkpoint")
        return code


async def run():
    parser = argparse.ArgumentParser(description=__doc__)
    demo = parser.add_mutually_exclusive_group()
    demo.add_argument("--film", action="store_true", help="run only the GPU short-film workflow")
    demo.add_argument("--board", action="store_true", help="run a shared reference and two LCM shots through export")
    demo.add_argument("--postcard", action="store_true", help="bind a generated photo to a reusable portrait LCM/SVD template")
    parser.add_argument("--background", action="store_true", help="close the page and collect a durable --board or --film run")
    parser.add_argument("--restart", action="store_true", help="restart the isolated service during background SVD")
    parser.add_argument("--segments", type=int, choices=range(1, 5), help="generate 1 to 4 consecutive SVD segments")
    parser.add_argument("--takes", action="store_true", help="generate four images and pin a non-latest take before SVD")
    parser.add_argument("--video-size", choices=tuple(FILM_SIZES), help="native SVD size for --film (default: 1024x576)")
    parser.add_argument("--crop", action="store_true", help="set a custom first-frame crop for --film")
    parser.add_argument("--keep-film", action="store_true", help="keep the verified MP4 and project ZIP under .local/")
    parser.add_argument("--models", action="append", type=Path, help="local pipeline root for real generation tests")
    args = parser.parse_args()
    real = args.film or args.board or args.postcard
    if args.background and (not (args.film or args.board) or args.takes or args.crop):
        parser.error("--background requires --board or --film without --takes or --crop")
    if (args.models or args.keep_film) and not real:
        parser.error("--models and --keep-film require --film, --board or --postcard")
    if (args.takes or args.segments or args.video_size or args.crop) and not args.film:
        parser.error("--takes, --segments, --video-size and --crop require --film")
    segments = args.segments or 1
    if args.restart and not (args.background and args.film and segments > 1):
        parser.error("--restart requires --film --background and at least two segments")
    video_size = "576x1024" if args.postcard else args.video_size or "1024x576"
    checks = ("board",) if args.board else ("film",) if args.film else ("postcard",) if args.postcard else CHECKS
    node = shutil.which("node")
    if not node:
        raise SystemExit("Node.js is required for browser checks")
    with tempfile.TemporaryDirectory(prefix="yukiiframe-browser-") as directory:
        root = Path(directory)
        # Never reuse a live studio's projects, generated files or job queue.
        roots = (args.models or [BASE / "models"]) if real else []
        os.environ["HF_HUB_OFFLINE"] = "1"
        video = VideoEngine()
        app = create_app(roots, root / "outputs", library=root / "library", video=video)
        async with TestServer(app, host="127.0.0.1") as server:
            env = dict(os.environ, YUKII_URL=str(server.make_url("/")).rstrip("/"))
            env["YUKII_FFMPEG"] = render_tools()[0]
            env["YUKII_PYTHON"] = sys.executable
            env["YUKII_RESTART"] = str(root / "restart.json") if args.restart else ""
            if args.film:
                env["YUKII_MOTION"] = "1"
                env["YUKII_SEGMENTS"] = str(segments)
                env["YUKII_TAKES"] = "1" if args.takes else "0"
                env["YUKII_VIDEO_SIZE"] = video_size
                env["YUKII_EDIT_SIZE"] = "x".join(map(str, FILM_SIZES[video_size]))
                env["YUKII_CROP"] = "1" if args.crop else "0"
            if real:
                env["YUKII_BACKGROUND"] = "1" if args.background else "0"
                env["YUKII_FILM_BUNDLE"] = str(root / "film.yukii.zip")
                if env.get("YUKII_CAPTURE"):
                    (BASE / ".local").mkdir(exist_ok=True)
            else:
                env.pop("YUKII_CAPTURE", None)
            for name in checks:
                print(f"Running {name}.cjs", flush=True)
                process = await asyncio.create_subprocess_exec(
                    node, str(BASE / "tests" / f"{name}.cjs"), cwd=BASE, env=env,
                )
                try:
                    check = (restart_after_segment(process, server, video, roots, root)
                             if args.restart else process.wait())
                    code = await asyncio.wait_for(check, timeout=800 * segments if real else 150)
                finally:
                    if process.returncode is None:
                        process.kill()
                        await process.wait()
                if code:
                    raise SystemExit(f"{name}.cjs failed ({code})")
        if real:
            output = root / "outputs"
            movie = verify_board(output) if args.board else verify_film(output, segments, video_size)
            if args.keep_film:
                (BASE / ".local").mkdir(exist_ok=True)
                dest = Path(tempfile.mkdtemp(prefix="film-", dir=BASE / ".local"))
                shutil.copyfile(movie, dest / "film.mp4")
                shutil.copyfile(root / "film.yukii.zip", dest / "film.yukii.zip")
                print("Kept local film and project in", dest.relative_to(BASE))
        print(f"{len(checks)} browser suites passed")


if __name__ == "__main__":
    asyncio.run(run())
