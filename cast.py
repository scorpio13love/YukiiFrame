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
_ANGLES = {"front", "side", "back", "quarter", "detail", "other"}
_OPTIONAL = {"angle", "views"}
_LIMIT = 512


def _validate(data):
    if (not isinstance(data, dict) or not _FIELDS <= data.keys() <= _FIELDS | _OPTIONAL
            or not all(isinstance(data[k], str) for k in _FIELDS)
            or data["category"] not in ("actor", "scene", "style", "prop")
            or not 1 <= len(data["name"].strip()) <= 64
            or any(ord(c) < 32 for c in data["name"])
            or len(data["prompt"]) > 2000
            or not re.fullmatch(r"[a-f0-9]{64}", data["image"])):
        raise ValueError
    for key in _FIELDS:
        data[key].encode("utf-8")
    # Legacy cards have only 'image'. It remains the primary image for
    # single-reference models. Extra views follow it in P-H3 picture order.
    angle, views = data.get("angle", "other"), data.get("views", [])
    if (not isinstance(angle, str) or angle not in _ANGLES
            or not isinstance(views, list) or len(views) > 3):
        raise ValueError
    seen = {data["image"]}
    for view in views:
        if (not isinstance(view, dict) or view.keys() != {"angle", "image"}
                or not isinstance(view["angle"], str) or view["angle"] not in _ANGLES
                or not isinstance(view["image"], str) or not re.fullmatch(r"[a-f0-9]{64}", view["image"])
                or view["image"] in seen):
            raise ValueError
        seen.add(view["image"])


def _available(root, key):
    try:
        path = projects.asset_path(root, key)
        return path.suffix in (".jpg", ".png", ".webp", ".gif")
    except FileNotFoundError:
        return False


def _missing(root, item):
    return [v["image"] for v in (item, *item.get("views", [])) if not _available(root, v["image"])]


def _read(path):
    if path.is_symlink():
        raise OSError
    if not path.exists():
        return []
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, list) or len(data) > _LIMIT:
        raise ValueError
    for row in data:
        if (not isinstance(row, dict) or not {"version", "id"} <= row.keys()
                or type(row["version"]) is not int or row["version"] < 1
                or not isinstance(row["id"], str) or not re.fullmatch(r"[a-f0-9]{32}", row["id"])):
            raise ValueError
        _validate({k: v for k, v in row.items() if k not in ("id", "version")})
    return data


def _operate(root, method, key, version, payload):
    if method in ("POST", "PUT"):
        _validate(payload)
        if _missing(root, payload):
            return {"error": "图片已失效，请重新选择"}, 400
        payload["name"] = payload["name"].strip()
    with _LOCK:
        path = root / "cast.json"
        rows = _read(path)
        if method in ("GET", "HEAD"):
            items = []
            for item in rows:
                missing = _missing(root, item)
                items.append(dict(item, available=False, missing=missing) if missing else dict(item, available=True))
            return {"items": items}, 200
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
            if method == "PUT" and current.get("views") and "views" not in payload:
                return {"error": "此条目有多个视图，请刷新页面后再编辑"}, 409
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
