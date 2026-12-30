"""Portable, model-free canvas templates stored in a local library."""
import asyncio
from graphlib import CycleError, TopologicalSorter
import json
from pathlib import Path
import re
from threading import Lock
import uuid

from aiohttp import web

import projects
from video_engine import generation_options, _image_crop


MAX_BYTES = 1024 * 1024
_KEY = re.compile(r"[0-9a-f]{32}")
_LOCK = Lock()
_BASE = {"type", "x", "y"}
_GEN = _BASE | {"video", "seed", "steps"}
_VIDEO = {"fps", "motion_bucket_id", "noise_aug_strength", "segments", "video_size",
          "image_fit", "image_crop"}


class TooLarge(ValueError):
    pass


def _check(ok, message="模板格式无效，请检查字段和类型"):
    if not ok:
        raise ValueError(message)


def _name(value):
    _check(isinstance(value, str) and 1 <= len(value) <= 60 and value.strip() == value,
           "模板名和组名须为 1 到 60 个字符，首尾不能有空白")


def _integer(value, low, high):
    return type(value) is int and low <= value <= high


def _node(n):
    _check(isinstance(n, dict) and _BASE <= n.keys())
    _check(all(type(n[k]) in (int, float) and -100000 <= n[k] <= 100000 for k in ("x", "y")),
           "模板节点坐标超出范围")
    if n["type"] in ("image", "result"):
        _check(n.keys() == _BASE)
    elif n["type"] == "text":
        _check(n.keys() == _BASE | {"prompt"} and isinstance(n["prompt"], str)
               and len(n["prompt"]) <= 2000, "文本节点只接受最多 2000 个字符的提示词")
    else:
        _check(n["type"] == "gen" and _GEN <= n.keys() and type(n["video"]) is bool)
        _check(_integer(n["steps"], 1, 50) and _integer(n["seed"], 0, 2**31 - 1),
               "生成节点的步数或随机种子无效")
        if n["video"] and n.get("h3") is True:
            required = _GEN | {"h3", "turbo", "frames", "prompt", "video_size", "fps"}
            _check(required <= n.keys() <= required | {"segments", "image_crop", "end_image_crop"})
            # Prompts can be intentionally removed when sharing a template.
            _check(isinstance(n["prompt"], str) and len(n["prompt"]) <= 2000)
            settings = dict(n, prompt=n["prompt"].strip() or "template")
            # The image slot is wired below, never stored as a project URL.
            if "end_image_crop" in settings:
                _image_crop(settings.pop("end_image_crop"), "cover", field="end_image_crop")
            projects.check_video_settings(settings)
        elif n["video"]:
            _check(n.keys() <= _GEN | _VIDEO and _integer(n.get("segments", 1), 1, 4))
            generation_options(n)
        else:
            _check(n.keys() == _GEN | {"size", "strength"})
            size, strength = n["size"], n["strength"]
            _check(isinstance(size, str) and re.fullmatch(r"[1-9][0-9]{2,3}x[1-9][0-9]{2,3}", size)
                   and all(256 <= v <= 1024 and v % 64 == 0 for v in map(int, size.split("x"))),
                   "图片宽高须为 256 至 1024 之间的 64 倍数")
            _check(type(strength) in (int, float) and .1 <= strength <= 1, "重绘强度范围为 0.1 至 1")


def validate(data):
    _check(isinstance(data, dict) and data.keys() == {"format", "version", "name", "nodes", "edges", "groups"})
    _check(data["format"] == "yukii.template" and _integer(data["version"], 1, 1), "不支持的模板格式或版本")
    _name(data["name"])
    nodes, edges, groups = data["nodes"], data["edges"], data["groups"]
    _check(isinstance(nodes, list) and 1 <= len(nodes) <= 128 and isinstance(edges, list)
           and len(edges) <= 256 and isinstance(groups, list) and len(groups) <= 64,
           "模板最多包含 128 个节点、256 条连线和 64 个组")
    for node in nodes:
        _node(node)
    _check(any(n["type"] == "gen" for n in nodes), "模板至少需要一个生成节点")

    inputs = {}
    consumers = set()
    graph = TopologicalSorter()
    for edge in edges:
        _check(isinstance(edge, dict) and edge.keys() == {"from", "to", "port"})
        src, dst, port = edge["from"], edge["to"], edge["port"]
        _check(all(_integer(i, 0, len(nodes)-1) for i in (src, dst)), "模板连线指向不存在的节点")
        a, b = nodes[src], nodes[dst]
        _check((port == "result" and a["type"] == "gen" and b["type"] == "result")
               or (port == "text" and a["type"] == "text" and b["type"] == "gen"
                   and (not b["video"] or b.get("h3") is True))
               or (port == "image" and a["type"] in ("image", "result") and b["type"] == "gen")
               or (port in ("ref2", "ref3", "ref4") and a["type"] == "image"
                   and b["type"] == "gen" and not b["video"])
               or (port == "end_image" and a["type"] == "image" and b.get("h3")),
               "模板连线端口不匹配")
        _check((dst, port) not in inputs, "同一端口只能连接一个输入")
        inputs[dst, port] = src
        consumers.add(src)
        graph.add(dst, src)
    for i, n in enumerate(nodes):
        for ref, prev in (("ref2", "image"), ("ref3", "ref2"), ("ref4", "ref3")):
            if (i, ref) in inputs:
                _check((i, prev) in inputs, "多参考图缺少前一个图片槽")
        if "end_image_crop" in n:
            _check((i, "end_image") in inputs, "尾帧取景需要尾帧图片槽")
        if n["type"] == "result":
            _check((i, "result") in inputs, "结果节点缺少来源")
            _check(i not in consumers or not nodes[inputs[i, "result"]]["video"], "视频结果不能用作图片输入")
        else:
            _check(i in consumers, "模板含未连接的文本、参考图或生成节点")
            if n["type"] == "gen":
                port = "image" if n["video"] else "text"
                if not n.get("h3") or (i, "end_image") in inputs or "image_crop" in n:
                    _check((i, port) in inputs, "生成节点缺少参考图或提示词")
    try:
        graph.prepare()
    except CycleError as exc:
        raise ValueError("模板连线不能形成循环") from exc

    grouped = set()
    for group in groups:
        _check(isinstance(group, dict) and group.keys() == {"name", "ids"})
        _name(group["name"])
        ids = group["ids"]
        _check(isinstance(ids, list) and 2 <= len(ids) <= len(nodes), "组内至少需要两个节点")
        for i in ids:
            _check(_integer(i, 0, len(nodes)-1) and i not in grouped, "分组节点无效或多次入组")
            grouped.add(i)


