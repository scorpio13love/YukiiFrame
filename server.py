"""YukiiFrame local studio. No ComfyUI process or remote model service required."""
import argparse
import asyncio
import base64
import io
import json
import logging
import math
import os
import re
import subprocess
import time
import tempfile
import uuid
from collections import OrderedDict
from dataclasses import dataclass, field
from pathlib import Path
from threading import Event

from aiohttp import web
from aiohttp.web_response import ContentCoding
from PIL import Image
from PIL.PngImagePlugin import PngInfo

from catalog import scan
from adapters import Recipes
from engine import Engine, GenerationCancelled
from providers import Providers
import inference_control as inference
import media_audit
import project_bundle
import projects
import templates
import cast
import vault
import render
import run_spec
import runs
import video_engine
import h3_params
import video_info
import waveform

BASE = Path(__file__).resolve().parent
WEB = BASE / "web"
WEB_FILES = """
archive-cues.js archive-diff.js archive-navigation.css archive-navigation.js
archive-preview.css archive-preview.js archive-restore.js archive-review.css archive-review.js
background.css background.js camera.css camera.js captions.js composite.css composite.js cue-plan.js
cutaways.css cutaways.js graph.js imports.js index.html job-progress.css job-progress.js
layout.js library.css library.js media-check.css media-check.js media-requests.js
join-shots.css join-shots.js
models.css models.js motion-takes.css motion-takes.js navigator.css navigator.js
projects.css cards.css results.css
canvas-tools.js canvas-tools.css
group-fold.js group-fold.css multi-ref.js multi-ref.css result-board.js result-board.css
precision.js precision.css cast.js cast.css matrix.js matrix.css retouch.js retouch.css
tracks.css vault.js vault.css frame-pair.js lighthouse.mp4
wire-menu.js wire-menu.css
overlays.css overlays.js replace.css replace.js
roughcut.css roughcut.js runplan.css runplan.js selects.css selects.js strips.css strips.js studio.css studio.js
take-plan.js take-review.css take-review.js
usage-plan.js usage-review.css usage-review.js
conform-plan.js conform.css conform.js
export-dialog.css export-dialog.js export-plan.js export-player.js
retime-plan.js retime.css retime.js
retime-player.js retime-player.css
position-plan.js position-store.js positions.js positions.css
fragment-plan.js fragment-channel.js fragment-dialog.js fragment-dialog.css
template-graph.js template-preview.css template-preview.js templates.css templates.js
story-dialog.css story-dialog.js story-plan.js
rewrite-dialog.css rewrite-dialog.js rewrite-plan.js
prompt-shelf.css prompt-shelf.js
model-presets.css model-presets.js
timeline.css timeline.js transfer.js transitions.js trial-dialog.css trial-dialog.js
trial-graph.js versions.css versions.js workarea.css workarea.js workspace.js
""".split()
WEB_ROUTE = "/{file:" + "|".join(map(re.escape, WEB_FILES)) + "}"
LOG = logging.getLogger("yukii")
HOST = "127.0.0.1"
GPU_WAIT_INTERVAL = 4.0
SUBMISSION_ID = re.compile(r"[0-9a-f]{32}")
EDITOR_ONLY = "当前为仅编辑模式，无法运行本地模型。请切换到 CPU 镜像生成图片，或 GPU 镜像生成图片和视频"


