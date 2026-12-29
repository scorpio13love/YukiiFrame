"""Versioned projects, named snapshots and content-addressed input files."""
import asyncio
import hashlib
import json
import os
import re
import tempfile
import threading
import time
import uuid
from functools import wraps
from pathlib import Path
from urllib.parse import unquote

from aiohttp import web
from PIL import Image

MAX_ASSET = 1024 ** 3
MIME = {
    "jpg": "image/jpeg", "png": "image/png", "webp": "image/webp", "gif": "image/gif",
    "mp4": "video/mp4", "mov": "video/quicktime", "webm": "video/webm", "mkv": "video/x-matroska",
    "wav": "audio/wav", "mp3": "audio/mpeg", "m4a": "audio/mp4", "flac": "audio/flac",
    "ogg": "audio/ogg", "aac": "audio/aac", "weba": "audio/webm",
}
_WRITE_LOCK = threading.Lock()


def _directory(root, name):
    base = root.resolve()
    directory = base / name
    if directory.resolve().parent != base or directory.resolve() != directory:
        raise FileNotFoundError
    return directory


def asset_path(root: Path, asset_id: str) -> Path:
    if not isinstance(asset_id, str) or not re.fullmatch("[0-9a-f]{64}", asset_id):
        raise FileNotFoundError
    directory = _directory(root, "assets")
    for suffix in MIME:
        candidate = directory / f"{asset_id}.{suffix}"
        if candidate.is_file() and not candidate.is_symlink():
            return candidate
    raise FileNotFoundError


def _project_path(root, key):
    if not re.fullmatch("[0-9a-f]{32}", key):
        raise FileNotFoundError
    path = _directory(root, "projects") / f"{key}.json"
    if path.is_symlink():
        raise FileNotFoundError
    return path


def _read(root, key):
    record = json.loads(_project_path(root, key).read_text(encoding="utf-8"))
    if not isinstance(record, dict) or record.get("id") != key:
        raise ValueError
    return record


def _list(root):
    result = []
    for file in _directory(root, "projects").glob("*.json"):
        try:
            data = _read(root, file.stem)
            result.append({key: data[key] for key in ("id", "title", "updated_at", "version")})
        except (OSError, ValueError, KeyError, RecursionError):
            continue
    return sorted(result, key=lambda item: item["updated_at"], reverse=True)


def _write_json(path, record):
    raw = json.dumps(record, ensure_ascii=False, allow_nan=False).encode("utf-8")
    stream = tempfile.NamedTemporaryFile(dir=path.parent, suffix=".tmp", delete=False)
    temp = Path(stream.name)
    try:
        with stream:
            stream.write(raw)
            stream.flush()
            os.fsync(stream.fileno())
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)


def _save(root, key, data):
    title = data.get("title")
    if not isinstance(title, str) or not 1 <= len(title.strip()) <= 150:
        raise ValueError
    if not isinstance(data.get("document"), dict):
        raise ValueError
    with _WRITE_LOCK:
        version = 1
        if key is not None:
            old = _read(root, key)
            if type(data.get("version")) is not int or data["version"] != old["version"]:
                raise Conflict
            version = old["version"] + 1
        else:
            key = uuid.uuid4().hex
        path = _project_path(root, key)
        record = dict(id=key, title=title.strip(), version=version, updated_at=time.time(),
                      document=data["document"])
        _write_json(path, record)
        return record


class Conflict(Exception):
    pass


def _snapshot_folder(root, key):
    if not _project_path(root, key).is_file():
        raise FileNotFoundError
    return _directory(_directory(root, "snapshots"), key)


def _create_snapshot(root, key, data):
    title, version = data.get("title"), data.get("version")
    if (not isinstance(title, str) or not 1 <= len(title.strip()) <= 150
            or type(version) is not int or version < 1):
        raise ValueError
    # Read and validate under the same lock as PUT, never trust a client copy.
    with _WRITE_LOCK:
        project = _read(root, key)
        if project.get("version") != version:
            raise Conflict
        document = project.get("document")
        if not isinstance(document, dict):
            raise ValueError
        document.pop("pending", None)
        info = dict(id=uuid.uuid4().hex, title=title.strip(), created_at=time.time(), version=version)
        folder = _snapshot_folder(root, key)
        folder.mkdir(exist_ok=True)
        path = folder / (info["id"] + ".json")
        if path.is_symlink() or path.exists():
            raise FileExistsError
        _write_json(path, dict(info, project_id=key, document=document))
        return info


def _read_snapshot(folder, key, sid):
    if not re.fullmatch("[0-9a-f]{32}", sid):
        raise FileNotFoundError
    path = folder / f"{sid}.json"
    if path.is_symlink() or not path.is_file():
        raise FileNotFoundError
    record = json.loads(path.read_text(encoding="utf-8"))
    if (not isinstance(record, dict) or record.get("project_id") != key
            or record.get("id") != sid):
        raise FileNotFoundError
    if (not isinstance(record.get("title"), str) or type(record.get("version")) is not int
            or type(record.get("created_at")) not in (int, float)
            or not isinstance(record.get("document"), dict)):
        raise ValueError
    return {field: record[field] for field in ("id", "title", "created_at", "version", "document")}


def _snapshots(root, key, sid):
    folder = _snapshot_folder(root, key)
    if sid is not None:
        return _read_snapshot(folder, key, sid)
    items = []
    for path in folder.glob("*.json"):
        try:
            info = _read_snapshot(folder, key, path.stem)
            del info["document"]
            items.append(info)
        except (OSError, ValueError, RecursionError):
            continue
    return {"snapshots": sorted(items, key=lambda item: item["created_at"], reverse=True)}


