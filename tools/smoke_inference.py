#!/usr/bin/env python3
"""Run the offline CPU inference check from the repository root.

    python tools/smoke_inference.py [--background]

Inside an already running container, from a POSIX shell
    docker compose exec -T yukiiframe python - < tools/smoke_inference.py

Or from PowerShell
    Get-Content -Raw tools/smoke_inference.py | docker compose exec -T yukiiframe python -

The tiny pipeline has random weights. Its noise images verify execution only.
No trained models, existing projects, internet access or GPU are needed.
"""

import argparse
import asyncio
import json
import os
from pathlib import Path
import sys
import tempfile
import uuid
import warnings

SIZE = 16


def require(value, message):
    if not value:
        raise RuntimeError(message)


def build_pipeline(root):
    from diffusers import AutoencoderKL, DDIMScheduler, StableDiffusionPipeline, UNet2DConditionModel
    from diffusers.utils import logging
    from transformers import CLIPTextConfig, CLIPTextModel, CLIPTokenizer

    logging.disable_progress_bar()
    vocab = {"<|startoftext|>": 0, "<|endoftext|>": 1, "a</w>": 2, "b</w>": 3}
    vocab_file, merges = root / "vocab.json", root / "merges.txt"
    vocab_file.write_text(json.dumps(vocab), encoding="utf-8")
    merges.write_text("#version: 0.2\n", encoding="utf-8")
    tokenizer = CLIPTokenizer(vocab_file=str(vocab_file), merges_file=str(merges),
                              model_max_length=8)
    require(tokenizer("a b").input_ids == [0, 2, 3, 1], "tiny tokenizer mismatch")
    encoder = CLIPTextModel(CLIPTextConfig(
        vocab_size=len(vocab), max_position_embeddings=8, hidden_size=8,
        intermediate_size=16, num_hidden_layers=1, num_attention_heads=2,
        bos_token_id=0, eos_token_id=1, pad_token_id=1,
    ))
    vae = AutoencoderKL(
        sample_size=SIZE, block_out_channels=(8, 8), norm_num_groups=4,
        down_block_types=("DownEncoderBlock2D",) * 2, up_block_types=("UpDecoderBlock2D",) * 2,
    )
    unet = UNet2DConditionModel(
        sample_size=SIZE // 2, block_out_channels=(8,), norm_num_groups=4,
        down_block_types=("CrossAttnDownBlock2D",), up_block_types=("CrossAttnUpBlock2D",),
        layers_per_block=1, cross_attention_dim=8, attention_head_dim=2,
    )
    pipeline = StableDiffusionPipeline(
        text_encoder=encoder, tokenizer=tokenizer, vae=vae, unet=unet,
        scheduler=DDIMScheduler(num_train_timesteps=20, steps_offset=1, clip_sample=False),
        safety_checker=None, feature_extractor=None, requires_safety_checker=False,
    )
    pipeline.save_pretrained(root / "tiny", safe_serialization=True)


def infer(engine, model, image=None):
    progress = []
    mode = "txt2img" if image is None else "img2img"
    result = engine.generate(
        model=model, prompt="a b" if image is None else "b a", seed=42,
        width=SIZE, height=SIZE, steps=2, progress=progress.append, image=image, strength=0.5,
    )
    require(result.mode == "RGB" and result.size == (SIZE, SIZE), f"{mode} image shape mismatch")
    require(any(lo != hi for lo, hi in result.getextrema()), f"{mode} produced constant pixels")
    require(progress and progress == sorted(progress) and progress[-1] == 1
            and any(.1 < p < 1 for p in progress), f"{mode} missing denoising progress")
    if image is not None:
        require(result.tobytes() != image.tobytes(), "img2img returned the input unchanged")
    print(f"PASS {mode} ({SIZE}x{SIZE}, RGB, CPU)", flush=True)
    return result


