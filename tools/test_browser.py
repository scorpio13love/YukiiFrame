"""Run isolated Chrome tests. Only --film, --board, --story, --postcard and --trial use local models."""
import argparse
import asyncio
import base64
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import zipfile

from aiohttp import ClientError, ClientSession, ClientTimeout
from aiohttp.test_utils import TestServer
from PIL import Image

BASE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BASE))
from server import create_app  # noqa: E402
from project_bundle import _pack, _read_manifest  # noqa: E402
import projects  # noqa: E402
from render import tools as render_tools  # noqa: E402
from video_engine import VideoEngine  # noqa: E402

CHECKS = ("timeline", "library", "canvas", "control", "jobs", "archives", "transfer",
          "export-history", "branch", "runplan", "background", "pause", "navigator", "shots", "batch", "versions", "receipts", "captions",
          "strips", "mix", "models", "rebind", "sequence", "roughcut", "intake", "cue-fit", "retime",
          "retime-motion", "retime-play", "transitions", "camera", "framing",
          "overlays", "templates", "workarea", "cutaways", "archive-review", "trial", "motion-batch",
          "inference-ui", "gpu-wait", "take-review", "take-stills", "usage-review", "usage-stills", "positions", "fragments",
          "selects", "variable", "source-frames", "join-shots", "media-check", "media-repair", "conform", "group-order",
          "storyboard", "desktop-story", "cue-motion", "rewrite", "branch-switch", "export-compare",
          "export-rates", "viewport", "getting-started", "wiring", "canvas-perf",
          "shot-lens", "node-cards", "result-view", "h3-panel",
          "canvas-tools", "wire-create", "prompt-library", "model-presets",
          "group-fold", "smart-layout", "multi-ref", "result-board",
          "precision", "matrix", "cast", "retouch", "vault", "tracks", "edit-groups", "cast-views", "frame-pair",
          "shot-index", "wipe-review", "cut-review", "shot-link")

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


def verify_reference(output, bundle, expected):
    """The native test fixtures fit under the resizing limit and must match pixel for pixel."""
    with zipfile.ZipFile(bundle) as archive:
        manifest = json.loads(archive.read("project.json"))
        references = {take["id"]: take["params"]["url"]
                      for node in manifest["document"]["nodes"] if node["type"] == "gen"
                      for take in node["versions"] if take.get("params", {}).get("url")}
        if len(references) != expected or len(list(output.glob("*.input.png"))) != expected:
            raise SystemExit("Unexpected number of saved input images")
        for key, url in references.items():
            digest = manifest["files"][url].split(".")[0]
            with (archive.open("media/" + digest) as stream, Image.open(stream) as original,
                  Image.open(output / (key + ".input.png")) as saved):
                if saved.size != original.size or saved.convert("RGB").tobytes() != original.convert("RGB").tobytes():
                    raise SystemExit("The saved input differs from the source image")
    print("Verified", expected, "pixel-identical local references")


def verify_board(output):
    images = [file for file in output.glob("*.png") if not file.name.endswith(".input.png")]
    if len(images) != 4:
        raise SystemExit("Expected four images for the original board and one revision")
    verify_reference(output, output.parent / "revision.yukii.zip", 3)
    movies = []
    for name in ("film", "revision"):
        with zipfile.ZipFile(output.parent / (name + ".yukii.zip")) as archive:
            doc = json.loads(archive.read("project.json"))["document"]
            export, = doc["exports"]
            assert export["sequence"] == doc["timeline"]
        movie = output / "exports" / Path(export["url"]).name
        edit = probe(movie)
        if (edit["codec_name"] != "h264" or edit["r_frame_rate"] != "24/1"
                or (edit["width"], edit["height"]) != (1280, 720)
                or int(edit["nb_read_frames"]) != 96 or abs(float(edit["duration"]) - 4) > .001):
            raise SystemExit("Unexpected two-shot render")
        movies.append(movie)
    verify_second_shot(movies)
    return movies


def verify_second_shot(movies):
    """Compare a frame within each shot, outside the transition."""
    frames = []
    for movie in movies:
        frames.append(subprocess.check_output([
            render_tools()[0], "-v", "error", "-i", str(movie), "-an", "-vf",
            r"select=eq(n\,24)+eq(n\,72),scale=96:54", "-fps_mode", "passthrough",
            "-pix_fmt", "rgb24", "-f", "rawvideo", "-",
        ]))
    size = 96 * 54 * 3
    if not all(len(pair) == 2 * size for pair in frames):
        raise SystemExit("Missing comparison frames")
    differences = [sum(abs(a - b) for a, b in zip(*(pair[i:i + size] for pair in frames))) / size
                   for i in (0, size)]
    if differences[0] > 3 or differences[1] <= differences[0] + 1:
        raise SystemExit(f"Expected the revised second shot only to change, got {differences}")
    print("Verified only the second shot changed at the sampled frames, differences", differences)


