"""Run real P-H3 Image generation and editing through an isolated studio."""
import argparse
import asyncio
from pathlib import Path
import sys
import tempfile
import time

from aiohttp.test_utils import TestClient, TestServer
from PIL import Image, ImageChops, ImageStat

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from server import create_app


async def run(roots, root, size, edit):
    output = root / "outputs"
    app = create_app(roots, output, library=root / "library")
    async with TestClient(TestServer(app)) as client:
        inventory = (await (await client.get("/api/models")).json())["models"]
        model = next((m for m in inventory if m["kind"] == "P-H3" and m["ready"]), None)
        if not model:
            raise RuntimeError("Check the three P-H3 components and YUKII_SD_CLI")
        source = previous = None
        prompts = ["A red and white lighthouse on a rocky island, ocean waves, cinematic golden sunrise, detailed landscape photograph"]
        if edit:
            prompts.append("Change the sky to deep blue night with bright stars. Keep the lighthouse and rocks.")
        for prompt in prompts:
            begin = time.monotonic()
            data = dict(model_id=model["id"], prompt=prompt, steps=8, width=size, height=size, seed=2352)
            if source:
                data.update(image=source, strength=.65)
            response = await client.post("/api/jobs", json=data)
            if response.status != 202:
                raise RuntimeError(await response.text())
            job = await response.json()
            last = None
            while job["status"] in ("queued", "running"):
                await asyncio.sleep(1)
                job = await (await client.get("/api/jobs/" + job["id"])).json()
                if last != job["progress"]:
                    print(job["mode"], round(job["progress"], 2), flush=True)
                    last = job["progress"]
            if job["status"] != "done":
                raise RuntimeError(job.get("error") or job["status"])
            with Image.open(output / (job["id"] + ".png")) as image:
                result = image.convert("RGB")
            if result.size != (size, size) or max(ImageStat.Stat(result).stddev) < 2:
                raise RuntimeError("Invalid image size or flat output")
            if previous and not ImageChops.difference(previous, result).getbbox():
                raise RuntimeError("Unchanged reference")
            source, previous = job["image_url"], result
            result.save(root / (job["mode"] + ".png"))
            print("PASS", job["mode"], round(time.monotonic() - begin, 1), "seconds", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("roots", type=Path, nargs="+")
    parser.add_argument("--size", type=int, default=768, choices=range(256, 1025, 64))
    parser.add_argument("--edit", action="store_true")
    args = parser.parse_args()
    Path(".local").mkdir(exist_ok=True)
    folder = Path(tempfile.mkdtemp(prefix="ph3-", dir=".local")).resolve()
    print(folder.name, flush=True)
    asyncio.run(run(args.roots, folder, args.size, args.edit))