def _unique_fields(pairs):
    obj = dict(pairs)
    _check(len(obj) == len(pairs), "模板包含重复字段")
    return obj


def _check_encoding(obj):
    try:
        raw = json.dumps(obj, ensure_ascii=False, allow_nan=False).encode("utf-8")
    except (ValueError, RecursionError) as exc:
        raise ValueError("模板包含无效字符、数值或嵌套结构") from exc
    if len(raw) > MAX_BYTES:
        raise TooLarge


def _decode(raw):
    if len(raw) > MAX_BYTES:
        raise TooLarge
    try:
        obj = json.loads(raw.decode("utf-8"), object_pairs_hook=_unique_fields)
    except (json.JSONDecodeError, UnicodeError, RecursionError) as exc:
        raise ValueError("请提供有效的 UTF-8 JSON 模板") from exc
    _check_encoding(obj)
    return obj


def _read(path):
    if not _KEY.fullmatch(path.stem) or path.is_symlink() or not path.is_file():
        raise FileNotFoundError
    with path.open("rb") as file:
        data = _decode(file.read(MAX_BYTES + 1))
    validate(data)
    return data


def _list(directory):
    rows = []
    for path in directory.glob("*.json"):
        try:
            data = _read(path)
            updated = path.stat().st_mtime
        except (OSError, ValueError):
            continue
        nodes = data["nodes"]
        rows.append(dict(id=path.stem, name=data["name"], updated=updated, nodes=len(nodes),
                         images=sum(n["type"] == "image" for n in nodes),
                         texts=sum(n["type"] == "text" for n in nodes),
                         stills=sum(n.get("video") is False for n in nodes),
                         videos=sum(n.get("video") is True for n in nodes)))
    return {"templates": sorted(rows, key=lambda row: row["updated"], reverse=True)}


def routes(library: Path):
    def operate(method, key, raw, check_only):
        if method in ("POST", "PUT"):
            data = _decode(raw)
            if method == "POST":
                validate(data)
                if check_only:
                    return {"ok": True}, 200
            else:
                _check(isinstance(data, dict) and data.keys() == {"name"})
                _name(data["name"])
        with _LOCK:
            directory = projects._directory(library, "templates")
            if method == "POST":
                directory.mkdir(parents=True, exist_ok=True)
                key = uuid.uuid4().hex
                path = directory / f"{key}.json"
                if path.exists() or path.is_symlink():
                    raise FileExistsError
                projects._write_json(path, data)
                return {"id": key}, 201
            if key is None:
                return _list(directory), 200
            if not _KEY.fullmatch(key):
                raise FileNotFoundError
            path = directory / f"{key}.json"
            current = _read(path)
            if method == "PUT":
                current["name"] = data["name"]
                _check_encoding(current)
                projects._write_json(path, current)
            elif method == "DELETE":
                path.unlink()
            else:
                return current, 200
            return {"ok": True}, 200

    async def handle(request, *, check_only=False):
        try:
            raw = bytearray()
            if request.method in ("POST", "PUT"):
                if request.content_type != "application/json":
                    return web.json_response({"error": "请发送 JSON 模板"}, status=415)
                async for chunk in request.content.iter_chunked(65536):
                    if len(raw) + len(chunk) > MAX_BYTES:
                        raise TooLarge
                    raw.extend(chunk)
            result, status = await asyncio.to_thread(operate, request.method, request.match_info.get("id"),
                                                      raw, check_only)
            return web.json_response(result, status=status)
        except TooLarge:
            return web.json_response({"error": "模板不能超过 1 MiB"}, status=413)
        except FileNotFoundError:
            return web.json_response({"error": "未找到模板"}, status=404)
        except ValueError as exc:
            return web.json_response({"error": str(exc) or "模板内容无效"}, status=400)
        except OSError:
            return web.json_response({"error": "模板读写失败，请检查本机存储"}, status=500)

    async def check(request):
        return await handle(request, check_only=True)

    base = "/api/templates"
    item = base + "/{id}"
    return [web.get(base, handle), web.post(base, handle), web.post(base + "/validate", check),
            web.get(item, handle), web.put(item, handle), web.delete(item, handle)]