def verify_film(output, segments=1, video_size="1024x576", *, postcard=False):
    native = tuple(map(int, video_size.split("x")))
    verify_reference(output, output.parent / "film.yukii.zip", segments + int(postcard))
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


def verify_story(output, bundle, *, original=None, revising=False, fork=False):
    """Verify shot provenance, alignment and exported bytes outside the browser."""
    # The revised archive contains both old references and the new one.
    if not revising:
        verify_reference(output, bundle, 3 if original else 2)
    with zipfile.ZipFile(bundle) as archive:
        if archive.testzip() is not None:
            raise SystemExit("Corrupt storyboard project")
        _, doc, _, files, _ = _read_manifest(archive)
        sequence = doc["timeline"]
        movie, *history = doc["exports"]
        if original:
            previous, = history
            saved = previous["url"]
            if (Path(saved).name != original.name or
                    archive.read("media/" + files[saved].split(".")[0]) != original.read_bytes()):
                raise SystemExit("Original movie missing from the revision")
        elif history:
            raise SystemExit("Unexpected earlier export in the original story")
        if movie["sequence"] != sequence or doc.get("pending"):
            raise SystemExit("Storyboard project contains a stale timeline or pending jobs")
        nodes = {node["id"]: node for node in doc["nodes"]}
        order = doc["groups"][0]["ids"]
        if fork:
            alternate = doc["groups"][1]["ids"]
            if (len(nodes) != 20 or any(nodes[alternate[i]]["shotFamily"] != order[i] for i in (2, 4, 7, 9))
                    or any(len(nodes[order[i]]["versions"]) != 1 for i in (1, 3, 6, 8))
                    or previous["sequence"]["clips"][1]["originNodeId"] != order[9]):
                raise SystemExit("Fork changed the original group or lost its result mapping")
            order = order[:5] + alternate[5:]
        for index, clip in enumerate(sequence["clips"]):
            offset = index * 5
            images = nodes[order[offset + 1]]["versions"]
            videos = nodes[order[offset + 3]]["versions"]
            expected = 2 if original and index == 1 else 1
            if len(images) != expected or len(videos) != expected:
                raise SystemExit("Unexpected number of generations for this shot")
            still, take = images[-1], videos[-1]
            if (take["params"]["url"] != still["url"] or clip["originNodeId"] != order[offset + 4]
                    or clip["url"] != take["url"] or clip["start"] != 0
                    or abs(clip["duration"] * clip.get("speed", 1) - 2) > 1e-6):
                raise SystemExit("Storyboard source or trim changed")
            video = probe(output / Path(take["url"]).name)
            if (video["r_frame_rate"] != "7/1" or int(video["nb_read_frames"]) != 14
                    or (video["width"], video["height"]) != (1024, 576)):
                raise SystemExit("Unexpected SVD shot format")
        path = output / "exports" / Path(movie["url"]).name
        info = probe(path)
        if (len(sequence["clips"]) != 2 or len(sequence["captions"]) != 2
                or info["codec_name"] != "h264" or info["r_frame_rate"] != "24/1"
                or (info["width"], info["height"]) != (1280, 720)
                or int(info["nb_read_frames"]) != 102
                or archive.read("media/" + files[movie["url"]].split(".")[0]) != path.read_bytes()):
            raise SystemExit("Storyboard movie or portable copy mismatch")
    print("Verified both SVD shots, captioned 102-frame export and portable storyboard")
    return path


def verify_trial(output, bundle):
    """Validate the two-second source and edit independently of the browser."""
    def stream(folder, label, size, fps):
        movies = list(folder.glob("*.mp4"))
        if len(movies) != 1:
            raise SystemExit(f"Expected one {label} MP4, found {len(movies)}")
        video = probe(movies[0])
        if (video["codec_name"] != "h264" or video["r_frame_rate"] != f"{fps}/1"
                or (video["width"], video["height"]) != size
                or int(video["nb_read_frames"]) != fps * 2 or abs(float(video["duration"]) - 2) > .001):
            raise SystemExit(f"Unexpected {label} stream: {video}")
        return movies[0]

    shot = stream(output, "trial SVD", (1024, 576), 7)
    movie = stream(output / "exports", "trial export", (1280, 720), 24)
    images = [p for p in output.glob("*.png") if not p.name.endswith(".input.png")]
    if len(images) != 2:
        raise SystemExit("Expected the two trial images")
    with zipfile.ZipFile(bundle) as archive:
        if archive.testzip() is not None:
            raise SystemExit("Corrupt trial project ZIP")
        _, document, _, files, _ = _read_manifest(archive)
        urls = {"/outputs/" + p.name for p in [*images, shot]} | {"/exports/" + movie.name}
        if not urls.issubset(files) or document["timeline"]["clips"][0]["url"] != "/outputs/" + shot.name:
            raise SystemExit("Trial project ZIP is missing a generated image, video, edit or export")
    print("Verified both images, 14-frame SVD, 48-frame trial edit and portable project")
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


