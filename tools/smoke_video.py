#!/usr/bin/env python3
"""Run python tools/smoke_video.py offline, or pipe it into python - at the repo root.

Compares uninterrupted and paused two-segment CPU runs through the local queue
and H.264 encoder with temporary random SVD weights. This checks wiring only.
It cannot assess visual quality, trained weights, CUDA execution, offloading,
or full-resolution performance.
"""
import asyncio
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from threading import Event
from unittest.mock import patch
import uuid
import warnings


SIZE = (32, 16)
STEPS = 2


def require(value, message):
    if not value:
        raise RuntimeError(message)


def build(path):
    import torch
    from diffusers import (AutoencoderKLTemporalDecoder, EulerDiscreteScheduler,
                           StableVideoDiffusionPipeline, UNetSpatioTemporalConditionModel)
    from diffusers.utils import logging
    from transformers import CLIPImageProcessor, CLIPVisionConfig, CLIPVisionModelWithProjection

    logging.disable_progress_bar()
    encoder = CLIPVisionModelWithProjection(CLIPVisionConfig(
        image_size=224, patch_size=32, hidden_size=16, intermediate_size=32,
        num_hidden_layers=1, num_attention_heads=2, projection_dim=16,
    ))
    vae = AutoencoderKLTemporalDecoder(
        block_out_channels=(32, 32), down_block_types=("DownEncoderBlock2D",) * 2,
        layers_per_block=1, sample_size=SIZE[0],
    )
    unet = UNetSpatioTemporalConditionModel(
        sample_size=SIZE[0] // 2, block_out_channels=(32,), num_attention_heads=(4,),
        down_block_types=("CrossAttnDownBlockSpatioTemporal",),
        up_block_types=("CrossAttnUpBlockSpatioTemporal",),
        cross_attention_dim=16, addition_time_embed_dim=8, projection_class_embeddings_input_dim=24,
        num_frames=14, layers_per_block=1,
    )
    pipe = StableVideoDiffusionPipeline(
        image_encoder=encoder.half(), feature_extractor=CLIPImageProcessor(),
        unet=unet.half(), vae=vae.half(), scheduler=EulerDiscreteScheduler(num_train_timesteps=20),
    )
    pipe.save_pretrained(path, safe_serialization=True, variant="fp16")
    # Check actual reloaded coefficients, independently of catalog header checks.
    return {name: next(getattr(pipe, name).parameters()).detach().to(torch.float32)
            for name in ("image_encoder", "vae", "unet")}


class TinyCPU:
    """Only accepts this process's temporary pipeline, using float32 CPU kernels."""
    def __init__(self, path, weights):
        import torch
        from diffusers import StableVideoDiffusionPipeline
        self.loaded_path = path
        self.calls = []
        self.on_step = None
        self.pipe = StableVideoDiffusionPipeline.from_pretrained(
            str(path), variant="fp16", torch_dtype=torch.float32, local_files_only=True, use_safetensors=True,
        )
        self.pipe.set_progress_bar_config(disable=True)
        for name, original in weights.items():
            component = getattr(self.pipe, name)
            require(all(p.device.type == "cpu" and p.dtype == torch.float32 for p in component.parameters()),
                    f"unexpected device or dtype for {name}")
            require(torch.equal(next(component.parameters()), original), f"{name} reload mismatch")
        print("PASS local safetensors reload (CLIP Vision, temporal VAE, spatiotemporal UNet)", flush=True)

    def unload(self):
        # This tiny test pipeline stays resident in CPU memory for its lifetime.
        return False

    def generate(self, *, model, image, steps, seed, progress, **options):
        import torch
        import video_engine
        from inference_control import report_step

        require(Path(model["path"]) == self.loaded_path and steps == STEPS, "wrong diagnostic pipeline")
        frame = video_engine.first_frame(image)
        if self.calls:
            require(frame.tobytes() == self.calls[-1][1], "segment lost the exact previous RGB tail")
        indices = []

        def callback(pipe, index, timestep, values):
            latents = values["latents"]
            require(latents.device.type == "cpu" and torch.isfinite(latents).all(), "invalid CPU latents")
            require(pipe.num_timesteps == steps, "scheduler length changed")
            indices.append(index)
            report_step(progress, .1 + .8 * (index + 1) / steps, index, steps)
            if self.on_step:
                self.on_step(seed, index, progress)
            return values

        progress(.1)
        with torch.inference_mode():
            frames = self.pipe(
                image=frame, width=frame.width, height=frame.height,
                num_frames=14, num_inference_steps=steps, **video_engine.motion_options(options),
                generator=torch.Generator(device="cpu").manual_seed(seed), decode_chunk_size=2,
                callback_on_step_end=callback, output_type="pil",
            ).frames[0]
        require(indices == list(range(steps)), "missing Diffusers callbacks")
        require(len(frames) == 14 and all(f.size == SIZE and f.mode == "RGB" for f in frames),
                "incorrect decoded frame layout")
        require(len({f.tobytes() for f in frames}) == 14, "repeated or empty frames")
        self.calls.append((seed, frames[-1].tobytes()))
        print(f"PASS CPU segment {len(self.calls)} (seed {seed}, {steps} steps, 14 RGB frames)", flush=True)
        return frames


