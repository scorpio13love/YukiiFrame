"""Durable project runs. The saved graph is read once; only collection edits the canvas."""
import asyncio
import json
import logging
import os
from pathlib import Path
import re
import tempfile
import time
import uuid

from aiohttp import web
from PIL import Image

import projects
from run_spec import build_steps, load_image
from video_engine import FRAMES
import h3_params

LOG = logging.getLogger("yukii.runs")
KEY = re.compile("[0-9a-f]{32}")
STOPPING = {"pausing", "cancelling"}
ACTIVE = {"queued", "running"} | STOPPING
TERMINAL = {"done", "cancelled", "failed"}


def _key(value):
    if not isinstance(value, str) or not KEY.fullmatch(value):
        raise ValueError("任务或项目编号无效")
    return value


def _part(directory, submission, index):
    return directory / f"{_key(submission)}.{index}.rgb"


def checkpoint(directory, job, frames):
    """Write only the new frames, before publishing the matching job sidecar."""
    index = job["submission_index"]
    path = _part(directory, job["submission_id"], index)
    stream = tempfile.NamedTemporaryFile(dir=directory, suffix=".tmp", delete=False)
    temp = Path(stream.name)
    try:
        with stream:
            new_frames = FRAMES - 1 if index else FRAMES
            for frame in frames[-new_frames:]:
                stream.write(frame.convert("RGB").tobytes())
            stream.flush()
            os.fsync(stream.fileno())
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)


def _restore_frames(directory, submission, offset, args):
    if not offset:
        return []
    size = args["width"], args["height"]
    nbytes = size[0] * size[1] * 3
    frames = []
    try:
        for index in range(offset):
            path = _part(directory, submission, index)
            count = FRAMES - 1 if index else FRAMES
            if path.is_symlink() or path.stat().st_size != count * nbytes:
                raise ValueError
            with path.open("rb") as stream:
                for _ in range(count):
                    frames.append(Image.frombytes("RGB", size, stream.read(nbytes)))
    except (OSError, ValueError) as exc:
        raise ValueError("续拍帧缺失，可收取已完成版本后重新创建续拍") from exc
    return frames


class Conflict(ValueError):
    pass


