"""Portable single-project ZIPs. Archive names are never used as disk paths."""
import asyncio
import hashlib
import json
import math
import os
import re
import shutil
import stat
import struct
import tempfile
import zipfile
from graphlib import TopologicalSorter
from pathlib import Path

from aiohttp import web

import projects
from video_engine import generation_options

FORMAT = "YukiiFrame/1"
MAX_BYTES = 4 * 1024 ** 3
MAX_DOCUMENT = 8 * 1024 ** 2
MAX_MEDIA = 2048
CHUNK = 1024 ** 2
ASSET = re.compile(r"/api/assets/([0-9a-f]{64})")
OUTPUT = re.compile(r"/outputs/([0-9a-f]{32}(?:\.input\.png|\.png|\.mp4))")
EXPORT = re.compile(r"/exports/([0-9a-f]{32}\.mp4)")
VIDEO_FRAMING = {"video_size", "image_crop"}
NODE_ID = re.compile(r"(?:textNode|genNode|imageNode|(?:job|input)-[0-9a-f]{32}|"
                     r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})")


class TooLarge(ValueError):
    pass


def _require(ok):
    if not ok:
        raise ValueError


def _limit(value, maximum):
    if value > maximum:
        raise TooLarge


def _number(n, minimum=-1e9, maximum=1e9):
    _require(type(n) in (int, float) and minimum <= n <= maximum and math.isfinite(n))


def _identifier(key):
    _require(isinstance(key, str) and re.fullmatch("[a-zA-Z0-9_-]{1,128}", key)
             and key not in ("__proto__", "prototype", "constructor"))
    return key


def _objects(items, maximum):
    _require(isinstance(items, list) and all(isinstance(v, dict) for v in items))
    _limit(len(items), maximum)
    return items


def _generation_settings(settings, video):
    _require(settings.get("fit") != "blur")
    if video:
        generation_options(settings)
        count = settings.get("segments", 1)
        _require(type(count) is int and 1 <= count <= 4)
    else:
        _require("image_fit" not in settings and "segments" not in settings
                 and VIDEO_FRAMING.isdisjoint(settings))


def _safe_metadata(value):
    # User-authored text is preserved. Local paths, runtime state and JS
    # prototype properties are not part of the portable document contract.
    if isinstance(value, dict):
        for key, item in value.items():
            _require(key not in {"__proto__", "constructor", "prototype", "path", "modelPath",
                                 "model_path", "filename", "filePath", "file_path"})
            if key in ("model", "model_id", "modelName"):
                _require(isinstance(item, str) and not re.search(r"[/:\\]", item))
            if key == "image_fit":
                _require(item in ("cover", "contain"))
            _safe_metadata(item)
    elif isinstance(value, list):
        for child in value:
            _safe_metadata(child)


