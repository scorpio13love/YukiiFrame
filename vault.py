"""Index existing local media without relocating originals or mutating projects."""
import asyncio
import functools
import json
import re
import threading

from aiohttp import web
from PIL import Image, ImageOps

import projects


_LOCK = threading.Lock()
_ASSET = re.compile(r"([a-f0-9]{64})\.([a-z0-9]+)")
_OUTPUT = re.compile(r"([a-f0-9]{32})\.(mp4|png)")
_LOCAL = re.compile(r"/(?:api/assets/[a-f0-9]{64}|outputs/[a-f0-9]{32}\.(?:mp4|png))")
_SHA = re.compile(r"[a-f0-9]{64}")
_MAX_BATCH = 256


class Conflict(Exception):
    pass


def _valid_text(value, limit):
    return isinstance(value, str) and 0 < len(value) <= limit and value.strip() == value and value.isprintable()


def _folder(path):
    if not isinstance(path, str):
        raise ValueError
    parts = path.split("/")
    if len(parts) > 4 or not all(_valid_text(p, 40) and "\\" not in p and p not in (".", "..") for p in parts):
        raise ValueError
    return path


def _load(path):
    if path.is_symlink():
        raise OSError
    if not path.exists():
        return {"version": 0, "folders": [], "meta": {}}
    data = json.loads(path.read_text("utf-8"))
    if (not isinstance(data, dict) or set(data) != {"version", "folders", "meta"}
            or type(data["version"]) is not int or not isinstance(data["folders"], list)
            or not isinstance(data["meta"], dict)):
        raise ValueError
    folders = {_folder(f) for f in data["folders"]}
    for url, info in data["meta"].items():
        if (not _LOCAL.fullmatch(url) or not isinstance(info, dict)
                or not info.keys() <= {"folder", "trash", "name", "star"}
                or not isinstance(info.get("folder", ""), str) or info.get("folder", "") not in folders | {""}
                or not _valid_text(info.get("name", "-"), 128)
                or type(info.get("trash", False)) is not bool or type(info.get("star", False)) is not bool):
            raise ValueError
    return data


def _sources(root):
    for folder, label in (("projects", "项目"), ("export_history", "导出记录"), ("runs", "后台任务")):
        for path in projects._directory(root, folder).glob("*.json"):
            yield path, label
    for sub in projects._directory(root, "snapshots").glob("*"):
        if not re.fullmatch("[a-f0-9]{32}", sub.name):
            continue
        for path in projects._directory(sub.parent, sub.name).glob("*.json"):
            yield path, "存档"
    path = root / "cast.json"
    if path.exists() or path.is_symlink():
        yield path, "参考库"


def _references(root, rows):
    # Tag references in saved documents (including earlier export sequences,
    # masks and history), never send prompts, paths or whole projects to the UI.
    unavailable = 0
    for path, label in _sources(root):
        try:
            if path.is_symlink() or path.stat().st_size > 16 * 1024 ** 2:
                raise OSError
            data = json.loads(path.read_text("utf-8"))
            if not isinstance(data, list if label == "参考库" else dict):
                raise ValueError
            title = data.get("title") if label == "项目" else ""
            usage = "项目 · " + title[:80] if isinstance(title, str) and title else label
            stack = [data]
            while stack:
                value = stack.pop()
                if isinstance(value, dict):
                    stack.extend(value.keys())
                    stack.extend(value.values())
                    url, name = value.get("url"), value.get("name")
                    if isinstance(url, str) and url in rows and _valid_text(name, 255):
                        rows[url].setdefault("name", name)
                elif isinstance(value, list):
                    stack.extend(value)
                elif isinstance(value, str):
                    url = "/api/assets/" + value if label == "参考库" and _SHA.fullmatch(value) else value
                    if url in rows:
                        rows[url]["uses"].add(usage)
        except (OSError, ValueError, RecursionError):
            unavailable += 1
    return unavailable


def _files(root, output, published):
    for directory, pattern in ((projects._directory(root, "assets"), _ASSET), (output, _OUTPUT)):
        for path in directory.iterdir():
            match = pattern.fullmatch(path.name)
            if not match or path.is_symlink() or not path.is_file():
                continue
            key, extension = match.groups()
            if extension not in projects.MIME:
                continue
            if pattern is _OUTPUT:
                if not published(key, extension):
                    continue
                url = "/outputs/" + path.name
            else:
                url = "/api/assets/" + key
            yield url, path, key, projects.MIME[extension].split("/")[0]


def _inventory(root, output, published, data):
    rows = {}
    for url, path, key, kind in _files(root, output, published):
        stat = path.stat()
        rows[url] = dict(id=key, url=url, kind=kind, size_bytes=stat.st_size, modified=stat.st_mtime, uses=set())
    unavailable = _references(root, rows)
    labels = {"image": "图片", "video": "视频", "audio": "音频"}
    for url, row in rows.items():
        row.update(data["meta"].get(url, {}))
        row.setdefault("name", labels[row["kind"]] + " · " + row["id"][:8])
        row["uses"] = sorted(row["uses"])
        if row["uses"]:
            row.pop("trash", None)
    return rows, unavailable


def _urls(payload):
    urls = payload.get("urls")
    if (not isinstance(urls, list) or not 1 <= len(urls) <= _MAX_BATCH
            or not all(isinstance(url, str) and _LOCAL.fullmatch(url) for url in urls)
            or len(set(urls)) != len(urls)):
        raise ValueError
    return urls