def verify(path, count):
    import render
    raw = subprocess.check_output([
        render.tools()[1], "-v", "error", *render.INPUT_OPTIONS, "-select_streams", "V:0",
        "-count_frames", "-show_entries", "stream=codec_name,width,height,r_frame_rate,nb_read_frames",
        "-of", "json", str(path),
    ], timeout=30, creationflags=render.FLAGS)
    stream, = json.loads(raw)["streams"]
    require((stream["codec_name"], stream["width"], stream["height"], stream["r_frame_rate"],
             int(stream["nb_read_frames"])) == ("h264", *SIZE, "7/1", count), "unexpected MP4 stream")


async def check_pause(api, root, model, adapter, asset):
    """Interrupt real denoising at the first callback of segment two, then resume."""
    reference = list(adapter.calls)
    adapter.calls.clear()
    entered, release = Event(), Event()

    def gate(seed, index, progress):
        if seed == 43 and index == 0:
            entered.set()
            require(release.wait(30), "pause request never arrived")
            progress.check_cancel()

    async def post(url, data):
        response = await api.post(url, json=data)
        require(response.status in (200, 201, 202), await response.text())
        return await response.json()

    async def wait_for(status):
        while True:
            run = await (await api.get(path)).json()
            if run["status"] == status:
                return run["steps"][0]["results"]
            require(run["status"] in ("queued", "running", "pausing"), run.get("error") or run["status"])
            await asyncio.sleep(.05)

    nodes = [dict(id="still", type="asset", asset=dict(kind="image", url=asset)),
             dict(id="shot", type="gen", model=model["id"], video=True, steps=STEPS, seed=42, segments=2)]
    doc = dict(schema=2, nodes=nodes, edges=[{"id": "ref", "from": "still", "to": "shot", "port": "image"}],
               groups=[], assets=[], timeline=None, pending={})
    project = await post("/api/projects", dict(title="CPU SVD", document=doc))
    adapter.on_step = gate
    try:
        run = await post("/api/runs", dict(id=uuid.uuid4().hex, project_id=project["id"],
                                           version=project["version"], steps=["shot"]))
        path = "/api/runs/" + run["id"]
        require(await asyncio.to_thread(entered.wait, 90), "second segment did not start")
        await post(path + "/pause", {})
    finally:
        adapter.on_step = None
        release.set()
    first, = await wait_for("paused")
    parts = root / "library" / "runs"
    checkpoint, = parts.glob("*.rgb")
    require(checkpoint.read_bytes().endswith(reference[0][1]), "wrong RGB checkpoint")
    await post(path + "/resume", {})
    kept, final = await wait_for("done")
    require(kept == first and adapter.calls == reference, "resume changed an output or repeated a segment")
    require(not any(parts.glob("*.rgb")), "stale checkpoint after resume")
    await asyncio.to_thread(verify, root / "outputs" / (final["job"]["id"] + ".mp4"), 27)
    print("PASS paused during SVD sampling, reused first version, identical RGB tails and 27 frames", flush=True)


