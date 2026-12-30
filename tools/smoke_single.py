"""Run a local LDM checkpoint through the same scanner and providers as the studio."""
import argparse
import os
from pathlib import Path
import sys
import tempfile

from PIL import ImageChops, ImageStat

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
os.environ["HF_HUB_OFFLINE"] = "1"

import catalog
from engine import Engine
from providers import Providers


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, required=True, help="Local SD 1.x or LCM Diffusers folder")
    parser.add_argument("--checkpoint", type=Path, required=True, help="Local LDM .safetensors")
    parser.add_argument("--steps", type=int)
    parser.add_argument("--seed", type=int, default=2352)
    parser.add_argument("--compare-config", action="store_true",
                        help="Assert identical output for an exact repack of the config model")
    parser.add_argument("--keep", action="store_true", help="Save results below .local")
    args = parser.parse_args()
    inventory = {Path(m["path"]): m for m in catalog.scan([args.config, args.checkpoint])}
    model = inventory.get(args.checkpoint.resolve())
    if not model or not model.get("config_path") or not model["ready"]:
        parser.error("Expected an SD 1.x LDM checkpoint and compatible local Diffusers configuration")
    engine = Engine()
    providers = Providers(engine, None)
    public = providers.public(model, False)
    if public.get("format") != "single-file" or "config_path" in public:
        raise RuntimeError("Unexpected public model data")
    job = dict(prompt="A lighthouse on the coast at dawn, natural sunlight, cinematic photography",
               seed=args.seed, width=512, height=512, strength=0.65,
               steps=args.steps or (4 if model["kind"] == "LCM" else 20))
    out = None
    if args.keep:
        (ROOT / ".local").mkdir(exist_ok=True)
        out = Path(tempfile.mkdtemp(dir=ROOT / ".local", prefix="single-"))
        print(f"Results: .local/{out.name}")

    def generate(item, label, source=None):
        image = providers.resolve(item).generate(item, job, source, lambda value: None).convert("RGB")
        if image.size != (512, 512) or max(ImageStat.Stat(image).stddev) < 1:
            raise RuntimeError(f"Invalid output for {label}")
        if engine.loaded_id != item["id"]:
            raise RuntimeError("Loaded model identity mismatch")
        if out:
            image.save(out / f"{label}.png")
        return image

    try:
        base = generate(model, "single")
        variation = generate(model, "variation", base)
        delta = ImageStat.Stat(ImageChops.difference(base, variation)).mean
        if not any(delta):
            raise RuntimeError("Variation did not change")
        print(f"{model['kind']} txt2img and img2img passed, mean absolute RGB difference {delta}")
        if args.compare_config:
            original = generate(inventory[args.config.resolve()], "original")
            if original.tobytes() != base.tobytes():
                raise RuntimeError("Single-file pixels differ from the original model")
            print("Identical pixels after repack")
    finally:
        engine.unload()


if __name__ == "__main__":
    main()