async def watch_inference(url, marker):
    """Emit progress for long real-model runs, including time spent waiting for a free GPU."""
    last, next_report = None, 0
    loop = asyncio.get_running_loop()
    async with ClientSession(timeout=ClientTimeout(total=6)) as client:
        while True:
            await asyncio.sleep(2)
            try:
                if marker and marker.exists():
                    url = json.loads(marker.read_text(encoding="utf8"))["url"]
                    marker = None
                async with client.get(url.rstrip("/") + "/api/inference") as response:
                    response.raise_for_status()
                    job = (await response.json())["active"]
            except (OSError, ClientError, asyncio.TimeoutError, ValueError):
                # The service is briefly offline during --restart.
                continue
            if not job:
                last = None
                continue
            key = job["id"], job["stage"]
            if key == last and loop.time() < next_report:
                continue
            last, next_report = key, loop.time() + 30
            detail = f'{job["step"]}/{job["steps"]} steps'
            if wait := job.get("gpu_wait"):
                detail = wait["reason"]
                if wait.get("utilization") is not None:
                    detail += f', GPU {wait["utilization"]}%'
                if wait.get("free_mb") is not None:
                    detail += f', {wait["free_mb"]} MiB free'
            print(f'{job["mode"]} {job["stage"]} ({job["elapsed"]}s, {detail})', flush=True)


def repair_fixture(root):
    """An old backup and two readable but incorrect originals in the disposable test library."""
    previous = root / "previous"
    for name in ("projects", "assets"):
        (previous / name).mkdir(parents=True)
    originals, assets = [], []
    for color in ("crimson", "navy", "limegreen", "purple"):
        data = io.BytesIO()
        Image.new("RGB", (98, 76), color).save(data, "PNG")
        raw = data.getvalue()
        digest = hashlib.sha256(raw).hexdigest()
        originals.append(raw)
        (previous / "assets" / (digest + ".png")).write_bytes(raw)
        assets.append(dict(id=digest, url="/api/assets/" + digest, kind="image",
                           name=color + ".png", size_bytes=len(raw)))
    doc = dict(schema=2, assets=assets, nodes=[], edges=[], groups=[], timeline=None)
    old = projects._save(previous, None, dict(title="Before edits", document=doc))
    archive = root / "previous.yukii.zip"
    with archive.open("xb") as file:
        _pack(file, previous, root / "outputs", old["id"], 1)
    damaged = [originals[3], originals[1] + b"trailing bytes"]
    for item, raw in zip(assets, damaged):
        with (root / "library" / "assets" / (item["id"] + ".png")).open("xb") as file:
            file.write(raw)
    fixture = root / "repair.json"
    fixture.write_text(json.dumps(dict(assets=assets, data=[base64.b64encode(raw).decode() for raw in originals],
                                       archive=archive.name)), encoding="utf8")
    return fixture, damaged