def _validate(title, doc):
    """Check version 2 editor invariants and enumerate every media-bearing field."""
    _require(isinstance(title, str) and 0 < len(title.strip()) <= 150)
    _require(isinstance(doc, dict) and doc.get("schema") == 2)
    doc.pop("pending", None)
    _safe_metadata(doc)
    _require(doc.keys() <= {"schema", "nodes", "edges", "groups", "assets", "assetInfo",
                            "timeline", "view", "exports"})
    media = {}
    fields = []

    def reference(url, kind=None, export=False):
        _require(isinstance(url, str) and (EXPORT.fullmatch(url) if export else
                 ASSET.fullmatch(url) or OUTPUT.fullmatch(url)))
        if url in media and kind:
            _require(media[url] in (None, kind))
        media[url] = kind or media.get(url)

    def asset(item, kinds=("image", "video", "audio")):
        _require(isinstance(item, dict) and item["kind"] in kinds)
        _require(isinstance(item.get("name", ""), str))
        if item["kind"] == "image":
            _require("segments" not in item)
        if not VIDEO_FRAMING.isdisjoint(item):
            _require(item["kind"] == "video")
            generation_options(item)
        reference(item["url"], item["kind"])
        fields.append(item)

    def sequence(data):
        _require(isinstance(data, dict) and "captionImages" not in data)
        projects.captions(data)
        for layer in projects.overlays(data):
            asset(layer, ("image", "video"))
        for shot in projects.cutaways(data):
            asset(shot, ("image", "video"))
        for key in ("width", "height"):
            _require(type(data[key]) is int and 64 <= data[key] <= 3840 and not data[key] % 2)
        _require(type(data["fps"]) is int and 1 <= data["fps"] <= 60)
        for track, maximum, kinds in (("clips", 64, ("image", "video")), ("audio", 16, ("audio",))):
            for clip in _objects(data.get(track, []), maximum):
                asset(clip, kinds)
                _identifier(clip["id"])
                projects.clip_fit(clip)
                projects.clip_camera(clip)
                projects.clip_speed(clip)
                projects.clip_fades(clip)
                _number(clip["duration"], .05, 600)
                _number(clip.get("start", 0), 0, 86400)
                _number(clip.get("at", 0), 0, 600)
                _number(clip.get("volume", 1), 0, 2)
                _require(type(clip.get("muted", False)) is bool)
                if "sourceDuration" in clip:
                    _number(clip["sourceDuration"], .05)
        if projects.work_area(data) is not None:
            # The renderer's cumulative frame checks also enforce the time limit.
            return
        clips = data.get("clips", [])
        overlaps = projects.transition_offsets(clips, data.get("audio", []), data["fps"])
        if not any(overlaps):
            # Retain the original tolerance for legacy hard cuts. For cuts
            # with overlaps, transition_offsets checks the edited duration.
            _require(sum(c["duration"] for c in clips) <= 600.000001)

    for a in _objects(doc["assets"], MAX_MEDIA):
        asset(a)
    info = doc.get("assetInfo", {})
    _require(isinstance(info, dict))
    for url, item in info.items():
        reference(url)
        _require(isinstance(item, dict) and isinstance(item.get("name", ""), str)
                 and type(item.get("favorite", False)) is bool)
        tags = item.get("tags", [])
        _require(isinstance(tags, list) and len(tags) <= 12)
        _require(all(isinstance(tag, str) and 1 <= len(tag) <= 24 and tag.strip() == tag for tag in tags))
        _require(len(set(tags)) == len(tags))
    nodes = {}
    for n in _objects(doc["nodes"], 4096):
        key = _identifier(n["id"])
        # The editor looks up node DOM elements by id. Only the UUIDs and
        # built-in/legacy identifiers produced by the studio are safe here.
        _require(NODE_ID.fullmatch(key) and key not in nodes)
        nodes[key] = n
        _number(n["x"])
        _number(n["y"])
        if n["type"] != "gen":
            _require(VIDEO_FRAMING.isdisjoint(n))
        if n["type"] == "text":
            _require(isinstance(n["prompt"], str))
        elif n["type"] == "gen":
            _require(isinstance(n["size"], str) and re.fullmatch(r"\d{1,5}x\d{1,5}", n["size"]))
            _require(isinstance(n["model"], str))
            _require(type(n.get("video", False)) is bool)
            _generation_settings(n, n.get("video"))
            _number(n.get("strength", .65), 0, 1)
            _number(n.get("steps", 4), 0, 10000)
            _number(n.get("seed", 0), 0, 2 ** 64)
            for version in _objects(n["versions"], MAX_MEDIA):
                asset(version, ("video",) if n.get("video") else ("image",))
                _identifier(version["id"])
                params = version.get("params", {})
                _require(isinstance(params, dict))
                _generation_settings(params, n.get("video"))
                if params.get("url"):
                    reference(params["url"], "image")
                    fields.append(params)
        elif n["type"] == "asset":
            asset(n["asset"])
        else:
            _require(n["type"] == "result")
    graph, ports = TopologicalSorter(), set()
    video_results, image_inputs = set(), set()
    for edge in _objects(doc["edges"], 8192):
        _identifier(edge["id"])
        src, dst, port = edge["from"], edge["to"], edge["port"]
        source, target = nodes[src], nodes[dst]
        _require((dst, port) not in ports)
        ports.add((dst, port))
        if port == "result":
            _require(source["type"] == "gen" and target["type"] == "result")
            if source.get("video"):
                video_results.add(dst)
        elif port == "text":
            _require(source["type"] == "text" and target["type"] == "gen" and not target.get("video"))
        else:
            _require(port == "image" and target["type"] == "gen" and
                     (source["type"] == "result" or
                      source["type"] == "asset" and source["asset"]["kind"] == "image"))
            image_inputs.add(src)
        graph.add(dst, src)
    _require(video_results.isdisjoint(image_inputs))
    graph.prepare()
    for g in _objects(doc["groups"], 2048):
        _identifier(g["id"])
        _require(isinstance(g["name"], str) and isinstance(g["ids"], list)
                 and len(g["ids"]) >= 2 and set(g["ids"]) <= nodes.keys())
    if doc.get("view") is not None:
        _number(doc["view"]["x"])
        _number(doc["view"]["y"])
        _number(doc["view"]["k"], .001, 100)
    if doc.get("timeline") is not None:
        sequence(doc["timeline"])
    for movie in _objects(doc.get("exports", []), 20):
        reference(movie["url"], "video", export=True)
        fields.append(movie)
        sequence(movie["sequence"])
    _limit(len(media), MAX_MEDIA)
    return media, fields


