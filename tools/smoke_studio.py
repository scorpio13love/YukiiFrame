#!/usr/bin/env python3
"""Exercise the editor, local CPU pipelines and exporter together in an empty library.

Run python tools/smoke_studio.py [--keep-film] from the source tree. Requires
the inference dependencies, FFmpeg/FFprobe, Node.js, Playwright and Chrome.
Only temporary random weights are used. Outputs are noise, not quality samples.
"""
import argparse
import asyncio
import json
import os
from pathlib import Path
import shutil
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


async def browser(root, node, adapter):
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

    adapter.on_step = wait_for_pause
    roots = [root / "tiny", adapter.loaded_path]
    with patch.object(server, "Studio", CpuStudio):
        app = server.create_app(roots, root / "outputs", library=root / "library", video=adapter)
    device = dict(name="CPU · Offline", total_mb=0, free_mb=0)
    with patch.object(server, "gpu_info", return_value=device), patch.object(video_engine, "SIZE", smoke_video.SIZE):
        async with TestClient(TestServer(app, host="127.0.0.1")) as api:
            inventory = await (await api.get("/api/models")).json()
            ids = {m["kind"]: m["id"] for m in inventory["models"]}
            doc = canvas(ids["SD"], ids["SVD"])
            response = await api.post("/api/projects", json=dict(title="CPU 试片", document=doc))
            require(response.status == 201, await response.text())
            project = await response.json()
            env = dict(os.environ, YUKII_URL=str(api.make_url("/")).rstrip("/"), YUKII_PROJECT=project["id"],
                       YUKII_CAPTURE=str(root), YUKII_FILM_BUNDLE=str(root / "film.yukii.zip"))
            process = await asyncio.create_subprocess_exec(node, str(BASE / "tests" / "studio-cpu.cjs"),
                                                           cwd=BASE, env=env)
            try:
                require(await asyncio.wait_for(process.wait(), 240) == 0, "browser check failed")
            finally:
                if process.returncode is None:
                    process.kill()
                    await process.wait()
            jobs = (await (await api.get("/api/jobs")).json())["jobs"]
            require(sorted(j["status"] for j in jobs) == ["cancelled"] + ["done"] * 4,
                    "expected just one interrupted attempt and four finished versions")
            require(next(j for j in jobs if j["status"] == "cancelled")["segment_seed"] == 44,
                    "wrong segment interrupted")
            require([seed for seed, _ in adapter.calls] == [43, 44], "unexpected completed segment seeds")
            require(not any((root / "library" / "runs").glob("*.rgb")), "unused RGB checkpoint")


async def verify_import(root, movie):
    """An empty, editor-only deployment must play the bundle without the test models."""
    from aiohttp.test_utils import TestClient, TestServer
    from server import create_app

    with patch.dict(os.environ, YUKII_RUNTIME="editor"):
        app = create_app([], root / "editor-output", library=root / "editor-library")
        async with TestClient(TestServer(app, host="127.0.0.1")) as api:
            response = await api.post("/api/bundles", data=(root / "film.yukii.zip").read_bytes(),
                                      headers={"Content-Type": "application/zip"})
            require(response.status == 201, await response.text())
            doc = (await response.json())["document"]
            export, = doc["exports"]
            clip, = doc["timeline"]["clips"]
            require(export["sequence"] == doc["timeline"], "import lost the export link")
            require(await (await api.get(export["url"])).read() == movie.read_bytes(), "changed movie on import")
            take = next(n for n in doc["nodes"] if n["type"] == "gen" and n.get("video"))["versions"][-1]
            original = root / "outputs" / (take["id"] + ".mp4")
            require(clip["url"] == take["url"] and clip["url"].startswith("/api/assets/") and
                    await (await api.get(clip["url"])).read() == original.read_bytes(), "changed take on import")
    print("PASS empty editor import, identical source clip and exported movie")


def verify(root):
    from test_browser import probe, verify_reference

    output, bundle = root / "outputs", root / "film.yukii.zip"
    verify_reference(output, bundle, 3)
    with zipfile.ZipFile(bundle) as archive:
        require(archive.testzip() is None, "broken project archive")
        doc = json.loads(archive.read("project.json"))["document"]
    shot, = [n for n in doc["nodes"] if n["type"] == "gen" and n.get("video")]
    for version, frames in zip(shot["versions"], (14, 27), strict=True):
        smoke_video.verify(output / (version["id"] + ".mp4"), frames)
    export, = doc["exports"]
    require(export["sequence"] == doc["timeline"], "export no longer matches the edit")
    movie = output / "exports" / Path(export["url"]).name
    info = probe(movie)
    require((info["codec_name"], info["width"], info["height"], info["r_frame_rate"]) ==
            ("h264", 1280, 720, "24/1"), "incorrect export format")
    frames = int(info["nb_read_frames"])
    require(abs(frames - 27 * 24 / 7) <= 1, "unexpected edit duration")
    print(f"PASS two images, paused SVD, 14/27 source frames, {frames} exported frames and project bundle")
    return movie


def run(root, keep):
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
    adapter = smoke_video.TinyCPU(path, smoke_video.build(path))
    asyncio.run(browser(root, node, adapter))
    require(not torch.cuda.is_initialized(), "unexpected CUDA context")
    movie = verify(root)
    asyncio.run(verify_import(root, movie))
    if keep:
        (BASE / ".local").mkdir(exist_ok=True)
        destination = Path(tempfile.mkdtemp(prefix="cpu-", dir=BASE / ".local"))
        shutil.copyfile(movie, destination / "film.mp4")
        for name in ("film.yukii.zip", "paused.png", "finished.png"):
            shutil.copyfile(root / name, destination / name)
        print("Saved offline diagnostics in", destination.relative_to(BASE))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--keep-film", action="store_true", help="save the verified clip, project and screenshots")
    options = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="yukiiframe-studio-") as directory:
        run(Path(directory).resolve(), options.keep_film)