def gpu_info():
    try:
        visible = os.environ.get("CUDA_VISIBLE_DEVICES", "").split(",")[0].strip()
        device = ["-i", visible] if re.fullmatch(r"[0-9]+|GPU-[a-fA-F0-9-]+", visible) else []
        data = subprocess.check_output(
            ["nvidia-smi", *device, "--query-gpu=name,memory.total,memory.free,utilization.gpu",
             "--format=csv,noheader,nounits"], timeout=4, text=True,
            stderr=subprocess.DEVNULL, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        name, total, free, load = (v.strip() for v in data.splitlines()[0].rsplit(",", 3))
        utilization = int(load) if load.isdecimal() and int(load) <= 100 else None
        if not total.isdecimal() or not free.isdecimal():
            return dict(name=name, total_mb=0, free_mb=0, utilization=utilization)
        return dict(name=name, total_mb=int(total), free_mb=int(free), utilization=utilization)
    except (OSError, subprocess.SubprocessError, ValueError, IndexError):
        return dict(name="未检测到 NVIDIA 显卡", total_mb=0, free_mb=0)


def cuda_problem():
    """Check the actual PyTorch runtime, independent of nvidia-smi visibility."""
    try:
        import torch
        if not torch.version.cuda:
            return "SVD 需要支持 CUDA 的 PyTorch，当前版本不支持 CUDA"
        if not torch.cuda.is_available():
            return "SVD 没有可用的 CUDA 设备，请检查显卡驱动或容器的 GPU 配置"
        return ""
    except Exception:
        # The optional video backend must not break the editor on a CPU machine.
        return "无法检测 SVD 的 CUDA 环境，请检查 PyTorch 安装和显卡驱动"


def parameters(data, video=False):
    if not isinstance(data, dict) or not isinstance(data.get("model_id"), str):
        raise ValueError("请选择模型")
    if not video:
        for field in ("image_fit", "video_size", "image_crop"):
            if field in data:
                raise ValueError(f"{field} 仅用于图生视频")
    text = "" if video else data.get("prompt")
    if not video and (not isinstance(text, str) or not 1 <= len(text.strip()) <= 2000):
        raise ValueError("提示词须为 1 到 2000 个字符")
    result = dict(prompt=text.strip(), model_id=data["model_id"])
    if "edit_mask" in data:
        if video or not data.get("image"):
            raise ValueError("局部重绘需要主图")
        result["edit_mask"] = projects.edit_mask(data)
    if "extra_images" in data:
        if video or not data.get("image"):
            raise ValueError("多参考图需要图片生成节点和主图")
        result["extra_images"] = projects.extra_images(data)
        if data["image"] in result["extra_images"]:
            raise ValueError("补充参考图不能与主图重复")
    if video:
        if not data.get("image") and data.get("h3") is not True:
            raise ValueError("图生视频需要一张参考图")
        if data.get("h3") is True:
            if not data.get("image") and not {"image_crop", "end_image", "end_image_crop"}.isdisjoint(data):
                raise ValueError("文生视频不能使用首尾帧参数，请先连接首帧图片")
            options = h3_params.options(data)
            width, height = map(int, options["video_size"].split("x"))
            result.update(width=width, height=height, **options)
            # The canvas retains per-segment settings. Receipts describe the
            # published clip, with one shared picture at each boundary.
            result["segment_frames"] = options["frames"]
            result["frames"] = 1 + (options["frames"] - 1) * options.get("segments", 1)
        else:
            options = video_engine.generation_options(data)
            width, height = video_engine.dimensions(options["video_size"]) if "video_size" in options else video_engine.SIZE
            result.update(width=width, height=height, frames=video_engine.FRAMES, **options)
    for key, default, low, high, unit in (
        ("width", 512, 256, 1024, 64), ("height", 512, 256, 1024, 64),
        ("seed", 0, 0, 2147483647, 1), ("steps", 25 if video else 4, 1, 50, 1)
    ):
        if key in result:
            continue
        val = data.get(key, default)
        if type(val) is not int or not low <= val <= high or val % unit:
            raise ValueError(f"{key} 需要 {low} 到 {high} 之间的整数，间隔 {unit}")
        result[key] = val
    return result


def fail(message, status=400):
    return web.json_response({"error": message}, status=status)


def decode_input(data, *, still_only=False):
    if not isinstance(data, str) or not data.startswith(("data:image/jpeg;base64,", "data:image/png;base64,")):
        raise ValueError("需要 JPEG 或 PNG 参考图")
    raw = base64.b64decode(data.split(",", 1)[1], validate=True)
    try:
        with Image.open(io.BytesIO(raw), formats=("JPEG", "PNG")) as im:
            if max(im.size) > 2048:
                raise ValueError("参考图长边不能超过 2048")
            return run_spec.static_image(im, motion=still_only)
    except (OSError, SyntaxError, Image.DecompressionBombError) as exc:
        raise ValueError("无法读取参考图") from exc


@web.middleware
async def local_only(request, handler):
    if request.host.split(":")[0] not in (HOST, "localhost"):
        return fail("仅限本机访问", 403)
    origin = request.headers.get("Origin")
    if origin and origin != f"http://{request.host}":
        return fail("不支持跨域访问", 403)
    if request.method == "POST" and (request.path == "/api/bundles" or
                                     re.fullmatch(r"/api/projects/[a-f0-9]{32}/recover-bundle", request.path)):
        if request.content_type != "application/zip":
            return fail("请发送 ZIP 项目包", 415)
    elif request.method == "POST" and re.fullmatch(r"/api/projects/[a-f0-9]{32}/recover", request.path):
        if request.content_type != "application/octet-stream":
            return fail("请发送本地原件", 415)
    elif (request.method in ("POST", "PUT") and request.path != "/api/assets"
          and request.content_type != "application/json"):
        return fail("请发送 JSON", 415)
    response = await handler(request)
    if os.name == "nt" and isinstance(response, web.FileResponse):
        # Two paused video readers can occupy Windows TransmitFile and stall
        # unrelated range requests. In our pinned aiohttp, selecting identity
        # uses the bounded, flow-controlled file writer and leaves bytes and
        # Content-Range intact. Keep the choice local to this app's responses.
        response.enable_compression(force=ContentCoding.identity)
    response.headers['X-YukiiFrame'] = '1'
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Cache-Control"] = "no-cache"
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; "
        "style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'"
    )
    return response


@dataclass
class VideoSequence:
    """Only durable background sequences checkpoint uncompressed frames."""
    jobs: list[dict]
    frames: list[Image.Image] = field(default_factory=list)
    checkpoint: Path | None = None