def _source(url, root, output):
    if m := ASSET.fullmatch(url):
        return projects.asset_path(root, m[1])
    if m := EXPORT.fullmatch(url):
        path = projects._directory(output, "exports") / m[1]
    else:
        path = output / OUTPUT.fullmatch(url)[1]
    if not path.is_file() or path.is_symlink():
        raise FileNotFoundError
    return path


def _json(obj):
    raw = json.dumps(obj, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()
    _limit(len(raw), MAX_DOCUMENT)
    return raw


def _digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def _pack(file, root, output, key, version, snapshot=None):
    # A named snapshot is immutable. In particular, do not merge newer film
    # receipts from the live project into an older portable archive.
    project = (projects._snapshots(root, key, snapshot) if snapshot is not None
               else projects._read(root, key, output))
    if project["version"] != version:
        raise projects.Conflict
    title, doc = project["title"], project["document"]
    media, _ = _validate(title, doc)
    files, written = {}, set()
    with zipfile.ZipFile(file, "w") as archive:
        for url, kind in media.items():
            path = _source(url, root, output)
            suffix = path.suffix[1:]
            _require(not kind or projects.MIME[suffix].startswith(kind + "/"))
            size = path.stat().st_size
            _limit(size, projects.MAX_ASSET)
            digest = _digest(path)
            if m := ASSET.fullmatch(url):
                _require(m[1] == digest)
            files[url] = f"{digest}.{suffix}"
            if digest not in written:
                _limit(file.tell() + size, MAX_BYTES)
                archive.write(path, "media/" + digest)
                written.add(digest)
        archive.writestr("project.json", _json(dict(format=FORMAT, title=title, document=doc, files=files)))
    _limit(file.tell(), MAX_BYTES)
    return file.tell()


def _check_directory(file):
    # Bound the central directory *before* ZipFile allocates objects for its entries.
    # Native files have no comments. ZIP64 may add a locator for large offsets.
    file.seek(0, 2)
    size = file.tell()
    _require(size >= 22)
    _limit(size, MAX_BYTES)
    file.seek(-22, 2)
    magic, disk, start, count, total, length, offset, comment = struct.unpack("<4s4H2IH", file.read(22))
    _require(magic == b"PK\x05\x06" and not (disk or start or comment) and count == total)
    _limit(total, MAX_MEDIA + 1)
    _limit(length, 512 * 1024)
    _require(size - offset - length in (22, 98))
    if size - offset - length == 98:
        file.seek(-98, 2)
        header = file.read(56)
        _require(header[:4] == b"PK\x06\x06" and
                 struct.unpack_from("<QQQ", header, 32) == (total, length, offset))
        _require(struct.unpack("<4sIQI", file.read(20)) == (b"PK\x06\x07", 0, size - 98, 1))
    elif size >= 42:
        file.seek(-42, 2)
        _require(file.read(4) != b"PK\x06\x07")


def _read_manifest(archive):
    names = set()
    total = 0
    for entry in archive.infolist():
        name = entry.filename
        _require(name == entry.orig_filename and name not in names and
                 (name == "project.json" or re.fullmatch(r"media/[a-f0-9]{64}", name)))
        _require(entry.compress_type == zipfile.ZIP_STORED and entry.compress_size == entry.file_size
                 and entry.flag_bits == 0 and not stat.S_ISLNK(entry.external_attr >> 16))
        _limit(entry.file_size, MAX_DOCUMENT if name == "project.json" else projects.MAX_ASSET)
        total += entry.file_size
        _limit(total, MAX_BYTES)
        names.add(name)
    obj = json.loads(archive.read("project.json").decode())
    _require(isinstance(obj, dict) and obj["format"] == FORMAT)
    title, doc, files = obj["title"], obj["document"], obj["files"]
    media, fields = _validate(title, doc)
    _require(isinstance(files, dict) and files.keys() == media.keys())
    sources = {}
    for url, name in files.items():
        _require(isinstance(name, str) and re.fullmatch(r"[a-f0-9]{64}\.[a-z0-9]{2,4}", name))
        digest, suffix = name.split(".")
        _require(suffix in projects.MIME and (not media[url] or
                 projects.MIME[suffix].startswith(media[url] + "/")))
        if m := ASSET.fullmatch(url):
            _require(digest == m[1])
        else:
            _require(url.endswith("." + suffix))
        _require(sources.setdefault(digest, suffix) == suffix)
    _require(names == {"project.json"} | {"media/" + d for d in sources})
    return title, doc, fields, files, sources


def _publish_movie(source, target, digest):
    if target.is_symlink():
        raise ValueError
    if target.exists():
        _require(_digest(target) == digest)
        return
    with tempfile.TemporaryDirectory(dir=target.parent) as folder:
        stage = Path(folder) / "movie.mp4"
        shutil.copyfile(source, stage)
        # On Windows rename is exclusive even on volumes without hard links.
        # On POSIX a hard link avoids rename's overwrite-on-collision behavior.
        if os.name == "nt":
            stage.rename(target)
        else:
            target.hardlink_to(stage)


def _unpack(file, root, output):
    _check_directory(file)
    with tempfile.TemporaryDirectory(dir=root) as folder:
        stage = Path(folder)
        with zipfile.ZipFile(file) as archive:
            title, doc, fields, files, sources = _read_manifest(archive)
            # Validate all media before publishing anything. Only local digest names
            # are used for staging, never the paths supplied in the ZIP directory.
            for digest, suffix in sources.items():
                path = stage / digest
                with archive.open("media/" + digest) as src, path.open("xb") as dst:
                    shutil.copyfileobj(src, dst, CHUNK)
                audio = projects.MIME[suffix].startswith("audio/")
                _require(_digest(path) == digest and projects._detect(path, audio) == suffix)

        mapped, movies, assets = {}, set(), set()
        for url, name in files.items():
            digest = name[:64]
            if EXPORT.fullmatch(url):
                mapped[url] = "/exports/" + digest[:32] + ".mp4"
                movies.add(digest)
            else:
                mapped[url] = "/api/assets/" + digest
                assets.add(digest)
        for field in fields:
            field["url"] = mapped[field["url"]]
        doc["assetInfo"] = {mapped[k]: v for k, v in doc.get("assetInfo", {}).items()}
        doc["pending"] = {}
        _limit(len(_json(doc)), MAX_DOCUMENT - 2048)
        for digest in movies:
            dest = projects._directory(output, "exports")
            dest.mkdir(exist_ok=True)
            _publish_movie(stage / digest, dest / (digest[:32] + ".mp4"), digest)
        for digest in assets:
            suffix = sources[digest]
            saved = projects._store(root, stage / digest, digest, projects.MIME[suffix].startswith("audio/"))
            _require(saved.suffix == "." + suffix)
            if (stage / digest).exists():
                _require(_digest(saved) == digest)
        return projects._save(root, None, dict(title=title.strip()[:140] + " · 导入副本", document=doc))


def _check_version(root, output, key, version):
    project = projects._read(root, key, output)
    if project["version"] != version:
        raise projects.Conflict
    return project


def _originals(document):
    # A saved draft may still have incomplete nodes or legacy IDs. Do not
    # require the entire graph to be ready for ZIP export to repair one file.
    originals = {}

    def add(item, expected=None):
        if not isinstance(item, dict):
            return
        url = item.get("url")
        if not isinstance(url, str) or not ASSET.fullmatch(url):
            return
        kind = expected or item.get("kind")
        _require(kind in ("video", "audio", "image", None))
        if kind:
            _require(originals.get(url) in (None, kind))
        originals[url] = kind or originals.get(url)

    for item in document.get("assets", []):
        add(item)
    for node in document.get("nodes", []):
        if not isinstance(node, dict):
            continue
        if node.get("type") == "asset":
            add(node.get("asset"))
        elif node.get("type") == "gen":
            for take in node.get("versions", []):
                add(take)
                if isinstance(take, dict):
                    add(take.get("params"), "image")
    for sequence in projects._sequences(document):
        for track in ("clips", "audio", "overlays", "cutaways"):
            for item in sequence.get(track, []):
                add(item)
    info = document.get("assetInfo")
    if isinstance(info, dict):
        for url in info:
            add(dict(url=url))
    return originals


def _recover(root, output, key, version, source, digest):
    project = _check_version(root, output, key, version)
    media = _originals(project["document"])
    url = "/api/assets/" + digest
    if url not in media:
        return None
    kind = media[url]
    suffix = projects._detect(source, kind == "audio")
    _require(not kind or projects.MIME[suffix].startswith(kind + "/"))
    with projects._WRITE_LOCK:
        # An edit or another restore may have won while the upload was running.
        if projects._read_raw(root, key)["version"] != version:
            raise projects.Conflict
        directory = projects._directory(root, "assets")
        for ext in projects.MIME:
            entry = directory / f"{digest}.{ext}"
            if entry.is_symlink() or entry.exists():
                raise FileExistsError
        target = directory / f"{digest}.{suffix}"
        if os.name == "nt":
            source.rename(target)
        else:
            target.hardlink_to(source)
    return {"url": url, "kind": projects.MIME[suffix].split("/")[0]}


def install(app: web.Application, root: Path, output: Path):
    queue = asyncio.Lock()

    async def recover(request):
        try:
            if request.content_type != "application/octet-stream":
                return projects._fail("请发送本地原件", 415)
            key, version = request.match_info["id"], int(request.query["version"])
            _require(version > 0)
            _limit(request.content_length or 0, projects.MAX_ASSET)
            await asyncio.to_thread(_check_version, root, output, key, version)
            directory = await asyncio.to_thread(projects._directory, root, "assets")
            with tempfile.TemporaryDirectory(dir=directory) as folder:
                source = Path(folder) / "original.part"
                digest = hashlib.sha256()
                with source.open("xb") as stream:
                    async for chunk in request.content.iter_chunked(CHUNK):
                        _limit(stream.tell() + len(chunk), projects.MAX_ASSET)
                        digest.update(chunk)
                        await asyncio.to_thread(stream.write, chunk)
                result = await asyncio.to_thread(_recover, root, output, key, version, source, digest.hexdigest())
            if result is None:
                return projects._fail("文件内容与此项目的原件不匹配", 422)
            return web.json_response(result, status=201)
        except TooLarge:
            return projects._fail("单个原件不能超过 1 GiB", 413)
        except projects.Conflict:
            return projects._fail("项目已更新，请重新检查素材", 409)
        except FileExistsError:
            response = projects._fail("原件位置已有文件，未覆盖", 409)
            response.headers["X-Yukii-Recovery"] = "exists"
            return response
        except FileNotFoundError:
            return projects._fail("未找到项目或本地素材目录", 404)
        except (ValueError, TypeError, KeyError, RecursionError, OverflowError):
            return projects._fail("项目或素材格式无效，请检查原件")
        except OSError:
            return projects._fail("无法写入原件，请检查本地存储", 500)

    async def bundle(request):
        if queue.locked():
            return projects._fail("正在处理其他项目包，请稍后重试", 429)
        try:
            async with queue:
                if request.method == "GET":
                    key, version = request.match_info["id"], int(request.query["version"])
                    _require(version > 0)
                    snapshot = request.match_info.get("snapshot")
                    with tempfile.TemporaryFile(dir=root) as file:
                        size = await asyncio.to_thread(_pack, file, root, output, key, version, snapshot)
                        filename = (f"YukiiFrame-archive-{snapshot[:8]}-v{version}.yukii.zip" if snapshot
                                    else f"YukiiFrame-{key}-v{version}.zip")
                        response = web.StreamResponse(headers={
                            "Content-Type": "application/zip",
                            "Content-Disposition": f'attachment; filename="{filename}"',
                            "Content-Length": str(size),
                            "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store",
                        })
                        await response.prepare(request)
                        file.seek(0)
                        while chunk := await asyncio.to_thread(file.read, CHUNK):
                            await response.write(chunk)
                        await response.write_eof()
                        return response
                if request.content_type != "application/zip":
                    return projects._fail("请选择 YukiiFrame 导出的 ZIP 项目包", 415)
                _limit(request.content_length or 0, MAX_BYTES)
                with tempfile.TemporaryFile(dir=root) as file:
                    async for chunk in request.content.iter_chunked(CHUNK):
                        _limit(file.tell() + len(chunk), MAX_BYTES)
                        await asyncio.to_thread(file.write, chunk)
                    record = await asyncio.to_thread(_unpack, file, root, output)
                return web.json_response(record, status=201)
        except TooLarge:
            return projects._fail("项目包超过容量或数量限制", 413)
        except projects.Conflict:
            return projects._fail("项目版本已更新，请重新打开后打包", 409)
        except FileNotFoundError:
            return projects._fail("项目、素材或成片文件缺失，无法打包", 404)
        except (ValueError, TypeError, KeyError, RecursionError, OverflowError, zipfile.BadZipFile,
                NotImplementedError, EOFError, struct.error):
            return projects._fail("项目包格式无效，或项目引用与素材校验不一致")
        except OSError:
            return projects._fail("项目包读写失败，请检查可用磁盘空间", 500)

    app.add_routes([web.post("/api/projects/{id}/recover", recover),
                    web.get("/api/projects/{id}/bundle", bundle, allow_head=False),
                    web.get("/api/projects/{id}/snapshots/{snapshot}/bundle", bundle, allow_head=False),
                    web.post("/api/bundles", bundle)])
