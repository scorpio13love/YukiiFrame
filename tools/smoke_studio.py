#!/usr/bin/env python3
"""Exercise the editor, local CPU pipelines and exporter together in an empty library.

Run python tools/smoke_studio.py [--story [--revise | --fork]] [--keep-film] from the source tree. Requires
the inference dependencies, FFmpeg/FFprobe, Node.js, Playwright and Chrome.
Only temporary random weights are used. Outputs are noise, not quality samples.
"""
import argparse
import asyncio
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
from unittest.mock import patch
import uuid
import warnings
import zipfile

BASE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BASE))
import smoke_inference
import smoke_video
from smoke_video import require


def canvas(still_model, video_model):
    doc = dict(schema=2, nodes=[], edges=[], groups=[], assets=[], timeline=None, pending={})

    def edge(source, target, port):
        doc["edges"].append({"id": uuid.uuid4().hex, "from": source, "to": target, "port": port})

    previous = None
    for index in range(3):
        key, result = str(uuid.uuid4()), str(uuid.uuid4())
        y = index * 480
        gen = dict(id=key, type="gen", model=still_model, seed=41+index, steps=2,
                   size="256x256", strength=.75, versions=[], x=360, y=y)
        if index == 2:
            gen.update(model=video_model, video=True, segments=2, fps=7)
        else:
            text = str(uuid.uuid4())
            doc["nodes"].append(dict(id=text, type="text", prompt="a b" if not index else "b a", x=0, y=y))
            edge(text, key, "text")
        if previous:
            edge(previous, key, "image")
        doc["nodes"].extend([gen, dict(id=result, type="result", pinned=None, x=760, y=y)])
        edge(key, result, "result")
        previous = result
    return doc


class StoryCPU(smoke_video.TinyCPU):
    """Each script row starts a new SVD sequence with its own generated input."""
    def generate(self, **kwargs):
        self.calls.clear()  # The normal adapter verifies continuity *within* one shot.
        return super().generate(**kwargs)


async def browser(root, node, adapter, story=False, revise=False, fork=False):
    from aiohttp.test_utils import TestClient, TestServer
    import server
    import video_engine

    # Limit this test adapter to the temporary CPU models. The live server
    # continues to require CUDA for trained SVD weights.
    class CpuStudio(server.Studio):
        def catalog(self, items):
            require(len(items) == 2 and all(m["ready"] for m in items), "unexpected model inventory")
            self.models = {m["id"]: m for m in items}
            self.policy["gpu_guard"] = False

        def runtime_model(self, model):
            return model

    def wait_for_pause(seed, index, progress):
        if seed != 44 or index != 0:
            return
        # Stop only on the first attempt. The actual UI must signal the
        # worker through the ordinary pause endpoint before we can proceed.
        adapter.on_step = None
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            progress.check_cancel()
            time.sleep(.02)
        raise TimeoutError("browser did not interrupt the second segment")

    if not story:
        adapter.on_step = wait_for_pause
    roots = [root / "tiny", adapter.loaded_path]
    with patch.object(server, "Studio", CpuStudio):
        app = server.create_app(roots, root / "outputs", library=root / "library", video=adapter)
    device = dict(name="CPU · Offline", total_mb=0, free_mb=0)
    with patch.object(server, "gpu_info", return_value=device), patch.object(video_engine, "SIZE", smoke_video.SIZE):
        async with TestClient(TestServer(app, host="127.0.0.1")) as api:
            inventory = await (await api.get("/api/models")).json()
            ids = {m["kind"]: m["id"] for m in inventory["models"]}
            doc = (dict(schema=2, nodes=[], edges=[], groups=[], assets=[], timeline=None, pending={})
                   if story else canvas(ids["SD"], ids["SVD"]))
            response = await api.post("/api/projects", json=dict(title="CPU 试片", document=doc))
            require(response.status == 201, await response.text())
            project = await response.json()
            env = dict(os.environ, YUKII_URL=str(api.make_url("/")).rstrip("/"), YUKII_PROJECT=project["id"],
                       YUKII_CAPTURE=str(root), YUKII_FILM_BUNDLE=str(root / "film.yukii.zip"),
                       YUKII_CPU_REVISE="1" if revise else "0", YUKII_CPU_FORK="1" if fork else "0")
            script = "story-cpu.cjs" if story else "studio-cpu.cjs"
            process = await asyncio.create_subprocess_exec(node, str(BASE / "tests" / script),
                                                           cwd=BASE, env=env)
            try:
                require(await asyncio.wait_for(process.wait(), 480 if revise else 240) == 0, "browser check failed")
            finally:
                if process.returncode is None:
                    process.kill()
                    await process.wait()
            jobs = (await (await api.get("/api/jobs")).json())["jobs"]
            if story:
                seeds = (41, 42, 42) if revise else (41, 42)
                require(all(j["status"] == "done" for j in jobs), "failed storyboard generation")
                require(sorted((j["mode"], j["seed"]) for j in jobs) ==
                        [(mode, seed) for mode in ("img2vid", "txt2img") for seed in seeds],
                        "unexpected storyboard jobs")
                return
            require(sorted(j["status"] for j in jobs) == ["cancelled"] + ["done"] * 4,
                    "expected just one interrupted attempt and four finished versions")
            require(next(j for j in jobs if j["status"] == "cancelled")["segment_seed"] == 44,
                    "wrong segment interrupted")
            require([seed for seed, _ in adapter.calls] == [43, 44], "unexpected completed segment seeds")
            require(not any((root / "library" / "runs").glob("*.rgb")), "unused RGB checkpoint")