async def check_background(root, model_id):
    """Round trip a real CPU dependency through an isolated local service."""
    from aiohttp.test_utils import TestClient, TestServer
    from PIL import Image
    from server import create_app

    def client():
        app = create_app([root / "tiny"], root / "outputs", library=root / "library")
        return TestClient(TestServer(app, host="127.0.0.1"))

    async def submit(api, path, body):
        response = await api.post("/api/" + path, json=body)
        require(response.status in (200, 201, 202), await response.text())
        return await response.json()

    doc = dict(schema=2, nodes=[], edges=[], groups=[], assets=[])
    for i, node in enumerate(("still", "variation")):
        doc["nodes"].extend([
            dict(type="text", id=node + "Text", prompt="a b" if not i else "b a", x=0, y=i*450),
            dict(type="gen", id=node, model=model_id, seed=42+i, steps=2,
                 strength=.75, size="256x256", versions=[], x=350, y=i*450),
            dict(type="result", id=node + "Result", pinned=None, x=740, y=i*450),
        ])
        for source, target, port in [(node + "Text", node, "text"), (node, node + "Result", "result")]:
            doc["edges"].append({"id": uuid.uuid4().hex, "from": source, "to": target, "port": port})
    doc["edges"].append({"id": uuid.uuid4().hex, "from": "stillResult", "to": "variation", "port": "image"})
    async with client() as api:
        project = await submit(api, "projects", dict(title="CPU check", document=doc))
        data = dict(project_id=project["id"], version=project["version"], id=uuid.uuid4().hex,
                    steps=["still", "variation"])
        await submit(api, "runs", data)
        path = "/api/runs/" + data["id"]
        async with asyncio.timeout(180):
            while True:
                record = await (await api.get(path)).json()
                if record["status"] not in ("queued", "running"):
                    break
                await asyncio.sleep(.2)
        require(record["status"] == "done", record["error"])
        first, second = (step["results"][0]["job"] for step in record["steps"])
        require([first["mode"], second["mode"]] == ["txt2img", "img2img"], "unexpected CPU task modes")
        with Image.open(root / first["image_url"][1:]) as image, Image.open(root / second["input_url"][1:]) as ref:
            require(image.size == (256, 256) and image.tobytes() == ref.tobytes(), "incorrect saved input")
    async with client() as fresh:
        restored = await submit(fresh, "runs", data)
        require(restored == record, "saved plan did not survive recreation or replay")
        require(len((await (await fresh.get("/api/jobs")).json())["jobs"]) == 2, "duplicate generation")
        # A foreground revision should read exactly the same underlying image.
        job = await submit(fresh, "jobs", dict(model_id=model_id, prompt="b a", seed=44, steps=2,
                                               width=256, height=256, strength=.75, image=first["image_url"]))
        async with asyncio.timeout(180):
            while job["status"] in ("queued", "running"):
                await asyncio.sleep(.2)
                job = await (await fresh.get("/api/jobs/" + job["id"])).json()
        require(job["status"] == "done" and job["mode"] == "img2img", "foreground revision failed")
        with (Image.open(root / job["input_url"][1:]) as image,
              Image.open(root / second["input_url"][1:]) as ref):
            require(image.size == ref.size and image.tobytes() == ref.tobytes(), "reference pixels changed")
    print("PASS durable CPU run (256x256, restart, replay and identical foreground reference)", flush=True)


def run(root, background=False):
    # The device mask and offline flags must precede even indirect torch imports.
    os.environ.update(
        CUDA_VISIBLE_DEVICES="-1", HIP_VISIBLE_DEVICES="-1", OMP_NUM_THREADS="1",
        HF_HUB_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1", HF_HUB_DISABLE_PROGRESS_BARS="1",
        HF_HOME=str(root / "hf"), HF_HUB_CACHE=str(root / "hf" / "hub"),
        TORCH_HOME=str(root / "torch"), TOKENIZERS_PARALLELISM="false",
    )
    # Some optional pipeline imports decorate GPU-only functions even on CPU.
    warnings.filterwarnings("ignore", module=r"torch\.amp\.autocast_mode",
                            message="User provided device_type of 'cuda', but CUDA is not available")
    sys.dont_write_bytecode = True
    base = Path.cwd() if __file__ == "<stdin>" else Path(__file__).resolve().parents[1]
    sys.path.insert(0, str(base))
    import torch
    from catalog import scan
    from engine import Engine

    require(not torch.cuda.is_available(), "CPU isolation failed")
    torch.set_num_threads(1)
    torch.random.default_generator.manual_seed(42)
    build_pipeline(root)
    models = scan([root / "tiny"])
    require(len(models) == 1 and models[0]["ready"] and models[0]["kind"] == "SD",
            "catalog did not recognize the temporary pipeline")
    print(f"PASS catalog (random SD pipeline, {models[0]['size_bytes']} bytes)", flush=True)
    engine = Engine()
    try:
        still = infer(engine, models[0])
        infer(engine, models[0], still)
        require(not torch.cuda.is_initialized(), "unexpected CUDA context")
    finally:
        engine.unload()
    if background:
        asyncio.run(check_background(root, models[0]["id"]))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--background", action="store_true", help="also run two linked nodes via a temporary server")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="yukiiframe-inference-") as directory:
        run(Path(directory), args.background)
    print("PASS offline CPU pipeline. Untrained weights produce noise for testing only.")