def _detect(path, audio):
    """Select an inert media MIME by signature, never by a supplied file extension."""
    with path.open("rb") as stream:
        head = stream.read(4096)
    if len(head) < 12:
        raise ValueError
    if head[4:8] == b"ftyp":
        if head[8:12] == b"qt  ":
            return "mov"
        if head[8:12] in (b"avif", b"heic", b"mif1"):
            raise ValueError
        return "m4a" if audio or head[8:12] == b"M4A " else "mp4"
    if head.startswith(b"\x1aE\xdf\xa3"):
        if b"matroska" in head:
            return "mkv"
        if b"webm" in head:
            return "weba" if audio else "webm"
    if head.startswith(b"RIFF") and head[8:12] == b"WAVE":
        return "wav"
    if head.startswith(b"fLaC"):
        return "flac"
    if head.startswith(b"OggS"):
        return "ogg"
    if head.startswith(b"ID3") or (head[0] == 255 and head[1] & 0xe0 == 0xe0):
        return "aac" if head[:2] in (b"\xff\xf1", b"\xff\xf9") else "mp3"
    try:
        with Image.open(path, formats=("JPEG", "PNG", "GIF", "WEBP")) as image:
            suffix = "jpg" if image.format == "JPEG" else image.format.lower()
            image.verify()
        return suffix
    except (OSError, SyntaxError, Image.DecompressionBombError) as exc:
        raise ValueError from exc


def _store(root, temp, key, audio):
    suffix = _detect(temp, audio)
    with _WRITE_LOCK:
        try:
            return asset_path(root, key)
        except FileNotFoundError:
            target = _directory(root, "assets") / f"{key}.{suffix}"
            temp.replace(target)
            return target


def _fail(message, status=400):
    return web.json_response({"error": message}, status=status)


def _errors(handler):
    @wraps(handler)
    async def checked(request):
        try:
            return await handler(request)
        except Conflict:
            return _fail("项目已由其他窗口更新，请重新读取后再保存", 409)
        except FileNotFoundError:
            return _fail("未找到项目、快照或素材", 404)
        except web.HTTPRequestEntityTooLarge:
            return _fail("项目文件过大，请将素材单独上传", 413)
        except (RecursionError, ValueError, TypeError):
            return _fail("项目内容无效，请检查标题和文档格式")
        except OSError:
            return _fail("本地文件读写失败", 500)
    return checked


def install(app: web.Application, root: Path):
    for subdir in ("projects", "assets", "snapshots"):
        _directory(root, subdir).mkdir(parents=True, exist_ok=True)

    @_errors
    async def projects(request):
        key = request.match_info.get("id")
        if request.method in ("GET", "HEAD"):
            if key is None:
                return web.json_response({"projects": await asyncio.to_thread(_list, root)})
            return web.json_response(await asyncio.to_thread(_read, root, key))
        if request.content_type != "application/json":
            return _fail("请发送 JSON", 415)
        data = await request.json()
        if not isinstance(data, dict):
            return _fail("需要项目对象")
        record = await asyncio.to_thread(_save, root, key, data)
        return web.json_response(record, status=201 if key is None else 200)

    @_errors
    async def snapshots(request):
        key = request.match_info["id"]
        if request.method in ("GET", "HEAD"):
            sid = request.match_info.get("snapshot")
            return web.json_response(await asyncio.to_thread(_snapshots, root, key, sid))
        if request.content_type != "application/json":
            return _fail("请发送 JSON", 415)
        data = await request.json()
        if not isinstance(data, dict):
            return _fail("需要快照标题和项目版本")
        info = await asyncio.to_thread(_create_snapshot, root, key, data)
        return web.json_response(info, status=201)

    @_errors
    async def upload(request):
        if (request.content_length or 0) > MAX_ASSET:
            return _fail("单个素材不能超过 1 GiB", 413)
        name = unquote(request.headers.get("X-File-Name", "")).replace("\\", "/").split("/")[-1]
        name = "".join(ch for ch in name if ch.isprintable()).strip()[:255]
        digest = hashlib.sha256()
        size = 0
        directory = _directory(root, "assets")
        stream = tempfile.NamedTemporaryFile(dir=directory, suffix=".part", delete=False)
        temp = Path(stream.name)
        try:
            with stream:
                async for part in request.content.iter_chunked(1024 * 1024):
                    size += len(part)
                    if size > MAX_ASSET:
                        return _fail("单个素材不能超过 1 GiB", 413)
                    digest.update(part)
                    await asyncio.to_thread(stream.write, part)
            key = digest.hexdigest()
            try:
                path = await asyncio.to_thread(_store, root, temp, key, request.content_type.startswith("audio/"))
            except ValueError:
                return _fail("素材损坏或格式暂不支持", 415)
            return web.json_response(dict(id=key, url=f"/api/assets/{key}", name=name or path.name,
                                          kind=MIME[path.suffix[1:]].split("/")[0], size_bytes=size))
        finally:
            temp.unlink(missing_ok=True)

    @_errors
    async def media(request):
        path = asset_path(root, request.match_info["id"])
        return web.FileResponse(path, headers={"Content-Type": MIME[path.suffix[1:]],
                                               "X-Content-Type-Options": "nosniff"})

    app.add_routes([
        web.get("/api/projects", projects), web.post("/api/projects", projects),
        web.get("/api/projects/{id}", projects), web.put("/api/projects/{id}", projects),
        web.get("/api/projects/{id}/snapshots", snapshots),
        web.post("/api/projects/{id}/snapshots", snapshots),
        web.get("/api/projects/{id}/snapshots/{snapshot}", snapshots),
        web.post("/api/assets", upload), web.get("/api/assets/{id}", media),
    ])