def fork_shots(doc):
    """Follow group membership, not node array order or a shared version ID."""
    nodes = {n["id"]: n for n in doc["nodes"]}
    base, branch = ([nodes[key] for key in group["ids"]] for group in doc["groups"])
    require(len(base) == len(branch) == 10 and len(nodes) == 20, "missing fork nodes")
    for i in (2, 4, 7, 9):
        require(branch[i]["shotFamily"] == base[i]["id"], "fork lost its shot family")
    for i in (1, 3, 6, 8):
        require(len(base[i]["versions"]) == 1 and len(branch[i]["versions"]) == (1 if i < 5 else 2)
                and branch[i]["versions"][0] == base[i]["versions"][0], "incorrect fork history")
    for export, second in zip(doc["exports"], (branch, base), strict=True):
        clips = export["sequence"]["clips"]
        require([c["originNodeId"] for c in clips] == [base[4]["id"], second[9]["id"]],
                "wrong group on the first or second shot")
    return [base[3], branch[8]]


async def verify_import(root, movie, original=None, fork=False):
    """An empty, editor-only deployment must play the bundle without the test models."""
    from aiohttp.test_utils import TestClient, TestServer
    from server import create_app

    with patch.dict(os.environ, YUKII_RUNTIME="editor"):
        label = "revision" if original else "film"
        app = create_app([], root / (label + "-output"), library=root / (label + "-library"))
        async with TestClient(TestServer(app, host="127.0.0.1")) as api:
            response = await api.post("/api/bundles", data=(root / (label + ".yukii.zip")).read_bytes(),
                                      headers={"Content-Type": "application/zip"})
            require(response.status == 201, await response.text())
            doc = (await response.json())["document"]
            require(doc["exports"][0]["sequence"] == doc["timeline"], "import lost the export link")
            generators = fork_shots(doc) if fork else doc["nodes"]
            shots = [n["versions"] for n in generators if n["type"] == "gen" and n.get("video")]
            if original:
                require([len(s) for s in shots] == [1, 2], "missing revised take on import")
            movies = [movie, original] if original else [movie]
            for export, path in zip(doc["exports"], movies, strict=True):
                require(await (await api.get(export["url"])).read() == path.read_bytes(), "changed movie on import")
                for clip, versions in zip(export["sequence"]["clips"], shots, strict=True):
                    take = versions[0 if path == original else -1]
                    source = root / "outputs" / (take["id"] + ".mp4")
                    require(clip["assetId"] == take["id"] and clip["url"] == take["url"] and
                            clip["url"].startswith("/api/assets/") and
                            await (await api.get(clip["url"])).read() == source.read_bytes(), "changed take on import")
    print(f"PASS {label} archive imported into empty editor, identical source clips and exports")


def verify_captions(movie):
    """Check the rendered SRT boundaries, including the silent gap around the cut."""
    import render

    # The tiny pipeline's two deterministic source clips are midtone noise.
    # Look for white subtitle strokes without depending on one system font.
    strip = 640 * 140
    raw = subprocess.check_output([
        render.tools()[0], "-v", "error", *render.INPUT_OPTIONS, "-i", str(movie),
        "-an", "-vf", "crop=640:140:320:564", "-pix_fmt", "gray", "-f", "rawvideo", "-",
    ], timeout=30, creationflags=render.FLAGS)
    require(len(raw) == 96 * strip, "incomplete caption frame decode")
    bright = bytes(int(level >= 240) for level in range(256))
    for index in range(96):
        visible = raw[index * strip:(index + 1) * strip].translate(bright).count(1) > 500
        require(visible == (6 <= index < 42 or 54 <= index < 90), f"subtitle mismatch at frame {index}")
    print("PASS rendered subtitle pixels on frames [6,42) and [54,90)")


