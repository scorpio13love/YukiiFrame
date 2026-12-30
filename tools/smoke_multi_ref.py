"""Real two-reference P-H3 run through a temporary browser project."""
import argparse
import asyncio
import os
from pathlib import Path
import sys
import tempfile

from aiohttp.test_utils import TestServer
from PIL import Image, ImageStat

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from server import create_app


async def main(args):
    (ROOT / ".local").mkdir(exist_ok=True)
    root = Path(tempfile.mkdtemp(prefix="multi-ref-", dir=ROOT / ".local"))
    print(root.name, flush=True)
    app = create_app(args.models, root / "outputs", library=root / "library")
    async with TestServer(app, host="127.0.0.1") as server:
        env = dict(os.environ, YUKII_URL=str(server.make_url("/")).rstrip("/"))
        process = await asyncio.create_subprocess_exec(
            "node", str(ROOT / "tests" / "multi-ref-real.cjs"), str(args.first.resolve()),
            str(args.second.resolve()), args.prompt, cwd=root, env=env)
        if await process.wait():
            raise RuntimeError("Browser smoke failed")
    with Image.open(root / "result.png") as result:
        if result.size != (512, 512) or max(ImageStat.Stat(result.convert("RGB")).stddev) < 2:
            raise RuntimeError("Invalid P-H3 output")
    print("PASS two-reference 512 x 512 output")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--models", action="append", type=Path, required=True)
    parser.add_argument("--first", type=Path, required=True)
    parser.add_argument("--second", type=Path, required=True)
    parser.add_argument("--prompt", default="Keep the scene of <Picture 1> and use the lighting of <Picture 2>.")
    asyncio.run(main(parser.parse_args()))