async def run():
    parser = argparse.ArgumentParser(description=__doc__)
    demo = parser.add_mutually_exclusive_group()
    demo.add_argument("--film", action="store_true", help="run only the GPU short-film workflow")
    demo.add_argument("--board", action="store_true", help="export two LCM shots, copy them and revise one shot")
    demo.add_argument("--story", action="store_true", help="turn an SRT script into two LCM and SVD shots, align and export")
    changes = parser.add_mutually_exclusive_group()
    changes.add_argument("--revise", action="store_true", help="with --story, rewrite just shot two and sync the edit")
    changes.add_argument("--fork", action="store_true", help="with --story, fork the group and switch just shot two")
    demo.add_argument("--postcard", action="store_true", help="bind a generated photo to a reusable portrait LCM/SVD template")
    demo.add_argument("--trial", action="store_true", help="run the real three-step local model trial, collect and export")
    parser.add_argument("--background", action="store_true", help="close the page and collect a durable --board or --film run")
    interruption = parser.add_mutually_exclusive_group()
    interruption.add_argument("--restart", action="store_true", help="restart the isolated service during background SVD")
    interruption.add_argument("--pause", action="store_true", help="pause background SVD during segment two and resume in Chrome")
    parser.add_argument("--segments", type=int, choices=range(1, 5), help="generate 1 to 4 consecutive SVD segments")
    parser.add_argument("--takes", action="store_true", help="generate four images and pin a non-latest take before SVD")
    parser.add_argument("--video-size", choices=tuple(FILM_SIZES), help="native SVD size for --film (default: 1024x576)")
    parser.add_argument("--crop", action="store_true", help="set a custom first-frame crop for --film")
    parser.add_argument("--keep-film", action="store_true", help="keep the verified MP4 and project ZIP under .local/")
    parser.add_argument("--models", action="append", type=Path, help="local pipeline root for real generation tests")
    demo.add_argument("--only", nargs="+", choices=CHECKS, help="run named isolated browser checks without models")
    args = parser.parse_args()
    demos = {"board": args.board, "film": args.film, "postcard": args.postcard,
             "trial-real": args.trial, "story-film": args.story}
    real = any(demos.values())
    revise = args.revise or args.fork
    if revise and not args.story:
        parser.error("--revise and --fork require --story")
    if args.background and (not (args.film or args.board) or args.takes or args.crop):
        parser.error("--background requires --board or --film without --takes or --crop")
    if (args.models or args.keep_film) and not real:
        parser.error("--models and --keep-film require --film, --board, --story, --postcard or --trial")
    if (args.takes or args.segments or args.video_size or args.crop) and not args.film:
        parser.error("--takes, --segments, --video-size and --crop require --film")
    segments = args.segments or 1
    if (args.pause or args.restart) and not (args.background and args.film and segments > 1):
        parser.error("--pause and --restart require --film --background and at least two segments")
    video_size = "576x1024" if args.postcard else args.video_size or "1024x576"
    checks = tuple(name for name, enabled in demos.items() if enabled) or tuple(args.only or CHECKS)
    if args.fork:
        checks += ("branch-reopen",)
    node = shutil.which("node")
    if not node:
        raise SystemExit("Node.js is required for browser checks")
    with tempfile.TemporaryDirectory(prefix="yukiiframe-browser-") as directory:
        # Use the same canonical paths as the launcher, including Windows 8.3 TEMP aliases.
        root = Path(directory).resolve()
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
            env["YUKII_PAUSE"] = "1" if args.pause else "0"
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
                env.pop("YUKII_REVISION_BUNDLE", None)
                env["YUKII_FORK"] = "1" if args.fork else "0"
                if args.board or revise:
                    env["YUKII_REVISION_BUNDLE"] = str(root / "revision.yukii.zip")
                if env.get("YUKII_CAPTURE"):
                    (BASE / ".local").mkdir(exist_ok=True)
            else:
                env.pop("YUKII_CAPTURE", None)
            for name in checks:
                print(f"Running {name}.cjs", flush=True)
                if name == "media-repair":
                    fixture, damaged = repair_fixture(root)
                    env["YUKII_TEST_REPAIR"] = str(fixture)
                process = await asyncio.create_subprocess_exec(
                    node, str(BASE / "tests" / f"{name}.cjs"), cwd=BASE, env=env,
                )
                if real:
                    marker = root / "restart.json" if args.restart else None
                    monitor = asyncio.create_task(watch_inference(env["YUKII_URL"], marker))
                try:
                    check = (restart_after_segment(process, server, video, roots, root)
                             if args.restart else process.wait())
                    code = await asyncio.wait_for(check, timeout=800 * segments if real else 150)
                finally:
                    if real:
                        monitor.cancel()
                        await asyncio.gather(monitor, return_exceptions=True)
                    if process.returncode is None:
                        process.kill()
                        await process.wait()
                if code:
                    raise SystemExit(f"{name}.cjs failed ({code})")
                if args.pause and any((root / "library" / "runs").glob("*.rgb")):
                    raise AssertionError("Completed sequence retained its checkpoint")
                if name == "media-repair":
                    backups = (root / "library" / "recovery").glob("*.bak")
                    if sorted(path.read_bytes() for path in backups) != sorted(damaged):
                        raise SystemExit("Original bytes were not preserved before repair")
                    print("Verified both pre-repair backups byte for byte")
        if real:
            output = root / "outputs"
            if args.trial:
                movie = verify_trial(output, root / "film.yukii.zip")
            elif args.board:
                movie, revision = verify_board(output)
            elif args.story:
                movie = verify_story(output, root / "film.yukii.zip", revising=revise)
                if revise:
                    revision = verify_story(output, root / "revision.yukii.zip", original=movie, fork=args.fork)
                    verify_second_shot([movie, revision])
            else:
                movie = verify_film(output, segments, video_size, postcard=args.postcard)
            if args.keep_film:
                (BASE / ".local").mkdir(exist_ok=True)
                dest = Path(tempfile.mkdtemp(prefix="film-", dir=BASE / ".local"))
                shutil.copyfile(movie, dest / "film.mp4")
                shutil.copyfile(root / "film.yukii.zip", dest / "film.yukii.zip")
                if args.board or revise:
                    shutil.copyfile(revision, dest / "revision.mp4")
                    shutil.copyfile(root / "revision.yukii.zip", dest / "revision.yukii.zip")
                print("Kept local film and project in", dest.relative_to(BASE))
        print(f"{len(checks)} browser suites passed")


if __name__ == "__main__":
    asyncio.run(run())