class Runs:
    def __init__(self, studio, root, parameters):
        self.studio = studio
        self.root = root
        self.directory = projects._directory(root, "runs")
        self.directory.mkdir(exist_ok=True)
        self.parameters = parameters
        self.records = {}
        self.tasks = set()
        self.lock = asyncio.Lock()
        self.closing = False

    def _jobs(self, step):
        receipt = self.studio.submissions.get(step["submission"], {})
        return [receipt[i] for i in range(step["count"]) if i in receipt]

    def _done(self, step):
        # Count a contiguous prefix only. Each step owns a stable submission
        # id assigned before inference, including across a process restart.
        completed = []
        for job in self._jobs(step):
            if job["submission_index"] != len(completed) or job["status"] != "done":
                break
            completed.append(job)
        return completed

    def _complete(self, record):
        return all(len(self._done(step)) == step["count"] for step in record["steps"])

    def _remember(self, record):
        for step in record["steps"]:
            ids = [job["id"] for job in self._done(step)]
            # Never forget a missing receipt just because a restart found
            # fewer files. _validate must still reject that resume.
            saved = step.get("saved", [])
            if ids[:len(saved)] == saved:
                step["saved"] = ids

    def _public(self, record, detail=False):
        summary = {k: record[k] for k in ("id", "project_id", "title", "version", "created_at",
                                          "status", "error", "collected", "targets")}
        summary.update(available=0, steps=[])
        if record["status"] in ("pausing", "paused"):
            summary["pause_reason"] = record.get("pause_reason", "restart")
        for step in record["steps"]:
            row = {k: step[k] for k in ("id", "title", "video", "count")}
            completed = self._done(step)
            jobs = self._jobs(step)
            count = len(completed)
            progress = float(count)
            status = "waiting"
            if count == step["count"]:
                status = "done"
            elif record["status"] == "cancelled":
                status = "cancelled"
            elif record["status"] == "failed" and step["id"] == record.get("current"):
                status = "failed"
            elif record["status"] in ACTIVE and step["id"] == record.get("current"):
                status = "running"
                if len(jobs) > count:
                    progress += jobs[count].get("progress", 0)
                    activity = self.studio.activity
                    if activity and activity.job is jobs[count] and activity.gpu_wait:
                        row["activity"] = activity.snapshot()
            row.update(status=status, progress=progress / step["count"], completed=count)
            if detail:
                row["results"] = [dict(job=job, params=step["params"]) for job in completed]
                if step["video"]:
                    row["sourceCut"] = step.get("sourceCut")
            summary["available"] += count
            summary["steps"].append(row)
        return summary

    def _write(self, record):
        path = self.directory / (_key(record["id"]) + ".json")
        projects._write_json(path, record)
        if record["status"] in {"done", "cancelled", "paused"} or record["collected"]:
            for step in record["steps"]:
                # A cancelled encode may have staged RGB bytes before its job
                # sidecar was published. Keep only a resumable completed prefix.
                saved = len(step.get("saved", []))
                keep = saved if record["status"] == "paused" and saved < step["count"] else 0
                for index in range(keep, step["count"] - 1):
                    try:
                        _part(self.directory, step["submission"], index).unlink(missing_ok=True)
                    except OSError:
                        LOG.warning("Could not remove an unused video checkpoint")

    def _restore(self):
        for path in self.directory.glob("*.json"):
            if path.is_symlink() or not KEY.fullmatch(path.stem):
                continue
            try:
                item = json.loads(path.read_text(encoding="utf-8"))
                if _key(item["id"]) != path.stem or not item["steps"]:
                    continue
                _key(item["project_id"])
                for step in item["steps"]:
                    _key(step["submission"])
                    if type(step["count"]) is not int or not 1 <= step["count"] <= 4:
                        raise ValueError
                if item["status"] in ACTIVE:
                    self._remember(item)
                    status = item["status"]
                    if self._complete(item):
                        item["status"] = "done"
                    else:
                        item["status"] = "cancelled" if status == "cancelling" else "paused"
                    if item["status"] == "paused":
                        item["pause_reason"] = "manual" if status == "pausing" else "restart"
                    else:
                        item.pop("pause_reason", None)
                    self._write(item)
                self._public(item)
                self.records[item["id"]] = item
            except (KeyError, ValueError, TypeError, OSError):
                LOG.warning("Skipping unreadable background run %s", path.name)

    async def lifetime(self, app):
        await asyncio.to_thread(self._restore)
        yield
        # This context is unwound before Studio stops its FIFO.
        self.closing = True
        for record in self.records.values():
            if record["status"] in ACTIVE:
                self._cancel_jobs(record)
        if self.tasks:
            await asyncio.gather(*self.tasks)

    def _cancel_jobs(self, record):
        for step in record["steps"]:
            for job in self._jobs(step):
                self.studio._cancel(job)

    def _model(self, step):
        model = self.studio.models.get(step["params"]["model_id"])
        if not model or (model.get("capability") == "video") != step["video"]:
            raise ValueError("请为节点选择本机可用的对应模型")
        h3_params.validate_binding(model, step["params"])
        if "extra_images" in step["params"] and model.get("kind") != "P-H3":
            raise ValueError("仅 P-H3 Image 支持多参考图")
        return self.studio.require_model(model, "url" in step["params"], step["params"].get("steps"))

    def _args(self, step):
        params = step["params"]
        args = self.parameters(dict(params, image="url" in params), step["video"])
        if "strength" in params:
            args["strength"] = params["strength"]
        return args

    def _admit(self, project_id):
        if self.closing or self.studio.editor_only:
            raise ValueError("当前服务无法启动后台生成")
        busy = [item for item in self.records.values() if item["status"] in ACTIVE]
        if any(item["project_id"] == project_id for item in busy):
            raise Conflict("该项目已有后台任务，请先完成或取消")
        if len(busy) >= 8:
            raise Conflict("后台任务已满，请稍后重试")

    async def _validate(self, steps):
        checked = set()
        for step in steps:
            completed = [job["id"] for job in self._done(step)]
            saved = step.get("saved", [])
            if completed[:len(saved)] != saved or any(
                    j["status"] == "done" and j["submission_index"] >= len(completed) for j in self._jobs(step)):
                raise Conflict("已完成的版本或回执缺失，请检查输出目录，避免重复推理")
            if len(completed) == step["count"]:
                continue
            self._model(step)
            self._args(step)
            mask = step["params"].get("edit_mask")
            if mask and ("mask", mask) not in checked:
                await asyncio.to_thread(run_spec.load_mask, self.root, self.studio.output, mask)
                checked.add(("mask", mask))
            for url in step["params"].get("extra_images", []):
                if url not in checked:
                    await asyncio.to_thread(load_image, self.root, self.studio.output, url)
                    checked.add(url)
            end = step["params"].get("end_image")
            if end and ("end", end) not in checked:
                await asyncio.to_thread(load_image, self.root, self.studio.output, end, motion=True)
                checked.add(("end", end))
            url = step["params"].get("url")
            if url and url not in checked:
                await asyncio.to_thread(load_image, self.root, self.studio.output, url)
                checked.add(url)

    async def _start(self, record):
        ready = dict(record, status="queued", error="", current=None)
        ready.pop("pause_reason", None)
        await asyncio.to_thread(self._write, ready)
        self.records[ready["id"]] = ready
        task = asyncio.create_task(self._run(ready))
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)
        return ready

    async def _submit(self, data):
        rid, pid = _key(data.get("id")), _key(data.get("project_id"))
        version, ids = data.get("version"), data.get("steps")
        targets = data.get("targets", ids)
        if type(version) is not int:
            raise ValueError("请先保存项目")
        if old := self.records.get(rid):
            if (pid, version, ids, targets) != (old["project_id"], old["version"],
                                                [s["id"] for s in old["steps"]], old["targets"]):
                raise Conflict("任务编号已用于另一份计划")
            return old, 200
        self._admit(pid)
        project = await asyncio.to_thread(projects._read_raw, self.root, pid)
        if version != project["version"]:
            raise Conflict("项目已更新，请重新预检")
        doc = project["document"]
        steps = build_steps(doc, ids)
        known = {n["id"] for n in doc["nodes"] if n.get("type") == "gen"}
        if (not isinstance(targets, list) or not targets or len(targets) > len(known) or
                not all(isinstance(i, str) and i in known for i in targets) or len(set(targets)) != len(targets)):
            raise ValueError("请检查所选目标")
        for step in steps:
            step["submission"] = uuid.uuid4().hex
        await self._validate(steps)
        record = dict(id=rid, project_id=pid, title=project["title"], version=version,
                      targets=targets, created_at=time.time(), steps=steps, collected=False)
        return await self._start(record), 202

    async def _execute(self, record, step, offset):
        params = step["params"]
        args = self._args(step)
        source = None
        if params.get("url"):
            source = await asyncio.to_thread(load_image, self.root, self.studio.output, params["url"])
        frames = await asyncio.to_thread(_restore_frames, self.directory, step["submission"], offset, args)
        count = step["count"]
        model = await self.studio.with_end_image(self._model(step), args)
        while len(self.studio.pending) + count - offset > 8:
            if self.closing or record["status"] in STOPPING:
                return
            await asyncio.sleep(.1)
        if self.closing or record["status"] in STOPPING:
            return
        jobs = self.studio.enqueue(model, args, source, count, step["submission"],
                                   sequence=count > 1, offset=offset, frames=frames, checkpoint=self.directory)
        while any(job["status"] in ("queued", "running") for job in jobs):
            await asyncio.sleep(.08)
        for job in jobs:
            if job["status"] == "error":
                raise ValueError(job["error"] or "生成失败，请检查生成历史")
            if job["status"] == "cancelled":
                return

    async def _store(self, record, **changes):
        # Serialize transitions with control requests; never forget a received
        # pause or cancellation while a checkpoint write is in flight.
        async with self.lock:
            status = record["status"]
            last_attempt = changes.get("status") == "failed"
            if status in STOPPING:
                # Publication happens in the worker, independently of this
                # run's polling cycle. Do not pause a fully published plan.
                final = "paused" if status == "pausing" else "cancelled"
                changes.update(status="done" if self._complete(record) else final, error="")
            next_record = dict(record, **changes)
            if changes.get("status") == "paused":
                next_record["pause_reason"] = "manual" if status == "pausing" else "restart"
            else:
                next_record.pop("pause_reason", None)
            self._remember(next_record)
            try:
                await asyncio.to_thread(self._write, next_record)
            except OSError:
                # Even the final failure receipt can fail on a full disk.
                # Never strand a project behind an active run without a worker.
                if last_attempt:
                    record.pop("pause_reason", None)
                    record.update(status="failed", error="后台任务未能保存，请检查磁盘后重试")
                raise
            # Publish the settled state only after the receipt and cleanup.
            record.pop("pause_reason", None)
            record.update(next_record)

    async def _run(self, record):
        images = {}
        try:
            for step in record["steps"]:
                if self.closing or record["status"] in STOPPING:
                    break
                completed = self._done(step)
                if len(completed) < step["count"]:
                    if step["source"]:
                        step["params"]["url"] = images[step["source"]]
                    await self._store(record, status="running", current=step["id"])
                    if record["status"] != "running":
                        return
                    await self._execute(record, step, len(completed))
                    completed = self._done(step)
                    if len(completed) < step["count"]:
                        break
                if not step["video"]:
                    images[step["id"]] = completed[-1]["image_url"]
            else:
                await self._store(record, status="done")
                return
            await self._store(record, status="paused" if self.closing else "cancelled")
        except Exception as exc:
            LOG.exception("Background generation %s failed", record["id"])
            try:
                message = str(exc)[:400] if isinstance(exc, ValueError) else "后台任务异常，请检查磁盘和生成历史"
                await self._store(record, status="failed", error=message)
            except OSError:
                LOG.exception("Could not persist background failure")

    async def _control(self, record, action):
        status = record["status"]
        if action == "resume":
            if status not in {"paused", "failed"} or record["collected"]:
                raise Conflict("当前任务无法恢复")
            self._admit(record["project_id"])
            await self._validate(record["steps"])
            return await self._start(record)
        if action == "pause":
            if status in {"pausing", "paused"}:
                return record
            if status not in {"queued", "running"}:
                raise Conflict("当前任务无法暂停")
            self._remember(record)
            if self._complete(record):
                record["status"] = "done"
            else:
                record.update(status="pausing", pause_reason="manual")
                self._cancel_jobs(record)
        elif action == "cancel":
            if status == "cancelling" or status == "cancelled":
                return record
            if status not in ACTIVE and status != "paused":
                raise Conflict("任务已结束")
            record["status"] = "cancelled" if status == "paused" else "cancelling"
            record.pop("pause_reason", None)
            self._cancel_jobs(record)
        elif action == "collect":
            if record["collected"]:
                return record
            completed = [job for step in record["steps"] for job in self._done(step)]
            if status not in TERMINAL or not completed:
                raise Conflict("没有已结束的任务版本可收取")
            project = await asyncio.to_thread(projects._read_raw, self.root, record["project_id"])
            urls = {a.get("url") for a in project["document"].get("assets", []) if isinstance(a, dict)}
            if any((j["image_url"] or j["video_url"]) not in urls for j in completed):
                raise Conflict("请先将后台版本保存到原项目")
            record["collected"] = True
        await asyncio.to_thread(self._write, record)
        return record

    async def handle(self, request):
        try:
            rid = request.match_info.get("id")
            item = self.records.get(rid)
            if rid and item is None:
                return web.json_response({"error": "未找到后台任务"}, status=404)
            if request.method in ("GET", "HEAD"):
                if item:
                    return web.json_response(self._public(item, True))
                items = sorted(self.records.values(), key=lambda r: r["created_at"], reverse=True)
                return web.json_response({"runs": [self._public(r) for r in items]})
            data = await request.json()
            if not isinstance(data, dict):
                raise ValueError("请提交 JSON 对象")
            async with self.lock:
                if rid:
                    if request.match_info["action"] == "pause" and data:
                        raise ValueError("暂停任务不接受额外参数")
                    record = await self._control(self.records[rid], request.match_info["action"])
                    status = 200
                else:
                    record, status = await self._submit(data)
            return web.json_response(self._public(record, True), status=status)
        except Conflict as exc:
            return web.json_response({"error": str(exc)}, status=409)
        except ValueError as exc:
            return web.json_response({"error": str(exc)}, status=400)
        except FileNotFoundError:
            return web.json_response({"error": "项目或素材不存在"}, status=404)
        except OSError:
            return web.json_response({"error": "后台任务读写失败，请检查磁盘后重试"}, status=500)


def install(app, studio, root, parameters):
    runs = Runs(studio, root, parameters)
    app.cleanup_ctx.append(runs.lifetime)
    app.add_routes([
        web.get("/api/runs", runs.handle),
        web.post("/api/runs", runs.handle),
        web.get(r"/api/runs/{id:[a-f0-9]{32}}", runs.handle),
        web.post(r"/api/runs/{id:[a-f0-9]{32}}/{action:cancel|pause|resume|collect}", runs.handle),
    ])
