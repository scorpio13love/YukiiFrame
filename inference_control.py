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
    if not isinstance(data, dict) or data.keys() != DEFAULT.keys():
        raise ValueError("请同时指定显存策略和空闲释放时间")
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


def report_step(progress, value, index, count):
    """Plain callback users still receive just a fraction, as before."""
    if isinstance(progress, Activity):
        progress(value, index + 1, count)
    else:
        progress(value)


class Activity:
    """Only the event loop mutates public job state. Never persist live timing data."""
    def __init__(self, job, check_cancel):
        self.job = job
        self.check_cancel = check_cancel
        self.loop = asyncio.get_running_loop()
        self.started = self.updated = time.monotonic()
        self.stage = "loading"
        self.step, self.steps = 0, job["steps"]

    def __call__(self, value, step=0, steps=0):
        self.check_cancel()
        self.loop.call_soon_threadsafe(self._update, value, step, steps)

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
        scale = .95 if self.job["mode"] == "img2vid" else .99
        self.job["progress"] = min(scale * value, .99)

    def snapshot(self):
        now = time.monotonic()
        return dict(stage="cancelling" if self.job.get("cancel_requested") else self.stage,
                    step=self.step, steps=self.steps, elapsed=int(now - self.started),
                    quiet=int(now - self.updated))