class Studio:
    def __init__(self, roots, output, engine, video, library=None):
        self.roots = roots
        self.output = output
        output.mkdir(parents=True, exist_ok=True)
        self.engine = engine
        self.video = video
        self.providers = Providers(engine, video)
        # Only the event loop mutates jobs and the FIFO. Removing a waiting
        # entry immediately releases its queue slot and reference image.
        self.pending = OrderedDict()
        self.wake = asyncio.Event()
        self.stopping = False
        self.cancel_signal = None
        self.active_sequence = None
        self.jobs = {}
        self.submissions = {}
        self.models = {}
        self.cuda_check = None
        self.editor_only = os.environ.get("YUKII_RUNTIME") == "editor"
        self.library = library or output / ".library"
        self.recipes = Recipes(self.library)
        self.settings_file = self.library / "inference.json"
        self.policy = inference.DEFAULT.copy() if self.editor_only else inference.load(self.settings_file)
        if not self.editor_only and self.policy["profile"] != "auto":
            self.video.set_profile(self.policy["profile"])
        self.activity = self.release_request = None
        self.idle_since = None
        self.gpu_probe = None
        self.gpu_decision = None
        self.probed_at = 0
        for path in sorted(output.glob("*.json")):
            try:
                job = json.loads(path.read_text(encoding="utf8"))
                if not isinstance(job, dict) or job.get("id") != path.stem:
                    continue
                media = path.with_suffix(".mp4" if job.get("mode") in ("img2vid", "txt2vid") else ".png")
                if job.get("status") == "done" and media.is_file() and not media.is_symlink():
                    if job.get("mode") == "img2vid" and not job.get("h3"):
                        # Old MP4 sidecars predate configurable motion and noise.
                        job.setdefault("frames", video_engine.FRAMES)
                        for field, default in video_engine.motion_options({}).items():
                            job.setdefault(field, default)
                    self.jobs[path.stem] = job
                    # Only completed jobs survive restart. Keep the original
                    # positions even when a batch has gaps or is out of order.
                    submission_id, index = job.get("submission_id"), job.get("submission_index")
                    if (isinstance(submission_id, str) and SUBMISSION_ID.fullmatch(submission_id)
                            and type(index) is int and 0 <= index < 4):
                        self.submissions.setdefault(submission_id, {}).setdefault(index, job)
            except (OSError, ValueError):
                LOG.warning("Skipping unreadable record %s", path.name)

    def catalog(self, items):
        if self.editor_only:
            # Mounted model files may be complete, but this image has no torch.
            self.models = {m["id"]: dict(m, ready=False, reason=EDITOR_ONLY) for m in items}
            return
        self.models = {m["id"]: m for m in items}
        self.models.update((m["id"], m) for m in self.recipes.expand(self.models))
        if self.cuda_check is None and any(
                m["ready"] and m.get("capability") == "video" and m.get("kind") != "H3-Video" for m in items):
            # Start once on discovery. No torch import for an empty or image-only
            # library. Rescans share the running probe and the completed result.
            self.cuda_check = asyncio.create_task(asyncio.to_thread(cuda_problem))

    def runtime_model(self, model):
        if model["ready"] and not self.providers.resolve(model):
            return dict(model, ready=False, reason="模型不支持此生成方式")
        if model["ready"] and model.get("capability") == "video" and model.get("kind") != "H3-Video":
            if not self.cuda_check.done():
                return dict(model, ready=False, checking=True, reason="正在检测 CUDA，请稍候")
            if reason := self.cuda_check.result():
                return dict(model, ready=False, reason=reason)
        return model

    def require_model(self, model, has_source, steps=None):
        model = self.runtime_model(model)
        self.providers.mode(model, has_source)
        if model.get("kind") == "P-H3" and steps != 8:
            raise ValueError("P-H3 Image 使用固定的 8 步采样")
        return model

    def loaded_ids(self):
        if self.editor_only:
            return []
        return self.providers.loaded_ids(self.models.values())

    async def device(self, request):
        """Refresh device status without touching the model directories."""
        gpu = (dict(name="仅编辑模式", total_mb=0, free_mb=0) if self.editor_only
               else await asyncio.to_thread(gpu_info))
        return web.json_response(dict(gpu=gpu, loaded=self.loaded_ids()))

    def loaded(self):
        return self.providers.loaded()

    def release_delay(self):
        minutes = self.policy["idle_minutes"]
        if (not minutes or self.activity or self.pending or self.release_request is not None
                or self.idle_since is None or not self.loaded()):
            return None
        return max(0, minutes * 60 - (time.monotonic() - self.idle_since))

    async def inference_status(self, request):
        if self.editor_only:
            return fail(EDITOR_ONLY, 403)
        if request.method == "POST":
            try:
                settings = inference.validate(await request.json())
            except (ValueError, RecursionError) as exc:
                return fail(str(exc) if type(exc) is ValueError else "推理设置格式无效")
            if self.activity or self.pending or self.release_request is not None:
                return fail("请等待推理和模型释放结束后再调整设置", 409)
            if inference.override() and settings["profile"] != self.policy["profile"]:
                return fail("已通过 YUKII_SVD_CHUNK 固定分块", 409)
            if "gpu_guard" in self.policy:
                settings.setdefault("gpu_guard", self.policy["gpu_guard"])
            # Keep this tiny local transaction in one event-loop turn so the
            # worker never observes a half-applied policy.
            try:
                self.video.set_profile(settings["profile"])
            except RuntimeError:
                return fail("视频模型正在使用", 409)
            try:
                inference.save(self.settings_file, settings)
            except OSError:
                self.video.set_profile(self.policy["profile"])
                return fail("无法保存本机推理设置，请检查资料库写入权限", 500)
            self.policy = settings
            self.wake.set()

        # Multiple panels share one short-lived device sample. Generation
        # status, step counts and release timers are always read live.
        gpu = await asyncio.shield(self._gpu_sample())
        active = None
        if self.activity:
            job = self.activity.job
            active = dict(id=job["id"], mode=job["mode"], progress=job["progress"],
                          **self.activity.snapshot())
            if hasattr(self.activity, "budget_gib"):
                active["budget_gib"] = self.activity.budget_gib
            if "gpu_peak_mb" in job:
                active["gpu_peak_mb"] = job["gpu_peak_mb"]
        delay = self.release_delay()
        chunk = getattr(self.video, "active_chunk", None)
        return web.json_response(dict(
            **{"gpu_guard": True, **self.policy}, override=inference.override(),
            active_chunk=chunk if type(chunk) is int else None,
            loaded=self.loaded(), releasing=self.release_request is not None, loaded_ids=self.loaded_ids(),
            release_in=math.ceil(delay) if delay is not None else None,
            queued=len(self.pending), active=active, gpu=gpu))

    async def _watch_h3(self, job):
        # Reuse the device probe. Keep only the aggregate high-water mark
        # in live job memory, never in portable metadata or project files.
        while True:
            await asyncio.sleep(.7)
            sample = await asyncio.shield(self._gpu_sample(fresh=True))
            total, free = sample.get("total_mb"), sample.get("free_mb")
            if type(total) is int and type(free) is int and 0 <= free <= total and total > 0:
                job["gpu_peak_mb"] = max(job.get("gpu_peak_mb", 0), total - free)

    def _gpu_sample(self, *, fresh=False):
        now = time.monotonic()
        if self.gpu_probe is None or (self.gpu_probe.done() and (fresh or now - self.probed_at >= 4)):
            self.probed_at = now
            self.gpu_probe = asyncio.create_task(asyncio.to_thread(gpu_info))
        return self.gpu_probe

    async def start_now(self, request):
        if self.editor_only:
            return fail(EDITOR_ONLY, 403)
        try:
            if await request.json() != {}:
                raise ValueError
        except (ValueError, RecursionError):
            return fail("请仅为当前等待中的任务确认立即运行")
        key = request.match_info["id"]
        if key not in self.jobs:
            return fail("未找到任务", 404)
        if (not self.activity or self.activity.job["id"] != key or self.activity.gpu_wait is None
                or not self.gpu_decision or self.gpu_decision.is_set() or self.cancel_signal.is_set()):
            return fail("此任务已不在等待显卡，请刷新进度", 409)
        self.gpu_decision.set()
        return web.json_response({"started": True})

    async def _wait_for_gpu(self, h3=False):
        # Video inference always unloads the image model. Do this before measuring
        # free memory so our own preceding still cannot hold its follow-up hostage.
        if not h3:
            await asyncio.to_thread(self.providers.unload_if_loaded, "image")
        # H3 streams weights from disk. A reduced budget lets it start sooner
        # on busy desktops while preserving the existing SVD admission policy.
        # Native 720p also needs activation and decode buffers beyond the
        # streamed weights. The per-job override remains available.
        hd = h3 and self.activity.job.get("video_size") == "1280x720"
        gate = inference.GpuWait(9216 if hd else 5120 if h3 else 8192)
        decision = self.gpu_decision = asyncio.Event()
        interrupt = asyncio.create_task(decision.wait())
        try:
            while not self.cancel_signal.is_set() and not decision.is_set():
                sample = self._gpu_sample(fresh=True)
                # A slow driver probe should not delay cancellation or a manual start.
                await asyncio.wait((sample, interrupt), return_when=asyncio.FIRST_COMPLETED)
                if decision.is_set() or self.cancel_signal.is_set():
                    break
                measured = sample.result()
                details = gate.sample(measured)
                if details is None:
                    return measured
                self.activity.wait_for_gpu(details)
                if not h3:
                    await asyncio.to_thread(self.providers.unload_if_loaded, "video")
                await asyncio.wait((interrupt,), timeout=GPU_WAIT_INTERVAL)
            # A manual start must not block on a slow driver probe.
            return self.activity.gpu_wait or {}
        finally:
            interrupt.cancel()
            self.gpu_decision = None
            self.activity.wait_for_gpu(None)

    async def inventory(self, request):
        if self.editor_only:
            items = await asyncio.to_thread(scan, self.roots)
            gpu = dict(name="仅编辑模式", total_mb=0, free_mb=0)
        else:
            items, gpu = await asyncio.gather(asyncio.to_thread(scan, self.roots),
                                              asyncio.to_thread(gpu_info))
        self.catalog(items)
        if self.cuda_check is not None and not self.cuda_check.done():
            # Allow warm checks to resolve without blocking first paint on cold imports.
            await asyncio.wait([self.cuda_check], timeout=.08)
        loaded = self.loaded_ids()
        public = [self.providers.public(self.runtime_model(m), m["id"] in loaded)
                  for m in self.models.values()]
        return web.json_response(dict(models=public, gpu=gpu, editor_only=self.editor_only))

    async def configure_adapter(self, request):
        if self.editor_only:
            return fail(EDITOR_ONLY)
        try:
            data = await request.json()
        except (ValueError, RecursionError):
            return fail("模型组合参数无效")
        if not isinstance(data, dict):
            return fail("模型组合参数无效")
        # Serialize the small local recipe file with inventory changes on the
        # event loop. Do not remove a binding while inference is in flight.
        if "remove_id" in data and (self.activity or self.pending):
            return fail("请等待生成队列结束后再移除组合", 409)
        try:
            key = self.recipes.update(self.models, data)
        except ValueError as exc:
            return fail(str(exc))
        except OSError:
            return fail("未能保存本机模型组合", 500)
        self.catalog([m for m in self.models.values() if not m.get("base_id")])
        return web.json_response({"id": key})

    async def submit_batch(self, request):
        return await self.submit(request, batch=True)

    async def submit_sequence(self, request):
        return await self.submit(request, sequence=True)

    async def submit_motion(self, request):
        return await self.submit(request, motion=True)

    async def submit(self, request, *, batch=False, sequence=False, motion=False):
        if self.editor_only:
            return fail(EDITOR_ONLY)
        try:
            data = await request.json()
            if not isinstance(data, dict) or not isinstance(data.get("model_id"), str):
                return fail("请选择模型")
            if not motion and ("axis" in data or "values" in data):
                return fail("运动试拍请使用 /api/jobs/motion")
            if not sequence and ("segment_count" in data or ("segments" in data and data.get("h3") is not True)):
                return fail("连续图生视频请使用 /api/jobs/sequence 并指定 count")
            submission_id = data.get("submission_id")
            if "submission_id" in data:
                if not isinstance(submission_id, str) or not SUBMISSION_ID.fullmatch(submission_id):
                    return fail("submission_id 须为 32 位小写十六进制字符")
                if submission_id in self.submissions:
                    return fail("该提交编号已存在，请查询原任务", 409)
            model = self.models.get(data["model_id"])
            if not model:
                return fail("找不到模型，请刷新列表")
            h3_params.validate_binding(model, data)
            if model.get("kind") == "H3-Video" and (motion or sequence):
                return fail("H3 分段请在普通任务中设置段数，不支持 SVD 试拍或接续接口")
            count = 1
            if batch or sequence or motion:
                count = data.get("count")
                if type(count) is not int or not 2 <= count <= 4:
                    return fail("count 须为 2 到 4 之间的整数")
                if batch and model.get("capability", "image") != "image":
                    return fail("批量生成仅支持图片模型")
                if sequence and model.get("capability") != "video":
                    return fail("连续图生视频仅支持视频模型")
                if motion and model.get("capability") != "video":
                    return fail("运动试拍仅支持视频模型")
            if model.get("kind") == "P-H3":
                data.setdefault("steps", 8)
            model = self.require_model(model, "image" in data, data.get("steps"))
            video = model.get("capability") == "video"
            args = parameters(data, video)
            model = await self.with_end_image(model, args)
            variants = None
            if motion:
                axis, values = data.get("axis"), data.get("values")
                if axis not in ("motion_bucket_id", "noise_aug_strength", "seed"):
                    return fail("axis 须为 motion_bucket_id、noise_aug_strength 或 seed")
                if not isinstance(values, list) or len(values) != count:
                    return fail("values 数量须与 count 相同")
                # Validate every variant with the single-video contract before
                # decoding or reserving any slots. No implicit seed increment.
                variants = [parameters({**data, axis: value}, video=True) for value in values]
                if len({variant[axis] for variant in variants}) != count:
                    return fail("运动试拍参数不能重复")
                submission_id = submission_id or uuid.uuid4().hex
            source = None
            if "image" in data:
                if not video:
                    strength = data.get("strength", .65)
                    if type(strength) not in (float, int) or not .1 <= strength <= 1:
                        raise ValueError("重绘强度范围为 0.1 至 1")
                    args["strength"] = strength
                reference = data["image"]
                if isinstance(reference, str) and reference.startswith("/"):
                    source = await asyncio.to_thread(run_spec.load_image, self.library, self.output,
                                                     reference, motion=motion)
                elif motion:
                    source = await asyncio.to_thread(decode_input, reference, still_only=True)
                else:
                    source = await asyncio.to_thread(decode_input, reference)
        except web.HTTPRequestEntityTooLarge:
            return fail("参考图过大，请缩小后重试", 413)
        except ValueError as exc:
            return fail(str(exc))
        # Decoding may yield to a duplicate request. No awaits between these
        # final checks and registering the entire submission with the worker.
        if submission_id in self.submissions:
            return fail("该提交编号已存在，请查询原任务", 409)
        if len(self.pending) + count > 8:
            return fail("等待队列空位不足" if count > 1 else "等待队列已满", 429)
        jobs = self.enqueue(model, args, source, count, submission_id, sequence=sequence, variants=variants)
        return web.json_response({"jobs": jobs} if count > 1 else jobs[0], status=202)

    async def with_end_image(self, model, args):
        if "edit_mask" in args:
            mask = await asyncio.to_thread(run_spec.load_mask, self.library, self.output, args["edit_mask"])
            model = dict(model, edit_mask=mask)
        if "extra_images" in args:
            if model.get("kind") != "P-H3":
                raise ValueError("仅 P-H3 Image 支持多参考图")
            refs = [await asyncio.to_thread(run_spec.load_image, self.library, self.output, url)
                    for url in args["extra_images"]]
            return dict(model, extra_sources=refs)
        # Snapshot the final reference before accepting the job. Do not put
        # the decoded pixels into a receipt or mutate the shared catalogue.
        if "end_image" not in args:
            return model
        end = await asyncio.to_thread(run_spec.load_image, self.library, self.output,
                                      args["end_image"], motion=True)
        return dict(model, end_source=end)

    def enqueue(self, model, args, source, count, submission_id, *, sequence=False,
                offset=0, frames=None, checkpoint=None, variants=None):
        """Caller has reserved capacity for count-offset jobs in this event-loop turn."""
        mode = self.providers.mode(model, source is not None)
        jobs = []
        for index in range(offset, count):
            job = dict(variants[index] if variants else args,
                       id=uuid.uuid4().hex, mode=mode, status="queued", progress=0,
                       image_url=None, video_url=None, error=None, created_at=time.time(),
                       model_name=model["name"], cancel_requested=False)
            seed = (args["seed"] + index) % (1 << 31)
            if sequence:
                job.update(segment_seed=seed, segments=index + 1, segment_count=count,
                           frames=video_engine.FRAMES + index * (video_engine.FRAMES - 1))
            elif not variants:
                job["seed"] = seed
            if submission_id is not None:
                job.update(submission_id=submission_id, submission_index=index)
            jobs.append(job)
        state = VideoSequence(jobs, frames or [], checkpoint) if sequence else None
        if submission_id is not None:
            self.submissions.setdefault(submission_id, {}).update(enumerate(jobs, offset))
        for job in jobs:
            self.jobs[job["id"]] = job
            self.pending[job["id"]] = (model, source, state)
        self.wake.set()
        return jobs

    def _cancel(self, job):
        if job["status"] not in ("queued", "running"):
            return
        state = self.active_sequence if job["status"] == "running" else self.pending[job["id"]][2]
        for member in state.jobs if state else [job]:
            self._cancel_one(member)

    def _cancel_one(self, job):
        if job["status"] == "queued":
            self.pending.pop(job["id"], None)
            job.update(status="cancelled", cancel_requested=True)
        elif job["status"] == "running":
            job["cancel_requested"] = True
            self.cancel_signal.set()
            if self.gpu_decision:
                self.gpu_decision.set()

    async def cancel(self, request):
        job = self.jobs.get(request.match_info["id"])
        if job is None:
            return fail("未找到任务", 404)
        if job["status"] not in ("queued", "running", "cancelled"):
            return fail("任务已结束，无法取消", 409)
        self._cancel(job)
        return web.json_response(job, status=202 if job["status"] == "running" else 200)

    async def submission(self, request):
        members = self.submissions.get(request.match_info["submission_id"])
        if not members:
            return fail("未找到该提交编号的任务", 404)
        jobs = [members[index] for index in sorted(members)]
        if request.method == "POST":
            # One event-loop turn: no queued sibling can start between calls.
            for job in jobs:
                self._cancel(job)
        return web.json_response({"jobs": jobs})

    def _video_frames(self, job, model, source, progress, sequence):
        previous = sequence.frames if sequence else []
        frames = self.providers.generate(model, job, previous[-1] if previous else source, progress)
        progress(1.0)
        size = (job["width"], job["height"])
        if len(frames) != video_engine.FRAMES or any(f.size != size for f in frames):
            raise ValueError("SVD 视频帧数或分辨率有误")
        # The boundary is represented by the last frame of the preceding
        # segment. Never re-decode a compressed MP4 as the next input.
        cumulative = previous + frames[1:] if previous else frames
        if len(cumulative) != job["frames"]:
            raise ValueError("连续图生视频缺少前序帧")
        if sequence:
            sequence.frames = cumulative
        return cumulative

    def generate(self, job, model, source, progress, stage, sequence=None):
        key = job["id"]
        target = stage / key
        done = dict(job, status="done", progress=1)
        if source is not None:
            done["input_url"] = f"/outputs/{key}.input.png"
        if job["mode"] in ("img2vid", "txt2vid"):
            if job.get("h3"):
                self.providers.generate(model, job, source, progress, target=target.with_suffix(".mp4"))
            else:
                ffmpeg, _ = render.tools()
                frames = self._video_frames(job, model, source, progress, sequence)
                render.encode_video(ffmpeg, frames, target.with_suffix(".mp4"), job["fps"])
                if sequence and sequence.checkpoint and job["segments"] < job["segment_count"]:
                    runs.checkpoint(sequence.checkpoint, job, frames)
            done["video_url"] = f"/outputs/{key}.mp4"
        else:
            image = self.providers.generate(model, job, source, progress)
            if "edit_mask" in job:
                image = run_spec.blend_edit(source, image, model["edit_mask"])
            done["image_url"] = f"/outputs/{key}.png"
            metadata = PngInfo()
            metadata.add_itxt("YukiiFrame", json.dumps(done, ensure_ascii=False))
            image.save(target.with_suffix(".png"), format="PNG", pnginfo=metadata)
        if source is not None:
            source.save(stage / f"{key}.input.png")
        target.with_suffix(".json").write_text(json.dumps(done, ensure_ascii=False, indent=2),
                                                encoding="utf8")
        return done

    async def worker(self):
        loop = asyncio.get_running_loop()
        while not self.stopping or self.release_request is not None:
            # This worker is the only owner of both engines. New jobs can be
            # accepted during unload, but cannot start until both engines return.
            if self.release_request is not None:
                await self._release()
                continue
            if not self.pending:
                self.wake.clear()
                delay = self.release_delay()
                if delay is None:
                    await self.wake.wait()
                elif delay > 0:
                    try:
                        await asyncio.wait_for(self.wake.wait(), delay)
                    except asyncio.TimeoutError:
                        pass  # Recheck the queue and current preferences first.
                else:
                    self.release_request = loop.create_future()
                continue
            key, (model, source, sequence) = self.pending.popitem(last=False)
            job = self.jobs[key]
            signal = self.cancel_signal = Event()
            self.active_sequence = sequence
            job["status"] = "running"

            def check_cancel(stop=signal):
                if stop.is_set():
                    raise GenerationCancelled()

            self.activity = inference.Activity(job, check_cancel)
            self.idle_since = None
            try:
                h3 = model.get("kind") in ("H3-Video", "P-H3")
                if h3:
                    # Both sd-cli providers need a fresh device measurement
                    # after any resident Diffusers components have been released.
                    await asyncio.to_thread(self.providers.unload_if_loaded, "video")
                    await asyncio.to_thread(self.providers.unload_if_loaded, "image")
                if (h3 or job["mode"] == "img2vid") and self.policy.get("gpu_guard", True):
                    sample = await self._wait_for_gpu(h3)
                    check_cancel()
                elif h3:
                    sample = await asyncio.shield(self._gpu_sample(fresh=True))
                    check_cancel()
                if h3:
                    budget = inference.h3_budget(sample, self.policy["profile"])
                    if model.get("vae_precision") == "INT8":
                        budget = min(budget, 5)
                    if job.get("h3") and job.get("video_size") == "1280x720":
                        budget = min(budget, 4)
                    self.activity.budget_gib = budget
                    model = dict(model, budget_gib=budget)
                    if job.get("h3") and job.get("segments", 1) > 1:
                        model.update(h3_checkpoint_dir=self.library / "h3-checkpoints", h3_commit=[])
                with tempfile.TemporaryDirectory(dir=self.output) as tmp:
                    stage = Path(tmp)
                    watcher = asyncio.create_task(self._watch_h3(job)) if job.get("h3") else None
                    try:
                        result = await asyncio.to_thread(self.generate, job.copy(), model, source,
                                                         self.activity, stage, sequence)
                    finally:
                        if watcher:
                            watcher.cancel()
                            await asyncio.gather(watcher, return_exceptions=True)
                    # Cancellation may arrive after the final step, during
                    # encoding or saving. Commit without yielding, metadata last.
                    if signal.is_set():
                        raise GenerationCancelled()
                    suffixes = [".mp4" if result["video_url"] else ".png"]
                    if source is not None:
                        suffixes.append(".input.png")
                    published = []
                    try:
                        for suffix in [*suffixes, ".json"]:
                            path = self.output / (key + suffix)
                            (stage / path.name).replace(path)
                            published.append(path)
                    except OSError:
                        # Never leave partial outputs when the metadata or a
                        # reference fails to publish.
                        for path in published:
                            try:
                                path.unlink(missing_ok=True)
                            except OSError:
                                LOG.warning("Could not remove incomplete %s", path.name, exc_info=True)
                        raise
                    job.update(result)
                    for clear in model.get("h3_commit", ()):
                        await asyncio.to_thread(clear)
            except GenerationCancelled:
                job.update(status="cancelled", cancel_requested=True)
            except Exception as exc:
                if signal.is_set():
                    job.update(status="cancelled", cancel_requested=True)
                else:
                    LOG.exception("Job %s failed", job["id"])
                    job.update(status="error", error=str(exc)[:400] or type(exc).__name__)
            finally:
                if sequence and job["status"] != "done":
                    for member in sequence.jobs:
                        self._cancel_one(member)
                self.active_sequence = sequence = None
                source = None
                self.cancel_signal = None
                self.activity = None
                self.idle_since = time.monotonic()

    async def lifetime(self, app):
        self.catalog(await asyncio.to_thread(scan, self.roots))
        if self.editor_only:
            yield
            return
        worker = asyncio.create_task(self.worker())
        yield
        self.stopping = True
        self.pending.clear()
        if self.cancel_signal is not None:
            self.cancel_signal.set()
        if self.gpu_decision:
            self.gpu_decision.set()
        self.wake.set()
        await worker

    async def history(self, request):
        items = sorted(self.jobs.values(), key=lambda j: j["created_at"], reverse=True)
        if self.activity and self.activity.gpu_wait:
            items = [dict(job, activity=self.activity.snapshot()) if job is self.activity.job else job
                     for job in items[:100]]
        return web.json_response({"jobs": items[:100]})

    async def status(self, request):
        job = self.jobs.get(request.match_info["id"])
        if not job:
            return fail("未找到任务", 404)
        if self.activity and self.activity.job is job:
            job = dict(job, activity=self.activity.snapshot())
        elif job["status"] == "queued":
            ahead = list(self.pending).index(job["id"]) + int(self.activity is not None)
            job = dict(job, activity=dict(stage="queued", ahead=ahead, step=0, steps=inference.total_steps(job),
                                          elapsed=max(0, int(time.time() - job["created_at"])), quiet=0))
        return web.json_response(job)

    async def _release(self):
        try:
            released = await asyncio.to_thread(self.providers.unload)
            self.release_request.set_result(released)
            self.idle_since = None
            self.probed_at = 0
        except Exception:
            LOG.exception("Model release failed")
            self.release_request.set_result(None)
            self.idle_since = time.monotonic()
        finally:
            self.release_request = None

    async def unload(self, request):
        if self.editor_only:
            return web.json_response({"released": False})
        if self.activity or self.pending or self.stopping:
            return fail("请等待生成队列结束后再释放模型", 409)
        if self.release_request is None:
            self.release_request = asyncio.get_running_loop().create_future()
            self.wake.set()
        released = await asyncio.shield(self.release_request)
        if released is None:
            return fail("无法释放本机模型，请稍后再试", 500)
        return web.json_response({"released": released})

    def published(self, key, suffix):
        job = self.jobs.get(key, {})
        field = {"png": "image_url", "input.png": "input_url", "mp4": "video_url"}[suffix]
        return job.get("status") == "done" and bool(job.get(field))

    async def media(self, request):
        key = request.match_info["id"]
        suffix = request.match_info["suffix"]
        path = self.output / f"{key}.{suffix}"
        if not self.published(key, suffix) or path.is_symlink() or not path.is_file():
            return fail("未找到媒体文件", 404)
        return web.FileResponse(path)


