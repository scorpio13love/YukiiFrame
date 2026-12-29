"""Opt-in, read-only media verification for a saved project revision."""
import asyncio
import json
from pathlib import Path

from aiohttp import web

import media_verify
import project_bundle as bundle
import projects


def _stamp(path: Path):
    info = path.stat()
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def _revision(root, key):
    doc = _stamp(projects._project_path(root, key))
    try:
        history = _stamp(projects._history_path(root, key))
    except FileNotFoundError:
        history = None
    return key, doc, history


class References:
    """Avoid parsing up to two 8 MiB documents for every file in a scan."""
    def __init__(self, root):
        self.root = root
        self.revision = None
        self.version = None
        self.files = {}

    def lookup(self, key, version, url):
        revision = _revision(self.root, key)
        if self.revision != revision:
            # Keep missing export receipts for diagnosis even though the editor
            # normally hides them when a rendered file disappears.
            project = projects._read(self.root, key)
            files = bundle._originals(project["document"], include_outputs=True)
            if revision != _revision(self.root, key):
                raise projects.Conflict
            self.version, self.files, self.revision = project["version"], files, revision
        if version != self.version:
            raise projects.Conflict
        if url not in self.files:
            raise ValueError
        return self.files[url], revision


async def _while_connected(request, operation):
    # aiohttp does not cancel handlers on peer disconnect by default. In
    # particular, closing the dialog must stop a long-running FFmpeg decode.
    task = asyncio.create_task(operation)
    try:
        while not task.done():
            if request.transport is None or request.transport.is_closing():
                raise asyncio.CancelledError
            await asyncio.wait([task], timeout=.2)
        return task.result()
    finally:
        if not task.done():
            task.cancel()
        await asyncio.gather(task, return_exceptions=True)


def install(app, root: Path, output: Path, published):
    slot = asyncio.Lock()
    refs = References(root)

    async def inspect(request, key, version, url):
        asset = bundle.ASSET.fullmatch(url)
        generated = bundle.OUTPUT.fullmatch(url)
        if not (asset or generated or bundle.EXPORT.fullmatch(url)):
            return "invalid"
        kind, revision = await asyncio.to_thread(refs.lookup, key, version, url)
        if generated and not published(*generated[1].split(".", 1)):
            return "unavailable"
        try:
            path = await asyncio.to_thread(bundle._source, url, root, output)
            kind = kind or projects.MIME[path.suffix[1:]].split("/")[0]
            status = await _while_connected(request, media_verify.verify(path, kind, asset[1] if asset else None))
        except FileNotFoundError:
            status = "missing" if asset else "unavailable"
        except OSError:
            status = "failed"
        if revision != await asyncio.to_thread(_revision, root, key):
            raise projects.Conflict
        return status

    async def audit(request):
        try:
            if (request.content_length or 0) > 1024:
                return projects._fail("检查请求过大", 413)
            data = json.loads(await request.clone(client_max_size=1025).read())
            if not isinstance(data, dict) or set(data) != {"url"} or not isinstance(data["url"], str):
                raise ValueError
            key, version = request.match_info["id"], int(request.query["version"])
            if version <= 0:
                raise ValueError
            if slot.locked():
                return projects._fail("另一项深度检查正在运行，请稍后重试", 429)
            async with slot:
                status = await inspect(request, key, version, data["url"])
            return web.json_response({"status": status})
        except projects.Conflict:
            return projects._fail("项目或导出记录已更新，请重新检查素材", 409)
        except web.HTTPRequestEntityTooLarge:
            return projects._fail("检查请求过大", 413)
        except FileNotFoundError:
            return projects._fail("找不到当前项目", 404)
        except (KeyError, ValueError, TypeError, RecursionError):
            return projects._fail("无法核对此项目中的素材引用")
        except OSError:
            return projects._fail("读取项目失败", 500)

    app.router.add_post(r"/api/projects/{id:[a-f0-9]{32}}/verify", audit)
