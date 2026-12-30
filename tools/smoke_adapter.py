#!/usr/bin/env python3
"""Exercise a real local image pipeline and compatible UNet LoRA via an isolated API.

    python tools/smoke_adapter.py --base PATH_TO_PIPELINE --adapter PATH_TO_SAFETENSORS [--keep]

Use a nonzero adapter and a deterministic backend. No models are downloaded.
"""

import argparse
import asyncio
import io
import os
from pathlib import Path
import sys
import tempfile


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


async def run(args, root):
    from aiohttp.test_utils import TestClient, TestServer
    from PIL import Image, ImageChops, ImageStat
    from server import create_app

    roots = [args.base, args.adapter]
    if args.config:
        roots.append(args.config)
    roots.extend(p for p in (args.second, args.reference) if p)
    if args.video:
        roots.append(args.video)
    app = create_app(roots, root / "outputs", library=root / "library")
    images = {}

    async def call(path, body=None):
        response = (await api.get("/api/" + path) if body is None
                    else await api.post("/api/" + path, json=body))
        require(response.status in (200, 201, 202), f"{path}: {await response.text()}")
        return await response.json()

    async def models():
        return {m["id"]: m for m in (await call("models"))["models"]}

    async def check_loaded(*ids):
        resident = {key for key, item in (await models()).items() if item["loaded"]}
        require(resident == set(ids), f"Expected {len(ids)} resident model(s), wrong model or count")

    async def pixels(url):
        response = await api.get(url)
        require(response.status == 200, "Published image not available")
        with Image.open(io.BytesIO(await response.read())) as image:
            require(image.size == (args.size, args.size), "Unexpected dimensions")
            return image.convert("RGB")

    async def generate(label, model_id, source=None):
        request = dict(model_id=model_id, prompt=args.prompt, seed=args.seed,
                       width=args.size, height=args.size, steps=args.steps)
        if source:
            request.update(image=source, strength=.75)
        print(f"Running {label}", flush=True)
        async with asyncio.timeout(args.timeout):
            job = await call("jobs", request)
            while job["status"] in ("queued", "running"):
                await asyncio.sleep(.25)
                job = await call("jobs/" + job["id"])
        require(job["status"] == "done", f"{label}: {job.get('error') or job['status']}")
        require(job["model_id"] == model_id and job["seed"] == args.seed, "Incorrect job identity")
        require(job["mode"] == ("img2img" if source else "txt2img"), "Unexpected generation mode")
        await check_loaded(model_id)
        images[label] = await pixels(job["image_url"])
        if source:
            reference = await pixels(job["input_url"])
            require(reference.tobytes() == images["base"].tobytes(), "Saved reference pixels changed")
        return job["image_url"]

    async with TestClient(TestServer(app, host="127.0.0.1")) as api:
        inventory = await models()
        base = next((m for m in inventory.values() if m["name"] == args.base.name and m["ready"]), None)
        adapter = next((m for m in inventory.values() if m["name"] == args.adapter.name
                        and m["kind"] == "LoRA"), None)
        require(base and adapter, "Expected a ready image pipeline and a recognized LoRA file")
        variants = []
        for scale in (.5, 1.0):
            recipe = dict(base_id=base["id"], adapter_id=adapter["id"], adapter_scale=scale)
            key = (await call("models/adapters", recipe))["id"]
            variant = (await models()).get(key)
            require(variant and variant["ready"] and all(variant.get(k) == v for k, v in recipe.items()),
                    "Missing or incorrect adapter recipe after rescan")
            variants.append(key)
        require(len({base["id"], adapter["id"], *variants}) == 4, "Model identity collision")
        await check_loaded()
        original = await generate("base", base["id"])
        await generate("half", variants[0])
        full = await generate("full", variants[1])
        await generate("variation", variants[1], original)
        if args.second:
            async def create_stack(*entries):
                parts = []
                for path, scale in entries:
                    item = next((m for m in inventory.values() if m["name"] == path.name
                                 and m["kind"] == "LoRA"), None)
                    require(item, "Unrecognized LoRA")
                    parts.append(dict(adapter_id=item["id"], adapter_scale=scale))
                key = (await call("models/adapters", dict(base_id=base["id"], adapters=parts)))["id"]
                require((await models())[key]["adapters"] == parts, "Unexpected stack metadata")
                return key

            first, second = (args.adapter, 1.), (args.second, 1.)
            await generate("second", await create_stack(second))
            await generate("stack", await create_stack(first, second))
            await generate("adjusted", await create_stack(first, (args.second, .5)))
            if args.reference:
                await generate("reference", await create_stack((args.reference, 1.)))
                require(images["stack"].tobytes() == images["reference"].tobytes(),
                        "Stack differs from the equivalent combined LoRA")
                print("PASS stack exactly matches reference pixels")
        if args.video:
            video = next((m for m in (await models()).values() if m["name"] == args.video.name
                          and "img2vid" in m["modes"]), None)
            require(video, "Expected a ready local SVD pipeline and CUDA")
            print("Running LoRA output through local SVD", flush=True)
            async with asyncio.timeout(args.timeout):
                job = await call("jobs", dict(model_id=video["id"], image=full, seed=args.seed,
                                              video_size="768x768", steps=25))
                while job["status"] in ("queued", "running"):
                    await asyncio.sleep(1)
                    job = await call("jobs/" + job["id"])
            require(job["status"] == "done", job.get("error", "SVD failed"))
            require(job["mode"] == "img2vid" and job["frames"] == 14, "Unexpected video result")
            require((await pixels(job["input_url"])).tobytes() == images["full"].tobytes(),
                    "Video reference does not match the full strength output")
            await check_loaded(video["id"])
            reply = await api.get(job["video_url"])
            clip = await reply.read()
            require(reply.status == 200 and clip[4:8] == b"ftyp", "Missing MP4 output")
            print("PASS image to video provider switch and 14-frame SVD output")
        await generate("restored", base["id"])
        require((await pixels(original)).tobytes() == images["base"].tobytes(), "Original overwritten")
        require((await call("unload", {}))["released"], "No model released")
        await check_loaded()

    if args.keep:
        destination = Path(__file__).resolve().parents[1] / ".local"
        destination.mkdir(exist_ok=True)
        folder = Path(tempfile.mkdtemp(prefix="adapter-", dir=destination))
        for name, image in images.items():
            image.save(folder / (name + ".png"))
        if args.video:
            (folder / "clip.mp4").write_bytes(clip)
        print("Kept results in .local/" + folder.name)
    comparisons = [("base", "half"), ("half", "full"), ("base", "full"),
                   ("base", "variation"), ("base", "restored")]
    if args.second:
        comparisons.extend([("base", "second"), ("full", "stack"), ("second", "stack"),
                            ("stack", "adjusted")])
    for before, after in comparisons:
        delta = ImageChops.difference(images[before], images[after])
        print(f"{before} vs {after}: mean absolute RGB difference {sum(ImageStat.Stat(delta).mean)/3:.6f}")
        if after == "restored":
            require(not delta.getbbox(), "Restored base image differs from the original")
        else:
            require(delta.getbbox(), f"{before} and {after} unexpectedly produced identical pixels")
    print("PASS LoRA strengths, image variation, original reference, exact base restoration and unload")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", type=Path, required=True, help="Local Diffusers pipeline or SD 1.x LDM safetensors")
    parser.add_argument("--config", type=Path, help="Local pipeline providing tokenizer and configs for a single file")
    parser.add_argument("--adapter", type=Path, required=True, help="Compatible LoRA safetensors file")
    parser.add_argument("--second", type=Path, help="Second distinct compatible LoRA to stack")
    parser.add_argument("--reference", type=Path, help="Single equivalent LoRA to compare pixel for pixel")
    parser.add_argument("--video", type=Path, help="Also test a local SVD directory (CUDA and FFmpeg)")
    parser.add_argument("--keep", action="store_true", help="Keep outputs under .local/")
    parser.add_argument("--size", type=int, default=512, help="Square image size")
    parser.add_argument("--seed", type=int, default=2352)
    parser.add_argument("--steps", type=int, default=4)
    parser.add_argument("--timeout", type=int, default=600, help="Timeout in seconds per job")
    parser.add_argument("--prompt", default="A white lighthouse above rocky cliffs at twilight, "
                        "dark blue sea, cinematic watercolor illustration, warm lights, indigo shadows")
    options = parser.parse_args()
    if options.reference and not options.second:
        parser.error("--reference requires --second")
    for extra in (options.second, options.reference):
        if extra and not extra.is_file():
            parser.error("Provide existing LoRA files")
    if options.config:
        if not options.base.is_file() or not (options.config / "model_index.json").is_file():
            parser.error("For a single file provide --base FILE --config PIPELINE_DIRECTORY")
    elif not (options.base / "model_index.json").is_file():
        parser.error("Provide a complete pipeline directory or a single file with --config")
    if not options.adapter.is_file():
        parser.error("Provide an existing LoRA file")
    options.base = options.base.resolve()
    options.adapter = options.adapter.resolve()
    os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1",
                      TOKENIZERS_PARALLELISM="false")
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    with tempfile.TemporaryDirectory(prefix="yukiiframe-adapter-") as directory:
        asyncio.run(run(options, Path(directory)))
