"""Verify real LCM retouching, timeline insertion and two masked matrix branches."""
import argparse
import asyncio
import os
from pathlib import Path
import sys
import tempfile

from aiohttp.test_utils import TestServer
from PIL import Image, ImageChops

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from server import create_app


async def main(args):
    (ROOT / ".local").mkdir(exist_ok=True)
    root = Path(tempfile.mkdtemp(prefix="retouch-", dir=ROOT / ".local"))
    print(root.name, flush=True)
    app = create_app(args.models, root / "outputs", library=root / "library")
    async with TestServer(app, host="127.0.0.1") as server:
        env = dict(os.environ, YUKII_URL=str(server.make_url("/")).rstrip("/"))
        process = await asyncio.create_subprocess_exec(
            "node", str(ROOT / "tests" / "retouch.cjs"), str(args.image.resolve()), cwd=root, env=env)
        if await process.wait():
            raise RuntimeError("Browser smoke failed")
    with Image.open(root / "mask.png") as m, Image.open(root / "source.png") as s, Image.open(root / "result.png") as r:
        if s.size != m.size or s.size != r.size or r.size != (512, 512):
            raise RuntimeError("Unexpected dimensions")
        diff = ImageChops.difference(s.convert("RGB"), r.convert("RGB"))
        outside = m.convert("L").point(lambda v: 0 if v else 255)
        if not outside.getbbox() or not diff.getbbox() or ImageChops.multiply(diff, outside.convert("RGB")).getbbox():
            raise RuntimeError("Expected changed pixels inside the mask only")
    print("PASS only masked pixels changed")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--models", action="append", type=Path, required=True)
    parser.add_argument("--image", type=Path, required=True)
    asyncio.run(main(parser.parse_args()))