def _apply(data, request, rows, unavailable):
    action = request.get("action")
    if type(request.get("version")) is not int or request["version"] != data["version"]:
        raise Conflict("素材中心在其他窗口有更新，请刷新后重试")
    folders = data["folders"]
    if action in ("mkdir", "rmdir"):
        name = _folder(request.get("folder"))
        if action == "mkdir":
            if name in folders:
                raise Conflict("文件夹已存在")
            chain = name.split("/")
            for i in range(1, len(chain) + 1):
                folder = "/".join(chain[:i])
                if folder not in folders:
                    folders.append(folder)
            if len(folders) > 128:
                raise Conflict("最多可建 128 个文件夹")
            folders.sort()
        else:
            if name not in folders:
                raise ValueError
            if (any(item.get("folder") == name for item in data["meta"].values())
                    or any(f.startswith(name + "/") for f in folders)):
                raise Conflict("请先移走文件和子文件夹，含回收站中的素材")
            folders.remove(name)
        return
    urls = _urls(request)
    if any(url not in rows for url in urls):
        raise Conflict("素材已变化，请刷新后重试")
    if action == "trash":
        if unavailable:
            raise Conflict("存在无法检查的项目或存档，已暂停清理")
        if any(rows[url]["uses"] for url in urls):
            raise Conflict("仍在使用中的素材不能清理")
    for url in urls:
        item = data["meta"].setdefault(url, {})
        if action in ("trash", "restore", "star", "unstar"):
            key = "trash" if action in ("trash", "restore") else "star"
            if action in ("trash", "star"):
                item[key] = True
            else:
                item.pop(key, None)
        elif action == "move":
            name = request.get("folder")
            if name not in folders + [""]:
                raise ValueError
            if name:
                item["folder"] = name
            else:
                item.pop("folder", None)
        elif action == "rename":
            name = request.get("name")
            if len(urls) != 1 or not _valid_text(name, 128):
                raise ValueError
            item["name"] = name
        elif action == "import":
            names, folder = request.get("names"), request.get("folder", "")
            if (not isinstance(names, dict) or not _valid_text(names.get(url), 128)
                    or folder not in folders + [""] or not url.startswith("/api/assets/")):
                raise ValueError
            item.setdefault("name", names[url])
            if folder:
                item.setdefault("folder", folder)
            item.pop("trash", None)
        else:
            raise ValueError
        if not item:
            data["meta"].pop(url)


def _operate(root, output, published, request):
    # The recycle bin is a reversible catalogue flag. Even a racing save or
    # another browser's unsaved draft can keep reading the immutable originals.
    with _LOCK:
        path = root / "vault.json"
        data = _load(path)
        rows, unavailable = _inventory(root, output, published, data)
        if request is not None:
            _apply(data, request, rows, unavailable)
            data["version"] += 1
            projects._write_json(path, data)
            return {"version": data["version"]}
        return dict(version=data["version"], folders=data["folders"], unavailable=unavailable,
                    items=sorted(rows.values(), key=lambda item: item["modified"], reverse=True))


@functools.lru_cache(maxsize=2048)
def _signature(path, size, modified):
    # Compact, orientation-aware colour grid and horizontal luminance gradient.
    with Image.open(path, formats=("PNG", "JPEG", "WEBP", "GIF")) as image:
        if image.width * image.height > 32_000_000:
            raise ValueError
        image.thumbnail((96, 96))
        image = ImageOps.exif_transpose(image).convert("RGBA")
        base = Image.new("RGB", image.size, "white")
        base.paste(image, mask=image.getchannel("A"))
        grid = base.resize((9, 8), Image.Resampling.BILINEAR)
        luma = grid.convert("L").tobytes()
        shape = sum(int(luma[i] > luma[i + 1] + 3) << i for i in range(72) if i % 9 != 8)
        return shape, grid.resize((4, 4), Image.Resampling.BILINEAR).tobytes()


def _similar(root, output, published, payload):
    urls = _urls(payload)
    images, skipped = {}, 0
    paths = {url: path for url, path, _, kind in _files(root, output, published) if kind == "image"}
    groups = []
    for url in urls:
        path = paths.get(url)
        if not path:
            skipped += 1
            continue
        try:
            info = path.stat()
            sig = _signature(path, info.st_size, info.st_mtime_ns)
        except (OSError, ValueError, Image.DecompressionBombError, SyntaxError):
            skipped += 1
            continue
        images[url] = sig
        for group in groups:
            shape, colour = images[group[0]]
            if (sig[0] ^ shape).bit_count() <= 9 and sum(abs(a-b) for a, b in zip(colour, sig[1])) <= 48 * 20:
                group.append(url)
                break
        else:
            groups.append([url])
    return dict(groups=[g for g in groups if len(g) > 1], skipped=skipped, scanned=len(images))


def routes(root, output, published):
    scan_lock = asyncio.Lock()

    async def handle(request):
        try:
            payload = None
            if request.method == "POST":
                raw = bytearray()
                async for chunk in request.content.iter_chunked(16384):
                    if len(raw) + len(chunk) > 256 * 1024:
                        return web.json_response({"error": "请求过大"}, status=413)
                    raw.extend(chunk)
                payload = json.loads(raw)
                if not isinstance(payload, dict):
                    raise ValueError
                if payload.get("action") == "similar":
                    async with scan_lock:
                        result = await asyncio.to_thread(_similar, root, output, published, payload)
                    return web.json_response(result)
            result = await asyncio.to_thread(_operate, root, output, published, payload)
            return web.json_response(result)
        except Conflict as e:
            return web.json_response({"error": str(e)}, status=409)
        except (ValueError, RecursionError):
            return web.json_response({"error": "素材中心参数无效，请检查名称与所选素材"}, status=400)
        except OSError:
            return web.json_response({"error": "无法读取素材中心，请检查本机素材目录"}, status=500)

    return [web.get("/api/vault", handle), web.post("/api/vault", handle)]
