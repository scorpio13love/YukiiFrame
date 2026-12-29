"""YukiiFrame local studio. No ComfyUI process or remote model service required."""
import argparse
import asyncio
import json
import logging
import os
import subprocess
import time
import uuid
from pathlib import Path

from aiohttp import web
from PIL.PngImagePlugin import PngInfo

from catalog import scan
from engine import Engine

BASE = Path(__file__).resolve().parent
WEB = BASE / "web"
LOG = logging.getLogger("yukii")
HOST = "127.0.0.1"


def gpu_info():
    try:
        data = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=name,memory.total,memory.free",
             "--format=csv,noheader,nounits"], timeout=4, text=True,
            stderr=subprocess.DEVNULL, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        name, total, free = data.splitlines()[0].split(", ")
        return dict(name=name, total_mb=int(total), free_mb=int(free))
    except (OSError, subprocess.SubprocessError, ValueError, IndexError):
        return dict(name="未检测到 NVIDIA 显卡", total_mb=0, free_mb=0)


def parameters(data):
    if not isinstance(data, dict) or not isinstance(data.get("model_id"), str):
        raise ValueError("请选择模型")
    text = data.get("prompt")
    if not isinstance(text, str) or not 1 <= len(text.strip()) <= 2000:
        raise ValueError("提示词须为 1 到 2000 个字符")
    result = dict(prompt=text.strip(), model_id=data["model_id"])
    for key, default, low, high, unit in (
        ("width", 512, 256, 1024, 64), ("height", 512, 256, 1024, 64),
        ("seed", 0, 0, 2147483647, 1), ("steps", 4, 1, 50, 1)
    ):
        val = data.get(key, default)
        if type(val) is not int or not low <= val <= high or val % unit:
            raise ValueError(f"{key} 需要 {low} 到 {high} 之间的整数，间隔 {unit}")
        result[key] = val
    return result


def fail(message, status=400):
    return web.json_response({"error": message}, status=status)


@web.middleware
async def local_only(request, handler):
    if request.host.split(":")[0] not in (HOST, "localhost"):
        return fail("仅限本机访问", 403)
    origin = request.headers.get("Origin")
    if origin and origin != f"http://{request.host}":
        return fail("不支持跨域访问", 403)
    if request.method == "POST" and request.content_type != "application/json":
        return fail("请发送 JSON", 415)
    response = await handler(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Cache-Control"] = "no-cache"
    return response


class Studio:
    def __init__(self, roots, output, engine):
        self.roots = roots
        self.output = output
        output.mkdir(parents=True, exist_ok=True)
        self.engine = engine
        self.queue = asyncio.Queue(maxsize=8)
        self.jobs = {}
        self.models = {}
        for path in sorted(output.glob("*.json")):
            try:
                job = json.loads(path.read_text(encoding="utf8"))
                if (isinstance(job, dict) and job.get("id") == path.stem
                        and job.get("status") == "done" and path.with_suffix(".png").is_file()):
                    self.jobs[path.stem] = job
            except (OSError, ValueError):
                LOG.warning("Skipping unreadable record %s", path.name)

    async def inventory(self, request):
        items, gpu = await asyncio.gather(asyncio.to_thread(scan, self.roots),
                                          asyncio.to_thread(gpu_info))
        self.models = {m["id"]: m for m in items}
        public = [{k: v for k, v in m.items() if k != "path"} for m in items]
        return web.json_response(dict(models=public, gpu=gpu))

    async def submit(self, request):
        try:
            args = parameters(await request.json())
        except ValueError as exc:
            return fail(str(exc))
        model = self.models.get(args["model_id"])
        if not model or not model["ready"]:
            return fail(model["reason"] if model else "找不到模型，请刷新列表")
        if self.queue.full():
            return fail("等待队列已满", 429)
        key = uuid.uuid4().hex
        job = dict(**args, id=key, status="queued", progress=0, image_url=None,
                   error=None, created_at=time.time(), model_name=model["name"])
        self.jobs[key] = job
        self.queue.put_nowait((job, model))
        return web.json_response(job, status=202)

    def generate(self, job, model, progress):
        args = {k: job[k] for k in ("prompt", "width", "height", "seed", "steps")}
        image = self.engine.generate(model=model, progress=progress, **args)
        key = job["id"]
        done = dict(job, status="done", progress=1, image_url=f"/outputs/{key}.png")
        metadata = PngInfo()
        metadata.add_itxt("YukiiFrame", json.dumps(done, ensure_ascii=False))
        target = self.output / key
        image.save(target.with_suffix(".part"), format="PNG", pnginfo=metadata)
        target.with_suffix(".part").replace(target.with_suffix(".png"))
        target.with_suffix(".tmp").write_text(json.dumps(done, ensure_ascii=False, indent=2),
                                               encoding="utf8")
        target.with_suffix(".tmp").replace(target.with_suffix(".json"))
        return done

    async def worker(self):
        loop = asyncio.get_running_loop()
        while True:
            job, model = await self.queue.get()
            job["status"] = "running"

            def progress(value, current=job):
                def apply():
                    if current["status"] == "running":
                        current["progress"] = min(value, 0.99)
                loop.call_soon_threadsafe(apply)

            try:
                result = await asyncio.to_thread(self.generate, job.copy(), model, progress)
                job.update(result)
            except Exception as exc:
                LOG.exception("Job %s failed", job["id"])
                job.update(status="error", error=str(exc)[:400] or type(exc).__name__)
            finally:
                self.queue.task_done()

    async def lifetime(self, app):
        self.models = {m["id"]: m for m in await asyncio.to_thread(scan, self.roots)}
        worker = asyncio.create_task(self.worker())
        yield
        worker.cancel()
        await asyncio.gather(worker, return_exceptions=True)

    async def history(self, request):
        items = sorted(self.jobs.values(), key=lambda j: j["created_at"], reverse=True)
        return web.json_response({"jobs": items[:100]})

    async def status(self, request):
        job = self.jobs.get(request.match_info["id"])
        return web.json_response(job) if job else fail("未找到任务", 404)

    async def image(self, request):
        key = request.match_info["id"]
        if self.jobs.get(key, {}).get("status") != "done":
            return fail("未找到图片", 404)
        return web.FileResponse(self.output / f"{key}.png")


async def page(request):
    return web.FileResponse(WEB / (request.match_info.get("file") or "index.html"))


def create_app(roots, output, engine=None):
    app = web.Application(middlewares=[local_only], client_max_size=16384)
    studio = Studio(roots, output, engine or Engine())
    app.cleanup_ctx.append(studio.lifetime)
    app.add_routes([
        web.get("/", page),
        web.get(r"/{file:index\.html|studio\.css|studio\.js}", page),
        web.get("/api/models", studio.inventory),
        web.get("/api/jobs", studio.history),
        web.post("/api/jobs", studio.submit),
        web.get("/api/jobs/{id}", studio.status),
        web.get(r"/outputs/{id:[a-f0-9]{32}}.png", studio.image),
    ])
    return app


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--models", action="append", type=Path, default=[])
    parser.add_argument("--port", type=int, default=7821)
    options = parser.parse_args()
    os.environ["HF_HUB_OFFLINE"] = "1"
    roots = [BASE / "models", *options.models]
    config = BASE / ".local" / "models.json"
    if config.exists():
        roots.extend(Path(p) for p in json.loads(config.read_text(encoding="utf-8-sig")))
    web.run_app(create_app(roots, BASE / "outputs"), host=HOST, port=options.port)
