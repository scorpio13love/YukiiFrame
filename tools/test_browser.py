"""Run browser regressions in a throwaway library without loading any models."""
import asyncio
import os
from pathlib import Path
import shutil
import sys
import tempfile

from aiohttp.test_utils import TestServer

BASE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BASE))
from server import create_app  # noqa: E402
from render import tools as render_tools  # noqa: E402

CHECKS = ("timeline", "library", "canvas", "control", "jobs", "archives", "transfer",
          "export-history", "branch", "navigator", "shots")


async def run():
    node = shutil.which("node")
    if not node:
        raise SystemExit("Node.js is required for browser checks")
    with tempfile.TemporaryDirectory(prefix="yukiiframe-browser-") as directory:
        root = Path(directory)
        # An ephemeral loopback port and empty model roots isolate these checks
        # from existing studios, including their projects and generation queues.
        app = create_app([], root / "outputs", library=root / "library")
        async with TestServer(app, host="127.0.0.1") as server:
            env = dict(os.environ, YUKII_URL=str(server.make_url("/")).rstrip("/"))
            env["YUKII_FFMPEG"] = render_tools()[0]
            env["YUKII_PYTHON"] = sys.executable
            env.pop("YUKII_CAPTURE", None)
            for name in CHECKS:
                print(f"Running {name}.cjs", flush=True)
                process = await asyncio.create_subprocess_exec(
                    node, str(BASE / "tests" / f"{name}.cjs"), cwd=BASE, env=env,
                )
                try:
                    code = await asyncio.wait_for(process.wait(), timeout=150)
                finally:
                    if process.returncode is None:
                        process.kill()
                        await process.wait()
                if code:
                    raise SystemExit(f"{name}.cjs failed ({code})")
        print(f"{len(CHECKS)} browser suites passed")


if __name__ == "__main__":
    asyncio.run(run())
