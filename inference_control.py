"""Machine-local inference preferences and transient worker telemetry."""
import asyncio
import json
import logging
import os
from pathlib import Path
import tempfile
import time


PROFILES = {"auto": None, "lean": 1, "balanced": 2}
IDLE_MINUTES = (0, 1, 5, 15, 30)
DEFAULT = {"profile": "auto", "idle_minutes": 5}


def validate(data):
    if not isinstance(data, dict) or data.keys() - {"gpu_guard"} != DEFAULT.keys():
        raise ValueError("请同时指定显存策略和空闲释放时间")
    if type(data.get("gpu_guard", True)) is not bool:
        raise ValueError("请选择是否在显卡繁忙时等待")
    if not isinstance(data["profile"], str) or data["profile"] not in PROFILES:
        raise ValueError("显存策略无效")
    if type(data["idle_minutes"]) is not int or data["idle_minutes"] not in IDLE_MINUTES:
        raise ValueError("请选择支持的空闲释放时间")
    return dict(data)


def load(path):
    try:
        if path.is_symlink() or path.stat().st_size > 1024:
            raise ValueError("invalid settings file")
        return validate(json.loads(path.read_text(encoding="utf-8")))
    except FileNotFoundError:
        pass
    except (OSError, ValueError, RecursionError):
        logging.getLogger("yukii").warning("Using default inference preferences")
    return DEFAULT.copy()


def save(path, settings):
    """Publish both fields atomically, separate from projects and their portable archives."""
    data = json.dumps(validate(settings), separators=(",", ":"))
    f = tempfile.NamedTemporaryFile(dir=path.parent, delete=False)
    tmp = Path(f.name)
    try:
        with f:
            f.write(data.encode("utf-8"))
        tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)


def override():
    value = os.environ.get("YUKII_SVD_CHUNK")
    return int(value) if value in ("1", "2", "7") else None


def h3_budget(gpu, profile):
    """Leave headroom for the driver, decode buffers and concurrent desktop use."""
    limit = {"lean": 4, "balanced": 6}.get(profile, 7)
    free = gpu.get("free_mb")
    if type(free) is not int or free <= 0:
        return min(limit, 4)
    return max(1, min(limit, (free - 1536) // 1024))


class GpuWait:
    """Fresh admission decision per video. Only aggregate device statistics are needed."""
    def __init__(self, threshold=8192):
        self.threshold = threshold
        self.need_usage = self.need_memory = False
        self.clear = self.missed = 0

    def sample(self, gpu):
        """Return None to admit the job, otherwise report why it is held."""
        total, free, usage = (gpu.get(k) for k in ("total_mb", "free_mb", "utilization"))
        if type(total) is not int or total <= 0 or type(free) is not int or not 0 <= free <= total:
            total = free = None
        if type(usage) is not int or not 0 <= usage <= 100:
            usage = None
        # GPUs with less than 8 GiB can still pass the check.
        required = min(self.threshold, (4 * total + 4) // 5) if total else None
        busy = usage is not None and usage >= (71 if self.need_usage else 85)
        low = free is not None and free < required
        if busy or low:
            self.need_usage |= busy
            self.need_memory |= low
            self.missed = self.clear = 0
            reason = "both" if busy and low else "busy" if busy else "memory"
        elif not self.need_memory and not self.need_usage:
            # A working CUDA setup must not require nvidia-smi.
            return None
        elif (self.need_usage and usage is None) or (self.need_memory and free is None):
            self.missed += 1
            self.clear = 0
            if self.missed >= 3:
                return None
            reason = "checking"
        else:
            self.missed = 0
            self.clear += 1
            if self.clear >= 2:
                return None
            reason = "recovering"
        return dict(reason=reason, total_mb=total, free_mb=free, utilization=usage,
                    required_mb=required, clear_samples=self.clear, required_samples=2)


def report_step(progress, value, index, count):
    """Plain callback users still receive just a fraction, as before."""
    if isinstance(progress, Activity):
        progress(value, index + 1, count)
    else:
        progress(value)


def total_steps(job):
    return job["steps"] * (job.get("segments", 1) if job.get("h3") else 1)


class Activity:
    """Only the event loop mutates public job state. Never persist live timing data."""
    def __init__(self, job, check_cancel):
        self.job = job
        self.check_cancel = check_cancel
        self.loop = asyncio.get_running_loop()
        self.started = self.updated = time.monotonic()
        self.stage = "loading"
        self.step, self.steps = 0, total_steps(job)
        self.gpu_wait = None

    def wait_for_gpu(self, details):
        self.gpu_wait = details
        self.stage = "waiting_gpu" if details else "loading"
        self.updated = time.monotonic()
        if not details:
            self.started = self.updated

    def __call__(self, value, step=0, steps=0):
        self.check_cancel()
        self.loop.call_soon_threadsafe(self._update, value, step, steps)

    def h3_checkpoint(self, completed, resumed):
        # Persist only counts in the live receipt, never paths or recipe hashes.
        self.loop.call_soon_threadsafe(self.job.update, dict(h3_completed=completed, h3_resumed=resumed))

    def _update(self, value, step, steps):
        if self.job["status"] != "running" or self.job.get("cancel_requested"):
            return
        self.updated = time.monotonic()
        if steps:
            self.step, self.steps = step, steps
        if value >= 1:
            self.stage = "saving"
        elif step and step == steps:
            self.stage = "decoding"
        elif value >= .1:
            self.stage = "sampling"
        scale = .95 if self.job["mode"] in ("img2vid", "txt2vid") else .99
        self.job["progress"] = min(scale * value, .99)

    def snapshot(self):
        now = time.monotonic()
        state = dict(stage="cancelling" if self.job.get("cancel_requested") else self.stage,
                     step=self.step, steps=self.steps, elapsed=int(now - self.started),
                     quiet=int(now - self.updated))
        if state["stage"] == "waiting_gpu":
            state["gpu_wait"] = self.gpu_wait
        return state
