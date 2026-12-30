"""Compare the two local H3 video VAE presets on the first NVIDIA GPU."""
import argparse
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time

from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import catalog
import h3_video


def memory():
    value = subprocess.check_output(
        ["nvidia-smi", "-i", "0", "--query-gpu=memory.used", "--format=csv,noheader,nounits"],
        timeout=5, stderr=subprocess.DEVNULL)
    return int(value.strip())


def measure(model, job, source, budget):
    cmd, prompt = h3_video._command(model, job, budget)
    with tempfile.TemporaryDirectory() as folder:
        work = Path(folder)
        source.save(work / "first.png")
        (work / "prompt.txt").write_text(prompt, encoding="utf8")
        baseline = peak = memory()
        started = time.monotonic()
        with subprocess.Popen(cmd, cwd=work, stdout=subprocess.DEVNULL,
                              stderr=subprocess.STDOUT) as proc:
            try:
                while proc.poll() is None:
                    if time.monotonic() - started > 1800:
                        raise TimeoutError("H3 benchmark timed out")
                    peak = max(peak, memory())
                    time.sleep(.5)
            finally:
                if proc.poll() is None:
                    proc.kill()
        if proc.returncode or not (work / "clip.avi").is_file():
            raise RuntimeError(f"sd-cli failed ({proc.returncode})")
        return dict(vae=model.get("vae_precision", "FP16"), budget_gib=budget,
                    baseline_mib=baseline, peak_mib=peak, delta_mib=peak-baseline,
                    seconds=round(time.monotonic()-started, 2))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--models", action="append", type=Path, required=True)
    parser.add_argument("--reference", type=Path, required=True)
    parser.add_argument("--prompt-file", type=Path, required=True)
    args = parser.parse_args()
    models = [m for m in catalog.scan([p.resolve() for p in args.models])
              if m["kind"] == "H3-Video" and m["ready"]]
    pair = next(((a, b) for a in models for b in models if not a.get("vae_precision")
                 and b.get("vae_precision") == "INT8"
                 and a["parts"]["diffusion-model"] == b["parts"]["diffusion-model"]), None)
    if not pair:
        parser.error("Required: H3, both video VAEs and YUKII_SD_CLI")
    with Image.open(args.reference) as image:
        source = ImageOps.fit(ImageOps.exif_transpose(image).convert("RGB"), (384, 384))
        source.info.clear()
    job = dict(width=384, height=384, frames=22, steps=3, seed=2352, turbo=False,
               prompt=args.prompt_file.read_text(encoding="utf8"))
    for model, budget in zip(pair, (7, 5)):
        print(json.dumps(measure(model, job, source, budget)), flush=True)


if __name__ == "__main__":
    main()