async def page(request):
    return web.FileResponse(WEB / (request.match_info.get("file") or "index.html"))


async def health(request):
    # Startup finishes before aiohttp accepts requests. No device or path data.
    return web.json_response({"status": "ok", "service": "YukiiFrame"})


def create_app(roots, output, engine=None, library=None, video=None):
    app = web.Application(middlewares=[local_only], client_max_size=8 * 1024 * 1024)
    studio = Studio(roots, output, engine or Engine(), video or video_engine.VideoEngine(), library)
    app.cleanup_ctx.append(studio.lifetime)
    app.add_routes([
        web.get("/", page),
        web.get("/api/health", health),
        web.get(WEB_ROUTE, page),
        web.get("/api/device", studio.device),
        web.get("/api/inference", studio.inference_status),
        web.post("/api/inference", studio.inference_status),
        web.get("/api/models", studio.inventory),
        web.post("/api/models/adapters", studio.configure_adapter),
        web.post("/api/unload", studio.unload),
        web.get("/api/jobs", studio.history),
        web.post("/api/jobs", studio.submit),
        web.post("/api/jobs/batch", studio.submit_batch),
        web.post("/api/jobs/motion", studio.submit_motion),
        web.post("/api/jobs/sequence", studio.submit_sequence),
        web.get("/api/jobs/submissions/{submission_id}", studio.submission),
        web.post("/api/jobs/submissions/{submission_id}/cancel", studio.submission),
        web.post("/api/jobs/{id}/cancel", studio.cancel),
        web.post("/api/jobs/{id}/start-now", studio.start_now),
        web.get("/api/jobs/{id}", studio.status),
        web.get(r"/outputs/{id:[a-f0-9]{32}}.{suffix:png|input\.png|mp4}", studio.media),
    ])
    if library is None:
        library = output / ".library"
    projects.install(app, library)
    app.add_routes(templates.routes(library))
    app.add_routes(cast.routes(library))
    app.add_routes(vault.routes(library, output, studio.published))
    runs.install(app, studio, library, parameters)
    project_bundle.install(app, library, output)
    media_audit.install(app, library, output, studio.published)
    render.install(app, library, output)
    waveform.install(app, library)
    video_info.install(app, library, output)
    return app


if __name__ == "__main__":
    home = os.environ.get("YUKII_EDITOR_HOME") if os.environ.get("YUKII_RUNTIME") == "editor" else None
    data_root = Path(home).resolve() if home else BASE
    parser = argparse.ArgumentParser()
    parser.add_argument("--models", action="append", type=Path, default=[])
    parser.add_argument("--port", type=int, default=7822 if home else 7821)
    parser.add_argument("--container", action="store_true",
                        help="容器内监听所有 IPv4 接口。宿主机请只绑定回环地址。")
    options = parser.parse_args()
    os.environ["HF_HUB_OFFLINE"] = "1"
    roots = [data_root / "models", *options.models]
    config = data_root / ".local" / "models.json"
    if config.exists():
        roots.extend(Path(p) for p in json.loads(config.read_text(encoding="utf-8-sig")))
    web.run_app(create_app(roots, data_root / "outputs", library=data_root / ".local" / "library"),
                host="0.0.0.0" if options.container else HOST, port=options.port)