def verify(root, story=False, *, revising=False, original=None, fork=False):
    from test_browser import probe, verify_reference

    output = root / "outputs"
    bundle = root / ("revision.yukii.zip" if original else "film.yukii.zip")
    # The revision contains all three video references. Check them together
    # since a pre-revision archive only accounts for two saved input files.
    if not revising:
        verify_reference(output, bundle, 2 if story and not original else 3)
    with zipfile.ZipFile(bundle) as archive:
        require(archive.testzip() is None, "broken project archive")
        doc = json.loads(archive.read("project.json"))["document"]
    generators = fork_shots(doc) if fork else doc["nodes"]
    shots = [n for n in generators if n["type"] == "gen" and n.get("video")]
    require(len(shots) == (2 if story else 1), "unexpected video generator count")
    takes = [v for shot in shots for v in shot["versions"]]
    counts = (14, 14, 14) if original else (14, 14) if story else (14, 27)
    for version, frames in zip(takes, counts, strict=True):
        smoke_video.verify(output / (version["id"] + ".mp4"), frames)
    export, *history = doc["exports"]
    if original:
        previous, = history
        require(Path(previous["url"]).name == original.name, "revision lost the original export")
        require([len(n["versions"]) for n in doc["nodes"] if n["type"] == "gen"] ==
                ([1] * 4 if fork else []) + [1, 1, 2, 2],
                "expected only the second shot to be revised")
        require(previous["sequence"]["clips"][1]["assetId"] == takes[1]["id"] and
                doc["timeline"]["clips"][1]["assetId"] == takes[2]["id"], "incorrect revision history")
    else:
        require(not history, "unexpected extra export")
    require(export["sequence"] == doc["timeline"], "export no longer matches the edit")
    movie = output / "exports" / Path(export["url"]).name
    info = probe(movie)
    require((info["codec_name"], info["width"], info["height"], info["r_frame_rate"]) ==
            ("h264", 1280, 720, "24/1"), "incorrect export format")
    frames = int(info["nb_read_frames"])
    if story:
        require(frames == 96 and abs(float(info["duration"]) - 4) < .001, "expected a four-second film")
        require(len(doc["timeline"]["captions"]) == 2, "missing SRT captions")
        verify_captions(movie)
        print("PASS two captioned 14-frame shots, 96 exported frames and project bundle")
    else:
        require(abs(frames - 27 * 24 / 7) <= 1, "unexpected edit duration")
        print(f"PASS two images, paused SVD, 14/27 source frames, {frames} exported frames and project bundle")
    return movie


def run(root, keep, story=False, revise=False, fork=False):
    # Set offline and CPU isolation before importing Torch, the app or the test runner.
    os.environ.update(CUDA_VISIBLE_DEVICES="-1", HIP_VISIBLE_DEVICES="-1", OMP_NUM_THREADS="1",
                      HF_HUB_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1", HF_HUB_DISABLE_PROGRESS_BARS="1",
                      HF_HOME=str(root / "hf"), HF_HUB_CACHE=str(root / "hf" / "hub"),
                      TORCH_HOME=str(root / "torch"), TOKENIZERS_PARALLELISM="false")
    warnings.filterwarnings("ignore", module=r"torch\.amp\.autocast_mode",
                            message="User provided device_type of 'cuda', but CUDA is not available")
    node = shutil.which("node")
    require(node, "Node.js is required for the browser check")
    import torch
    import render

    render.tools()
    require(not torch.cuda.is_available(), "CPU isolation failed")
    torch.set_num_threads(1)
    torch.random.default_generator.manual_seed(42)
    smoke_inference.build_pipeline(root)
    path = root / "tiny-svd"
    adapter = (StoryCPU if story else smoke_video.TinyCPU)(path, smoke_video.build(path))
    revise = revise or fork
    asyncio.run(browser(root, node, adapter, story, revise, fork))
    require(not torch.cuda.is_initialized(), "unexpected CUDA context")
    movie = verify(root, story, revising=revise)
    asyncio.run(verify_import(root, movie))
    if revise:
        revision = verify(root, story, original=movie, fork=fork)
        asyncio.run(verify_import(root, revision, original=movie, fork=fork))
    if keep:
        (BASE / ".local").mkdir(exist_ok=True)
        destination = Path(tempfile.mkdtemp(prefix="cpu-", dir=BASE / ".local"))
        shutil.copyfile(movie, destination / "film.mp4")
        for name in ("film.yukii.zip", "story.png" if story else "paused.png", "finished.png"):
            shutil.copyfile(root / name, destination / name)
        if revise:
            shutil.copyfile(revision, destination / "revision.mp4")
            for name in ("revision.yukii.zip", "rewrite.png", "rewrite-plan.png", "sync.png", "revision.png"):
                shutil.copyfile(root / name, destination / name)
        print("Saved offline diagnostics in", destination.relative_to(BASE))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--story", action="store_true", help="create two SRT storyboard shots instead of testing pause")
    changes = parser.add_mutually_exclusive_group()
    changes.add_argument("--revise", action="store_true", help="with --story, rewrite and sync only the second shot")
    changes.add_argument("--fork", action="store_true", help="with --story, fork the group and switch only shot two")
    parser.add_argument("--keep-film", action="store_true", help="save the verified clip, project and screenshots")
    options = parser.parse_args()
    if (options.revise or options.fork) and not options.story:
        parser.error("--revise and --fork require --story")
    with tempfile.TemporaryDirectory(prefix="yukiiframe-studio-") as directory:
        run(Path(directory).resolve(), options.keep_film, options.story, options.revise, options.fork)
