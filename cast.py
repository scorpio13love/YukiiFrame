"""Local, project-independent reference cards. Only asset hashes are persisted."""
import asyncio
import json
import re
import threading
import uuid

from aiohttp import web

import projects


_LOCK = threading.Lock()
_FIELDS = {"category", "name", "prompt", "image"}
_LIMIT = 512


def _validate(data):
    if (not isinstance(data, dict) or data.keys() != _FIELDS
            or not all(isinstance(value, str) for value in data.values())
            or data["category"] not in ("actor", "scene", "style", "prop")
            or not 1 <= len(data["name"].strip()) <= 64
            or any(ord(c) < 32 for c in data["name"])
            or len(data["prompt"]) > 2000
            or not re.fullmatch(r"[a-f0-9]{64}", data["image"])):
        raise ValueError
    for value in data.values():
        value.encode("utf-8")


def _available(root, data):
    try:
        path = projects.asset_path(root, data["image"])
        return path.suffix in (".jpg", ".png", ".webp", ".gif")
    except FileNotFoundError:
        return False


def _read(path):
    if path.is_symlink():
        raise OSError
    if not path.exists():
        return []
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, list) or len(data) > _LIMIT:
        raise ValueError
    for row in data:
        if (not isinstance(row, dict) or row.keys() != _FIELDS | {"version", "id"}
                or type(row["version"]) is not int or row["version"] < 1
                or not isinstance(row["id"], str) or not re.fullmatch(r"[a-f0-9]{32}", row["id"])):
            raise ValueError
        _validate({k: row[k] for k in _FIELDS})
    return data


def _operate(root, method, key, version, payload):
    if method in ("POST", "PUT"):
        _validate(payload)
        if not _available(root, payload):
            return {"error": "图片已失效，请重新选择"}, 400
        payload["name"] = payload["name"].strip()
    with _LOCK:
        path = root / "cast.json"
        rows = _read(path)
        if method in ("GET", "HEAD"):
            return {"items": [dict(item, available=_available(root, item)) for item in rows]}, 200
        if method == "POST":
            if len(rows) >= _LIMIT:
                return {"error": "参考库已满，最多 512 条"}, 409
            item = dict(payload, id=uuid.uuid4().hex, version=1)
        else:
            current = next((row for row in rows if row["id"] == key), None)
            if current is None:
                return {"error": "条目已移除，请重新打开参考库"}, 404
            if str(current["version"]) != version:
                return {"error": "条目已更新，请重新打开参考库"}, 409
            rows.remove(current)
            item = None if method == "DELETE" else dict(payload, id=key, version=current["version"] + 1)
        if item:
            rows.insert(0, item)
        # Updating or removing a card never overwrites or deletes media. Other
        # projects, their autosaves and snapshots can still refer to the hash.
        projects._write_json(path, rows)
        return (dict(item, available=True) if item else {"ok": True}), 201 if method == "POST" else 200


def routes(root):
    async def handle(request):
        try:
            data = None
            if request.method in ("POST", "PUT"):
                raw = bytearray()
                async for chunk in request.content.iter_chunked(16384):
                    if len(raw) + len(chunk) > 32768:
                        return web.json_response({"error": "条目过大"}, status=413)
                    raw.extend(chunk)
                data = json.loads(raw)
            result, status = await asyncio.to_thread(
                _operate, root, request.method, request.match_info.get("id"),
                request.query.get("version"), data)
            return web.json_response(result, status=status)
        except (ValueError, RecursionError):
            return web.json_response({"error": "参考库数据无效，请检查名称、描述和图片"}, status=400)
        except OSError:
            return web.json_response({"error": "无法读写本机参考库"}, status=500)

    return [web.get("/api/cast", handle), web.post("/api/cast", handle),
            web.put("/api/cast/{id}", handle), web.delete("/api/cast/{id}", handle)]