async def check(root, model, adapter):
    from aiohttp.test_utils import TestClient, TestServer
    from PIL import Image
    import server
    import video_engine

    class DiagnosticStudio(server.Studio):
        def catalog(self, items):
            # No CUDA readiness probe or GPU admission guard for this CPU-only fixture.
            require(items == [model], "unexpected catalog")
            self.models = {model["id"]: model}
            self.policy["gpu_guard"] = False

        def runtime_model(self, item):
            require(item is model and self.video is adapter, "unexpected runtime")
            return item

    output = root / "outputs"
    with patch.object(server, "Studio", DiagnosticStudio):
        app = server.create_app([adapter.loaded_path], output, library=root / "library", video=adapter)
    with patch.object(video_engine, "SIZE", SIZE):
        async with TestClient(TestServer(app, host="127.0.0.1")) as api:
            source = Image.new("RGB", SIZE, "navy")
            source.paste("orange", (4, 2, 24, 14))
            buf = io.BytesIO()
            source.save(buf, "PNG")
            upload = await api.post("/api/assets", data=buf.getvalue(), headers={
                "Content-Type": "image/png", "X-File-Name": "synthetic.png"})
            require(upload.status == 200, await upload.text())
            asset = (await upload.json())["url"]
            response = await api.post("/api/jobs/sequence", json=dict(
                model_id=model["id"], image=asset, steps=STEPS, seed=42,
                count=2, fps=7, submission_id=uuid.uuid4().hex,
            ))
            require(response.status == 202, await response.text())
            queued = (await response.json())["jobs"]
            require([j["status"] for j in queued] == ["queued", "queued"], "missing queue entries")
            async with asyncio.timeout(180):
                for job, count in zip(queued, (14, 27), strict=True):
                    while job["status"] in ("queued", "running"):
                        await asyncio.sleep(.05)
                        job = await (await api.get("/api/jobs/" + job["id"])).json()
                    require(job["status"] == "done", job["error"])
                    require(job["frames"] == count and job["progress"] == 1, "invalid completed job")
                    movie = output / (job["id"] + ".mp4")
                    require(json.loads(movie.with_suffix(".json").read_bytes()) == job, "sidecar mismatch")
                    with Image.open(movie.with_suffix(".input.png")) as ref:
                        require(ref.size == source.size and ref.tobytes() == source.tobytes(),
                                "saved original reference differs from uploaded PNG")
                    require(await (await api.get(job["video_url"])).read() == movie.read_bytes(), "media mismatch")
                    await asyncio.to_thread(verify, movie, count)
            require([seed for seed, _ in adapter.calls] == [42, 43], "incorrect continuation seeds")
            async with asyncio.timeout(180):
                await check_pause(api, root, model, adapter, asset)
    print("PASS real HTTP queue, RGB tail transfer and H.264 frame counts (14 and 27 at 7 fps)", flush=True)


def run(root):
    os.environ.update(
        CUDA_VISIBLE_DEVICES="-1", HIP_VISIBLE_DEVICES="-1", OMP_NUM_THREADS="1",
        HF_HUB_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1", HF_HUB_DISABLE_PROGRESS_BARS="1",
        HF_HOME=str(root / "hf"), HF_HUB_CACHE=str(root / "hf" / "hub"), TORCH_HOME=str(root / "torch"),
    )
    warnings.filterwarnings("ignore", module=r"torch\.amp\.autocast_mode",
                            message="User provided device_type of 'cuda', but CUDA is not available")
    sys.dont_write_bytecode = True
    base = Path.cwd() if __file__ == "<stdin>" else Path(__file__).resolve().parents[1]
    sys.path.insert(0, str(base))
    import torch
    from catalog import scan
    import render

    require(not torch.cuda.is_available(), "CPU isolation failed")
    render.tools()
    torch.set_num_threads(1)
    torch.random.default_generator.manual_seed(42)
    path = root / "tiny-svd"
    weights = build(path)
    model, = scan([path])
    require(model["ready"] and model["kind"] == "SVD", model["reason"])
    print(f"PASS random SVD catalog ({model['size_bytes']} bytes)", flush=True)
    asyncio.run(check(root, model, TinyCPU(path, weights)))
    require(not torch.cuda.is_initialized(), "unexpected CUDA context")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="yukiiframe-video-") as directory:
        run(Path(directory).resolve())
    print("PASS offline CPU diagnostic. Random weights produce noise for testing only.")
