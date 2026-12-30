"""Launch a local YukiiFrame window and own only the server we start."""
import argparse
from contextlib import closing, contextmanager
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import time
import unicodedata
from urllib.parse import quote
import uuid
import webbrowser

BASE = Path(__file__).resolve().parent
HOST, PORT = "127.0.0.1", 7821
if os.environ.get("YUKII_RUNTIME") == "editor" and os.environ.get("YUKII_EDITOR_HOME"):
    PORT = 7822
URL = f"http://{HOST}:{PORT}/"
MAX_BUNDLE = 4 * 1024 ** 3
MAX_ASSET = 1024 ** 3
MAX_SRT = 1024 ** 2
# Keep the launcher usable before server dependencies have been installed.
MEDIA = {
    "jpg": "image/jpeg", "jpeg": "image/jpeg", "png": "image/png", "webp": "image/webp", "gif": "image/gif",
    "mp4": "video/mp4", "mov": "video/quicktime", "webm": "video/webm", "mkv": "video/x-matroska",
    "wav": "audio/wav", "mp3": "audio/mpeg", "m4a": "audio/mp4", "flac": "audio/flac",
    "ogg": "audio/ogg", "aac": "audio/aac", "weba": "audio/webm",
}
LOCAL_ONLY = "只支持本地普通文件，请先将文件复制到本机磁盘。"
UNKNOWN_RESULT = "未能确认导入结果。请先查看「本机项目」中是否已有副本，避免重复导入。"
UNKNOWN_PROJECT = "未能确认新项目是否已创建。请先检查「本机项目」列表，避免重复导入。"
TRANSFER_ERRORS = (OSError, http.client.HTTPException, ValueError, AttributeError, RecursionError)


class BundleError(Exception):
    """A safe launcher message that never contains local filenames."""


def _check_volume(path):
    if os.name == "nt":
        import ctypes
        # Mapped drives can refer to a share even without a UNC prefix.
        if (not re.fullmatch("[a-zA-Z]:", path.drive)
                or ctypes.windll.kernel32.GetDriveTypeW(path.anchor) not in (2, 3, 5, 6)):
            raise BundleError(LOCAL_ONLY)
    elif sys.platform.startswith("linux") and Path("/proc/self/mountinfo").is_file():
        with open("/proc/self/mountinfo", encoding="utf-8", errors="surrogateescape") as mounts:
            for row in mounts:
                entry, _, source = row.partition(" - ")
                if source.split(" ", 1)[0] in ("nfs", "nfs4", "smbfs", "smb3", "cifs", "9p",
                                               "fuse.sshfs", "fuse.davfs", "ceph", "autofs"):
                    mount = re.sub(r"\\([0-7]{3})", lambda m: chr(int(m[1], 8)), entry.split(" ")[4])
                    if path.is_relative_to(mount):
                        raise BundleError(LOCAL_ONLY)


def _local_file(value, *, bundle=False, subtitle=False):
    raw = os.fspath(value)
    # Reject UNC, device paths, drive-relative paths and URLs before any stat.
    if (raw.replace("/", "\\").startswith("\\\\") or "://" in raw or "\0" in raw
            or (os.name == "nt" and ":" in re.sub(r"^[a-zA-Z]:[\\/]", "", raw))):
        raise BundleError(LOCAL_ONLY)
    if bundle and not raw.lower().endswith(".yukii.zip"):
        raise BundleError("请选择一个以 .yukii.zip 结尾的 YukiiFrame 项目包。")
    if subtitle and Path(raw).suffix.lower() != ".srt":
        raise BundleError("请选择 SRT 字幕。")
    if not bundle and not subtitle and Path(raw).suffix[1:].lower() not in MEDIA:
        raise BundleError("只支持图片、视频或音频。项目包请单独打开。")
    try:
        path = Path(os.path.abspath(raw))
        _check_volume(path)
        # A local-looking path may cross a junction or link to a remote share.
        for part in (*reversed(path.parents), path):
            info = part.lstat()
            if (stat.S_ISLNK(info.st_mode) or
                    getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT):
                raise BundleError(LOCAL_ONLY)
        if not stat.S_ISREG(info.st_mode) or (not bundle and info.st_nlink > 1):
            raise BundleError(LOCAL_ONLY)
        if bundle and not 0 < info.st_size <= MAX_BUNDLE:
            raise BundleError("项目包不能为空，且不能超过 4 GiB。")
        if subtitle and not 0 < info.st_size <= MAX_SRT:
            raise BundleError("SRT 字幕不能为空，且不能超过 1 MiB。")
        if not bundle and not subtitle and not 0 < info.st_size <= MAX_ASSET:
            raise BundleError("素材不能为空，且单个文件不能超过 1 GiB。")
        return path, info
    except (OSError, ValueError) as exc:
        raise BundleError("无法读取文件，请检查文件位置和访问权限。") from exc


def _local_package(value):
    return _local_file(value, bundle=True)


def _media_header(ext, head):
    """Reject obvious non-media before startup. The server verifies actual uploads."""
    if len(head) < 12:
        return False
    if ext in ("jpg", "jpeg"):
        return head.startswith(b"\xff\xd8\xff")
    if ext in ("webp", "wav"):
        return head.startswith(b"RIFF") and head[8:12] == (b"WEBP" if ext == "webp" else b"WAVE")
    if ext in ("mp4", "mov", "m4a"):
        return head[4:8] == b"ftyp" and head[8:12] not in (b"avif", b"heic", b"mif1")
    if ext in ("webm", "weba", "mkv"):
        return head.startswith(b"\x1aE\xdf\xa3")
    if ext in ("mp3", "aac"):
        return head.startswith(b"ID3") or (head[0] == 255 and head[1] & 0xe0 == 0xe0)
    return head.startswith({"png": b"\x89PNG\r\n\x1a\n", "gif": (b"GIF87a", b"GIF89a"),
                            "flac": b"fLaC", "ogg": b"OggS"}[ext])


def _check_filename(path):
    if "\\" in path.name or not path.name.replace("\u200d", "").isprintable():
        raise BundleError("素材文件名含不支持的字符，请重命名后再试。")


def _media_files(values):
    if not 1 <= len(values) <= 64:
        raise BundleError("一次可导入 1 到 64 份素材。")
    files = []
    for value in values:
        path, info = _local_file(value)
        _check_filename(path)
        ext = path.suffix[1:].lower()
        with path.open("rb") as source:
            if not _media_header(ext, source.read(12)):
                raise BundleError(f"第 {len(files) + 1} 份素材的文件头与格式不符。")
        files.append((path, info, MEDIA[ext]))
    return files


def _parse_srt(data):
    """Mirror web/captions.js without importing the server or its dependencies."""
    if not 0 < len(data) <= MAX_SRT:
        raise BundleError("SRT 字幕不能为空，且不能超过 1 MiB。")
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        encodings = ("utf-16",)
    elif data.startswith(b"\xef\xbb\xbf"):
        encodings = ("utf-8-sig",)
    else:
        encodings = ("utf-8", "gb18030")
    for encoding in encodings:
        try:
            text = data.decode(encoding)
            break
        except UnicodeDecodeError:
            pass
    else:
        raise BundleError("无法读取字幕编码，请另存为 UTF-8 后导入。")

    # ECMAScript trim includes BOM but excludes C0/C1 separators.
    spaces = (" \t\n\r\v\f\xa0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007"
              "\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff")
    cues = []

    def milliseconds(value):
        match = re.fullmatch(r"(\d{2}):([0-5]\d):([0-5]\d)[,.](\d{3})", value.strip(spaces), re.ASCII)
        if not match:
            raise BundleError(f"第 {len(cues) + 1} 条字幕时间格式无效，请使用 00:00:00,000。")
        h, m, s, ms = map(int, match.groups())
        return ((h * 60 + m) * 60 + s) * 1000 + ms

    previous = 0
    block = []
    for line in (text.removeprefix("\ufeff").replace("\r\n", "\n") + "\n").split("\n"):
        if line.strip(spaces):
            block.append(line)
            continue
        if not block:
            continue
        if len(cues) >= 64:
            raise BundleError("字幕轨最多支持 64 条字幕。")
        if re.fullmatch("[0-9]+", block[0].strip(spaces)):
            block.pop(0)
        if not block or block[0].count("-->") != 1:
            raise BundleError(f"第 {len(cues) + 1} 条字幕缺少 SRT 时间范围。")
        start, end = map(milliseconds, block[0].split("-->"))
        if start < previous or end - start < 50 or end > 600000:
            raise BundleError("字幕须在 0 至 600 秒内按时间排序且不重叠，时长至少 0.05 秒。")
        caption = "\n".join(block[1:])
        if (not caption or len(caption) > 100 or len(block) > 3
                or re.search(r"[\x00-\x09\x0b-\x1f\x7f-\x9f\ud800-\udfff]", caption)):
            raise BundleError("字幕最多 100 个字符、两行，每行不能为空，不能含控制字符。")
        cues.append(dict(id=str(uuid.uuid4()), start=start / 1000, end=end / 1000,
                         text=caption, position="bottom", style="plain"))
        previous = end
        block.clear()
    if not cues:
        raise BundleError("未读取到 SRT 字幕。")
    return cues


def _check_subtitle(current, expected):
    if (not stat.S_ISREG(current.st_mode) or not os.path.samestat(current, expected)
            or current.st_size != expected.st_size or current.st_mtime_ns != expected.st_mtime_ns):
        raise BundleError("字幕在导入前已改变，请重新选择。")


def _prepare_media(values):
    media, subtitles = [], []
    for value in values:
        (subtitles if Path(value).suffix.lower() == ".srt" else media).append(value)
    if len(subtitles) > 1:
        raise BundleError("一次只能打开一份 SRT 字幕。")
    if not subtitles:
        return _media_files(media), None
    files = _media_files(media) if media else []
    path, info = _local_file(subtitles[0], subtitle=True)
    _check_filename(path)
    with path.open("rb") as source:
        _check_subtitle(os.fstat(source.fileno()), info)
        data = source.read(MAX_SRT + 1)
        _check_subtitle(os.fstat(source.fileno()), info)
    if len(data) != info.st_size:
        raise BundleError("未能读取完整字幕，请重新选择。")
    return files, (path, info, _parse_srt(data))


def _chunks(source, remaining, digest=None):
    while remaining:
        block = source.read(min(remaining, 1024 * 1024))
        if not block:
            raise BundleError("上传期间文件已改变，请检查原文件。")
        remaining -= len(block)
        if digest is not None:
            digest.update(block)
        yield block


def _read_json(reply, limit):
    body = reply.read(limit + 1)
    if len(body) > limit:
        raise ValueError
    return json.loads(body)


def _studio_url(port):
    return URL if port is None else f"http://{HOST}:{port}/"


def _healthy(conn, *, reuse=False):
    conn.request("GET", "/api/health")
    probe = conn.getresponse()
    return (probe.status == 200 and probe.getheader("X-YukiiFrame") == "1"
            and not (reuse and probe.will_close)
            and _read_json(probe, 4096) == {"status": "ok", "service": "YukiiFrame"})


@contextmanager
def _verified_connection(port=None):
    with closing(http.client.HTTPConnection(HOST, PORT if port is None else port, timeout=5)) as conn:
        if not _healthy(conn, reuse=True) or conn.sock is None:
            raise BundleError("未确认本机 YukiiFrame 服务，文件未发送。")
        conn.auto_open = False  # Never reconnect to an unverified listener.
        conn.sock.settimeout(600)
        yield conn


def _project_id(record):
    key = record.get("id")
    if not isinstance(key, str) or not re.fullmatch("[0-9a-f]{32}", key):
        raise ValueError
    return key


def _list_projects(port=None):
    """Read the local catalogue only, without starting a service or opening a window."""
    try:
        with _verified_connection(port) as conn:
            conn.sock.settimeout(10)
            conn.request("GET", "/api/projects")
            reply = conn.getresponse()
            if reply.status != 200 or reply.getheader("X-YukiiFrame") != "1":
                raise ValueError
            projects = _read_json(reply, 8 * 1024 ** 2).get("projects")
        if not isinstance(projects, list):
            raise ValueError
        lines = []
        for project in projects:
            key = _project_id(project)
            title = project.get("title")
            if not isinstance(title, str):
                raise ValueError
            # Keep one terminal line per record, including for pasted ANSI
            # escapes, Unicode line breaks and bidirectional control marks.
            clean = "".join(c if c.isprintable() else " " for c in title[:150]).strip()
            encoding = sys.stdout.encoding or "utf-8"
            clean = clean.encode(encoding, "replace").decode(encoding)
            lines.append(f"{key}  {clean or '未命名项目'}")
    except (BundleError, *TRANSFER_ERRORS):
        print("无法读取本机项目列表。请先启动 YukiiFrame 本机服务，再重试。")
        return 1
    print("\n".join(lines) or "本机尚无项目。")
    return 0


def import_bundle(value, *, port=None):
    """Import exactly once on the same loopback connection as the identity check."""
    path, info = _local_package(value)
    attempted = False
    try:
        with path.open("rb") as source, _verified_connection(port) as conn:
            opened = os.fstat(source.fileno())
            if (not stat.S_ISREG(opened.st_mode) or not os.path.samestat(opened, info)
                    or opened.st_size != info.st_size):
                raise BundleError("项目包已改变，请重新选择。")
            attempted = True
            conn.request("POST", "/api/bundles", body=_chunks(source, opened.st_size),
                         headers={"Content-Type": "application/zip", "Content-Length": str(opened.st_size)})
            reply = conn.getresponse()
            if reply.getheader("X-YukiiFrame") != "1":
                raise BundleError(UNKNOWN_RESULT)
            if reply.status != 201:
                raise BundleError({
                    400: "项目包格式无效，或项目引用与素材校验不一致。",
                    413: "项目包超过容量或数量限制。",
                    429: "正在处理其他项目包，请稍后再试。",
                    500: "项目包读写失败，请检查可用磁盘空间。",
                }.get(reply.status, UNKNOWN_RESULT))
            # A project is at most 8 MiB on disk. JSON escaping can expand it.
            record = _read_json(reply, 32 * 1024 * 1024)
            key = _project_id(record)
            timeline = record.get("document", {}).get("timeline")
            return f"{_studio_url(port)}?project={key}" + ("&timeline=1" if timeline else "")
    except TRANSFER_ERRORS as exc:
        message = UNKNOWN_RESULT if attempted else "本机服务校验或项目包读取失败，项目包未发送。"
        raise BundleError(message) from exc


def _upload_asset(conn, path, expected, mime):
    # Startup can take several seconds. Recheck the entire path and the
    # identity of the open file, including replacements of equal size.
    _local_file(path)
    digest = hashlib.sha256()
    with path.open("rb") as source:
        opened = os.fstat(source.fileno())
        if (not stat.S_ISREG(opened.st_mode) or not os.path.samestat(opened, expected)
                or opened.st_size != expected.st_size or opened.st_mtime_ns != expected.st_mtime_ns):
            raise BundleError("素材在导入前已改变，未创建项目。")
        conn.request("POST", "/api/assets", body=_chunks(source, opened.st_size, digest),
                     headers={"Content-Type": mime, "Content-Length": str(opened.st_size),
                              "X-File-Name": quote(path.name, safe="")})
        if os.fstat(source.fileno()).st_mtime_ns != opened.st_mtime_ns:
            raise BundleError("素材在上传期间已改变，未创建项目。")
    reply = conn.getresponse()
    if (reply.status != 200 or reply.getheader("X-YukiiFrame") != "1" or reply.will_close
            or conn.sock is None):
        raise ValueError
    record = _read_json(reply, 4096)
    key = digest.hexdigest()
    url = f"/api/assets/{key}"
    kind = mime.split("/")[0]
    if (record.get("id") != key or record.get("url") != url or record.get("kind") != kind
            or type(record.get("size_bytes")) is not int or record["size_bytes"] != opened.st_size):
        raise ValueError
    return dict(id=key, url=url, kind=kind, size_bytes=opened.st_size, name=path.name)


def _media_title(stem, count):
    # HTML maxlength counts UTF-16 code units. Reserve the suffix before
    # shortening and avoid leaving the first half of a joined emoji.
    suffix = f" 等 {count} 份素材" if count > 1 else ""
    stem = stem.strip()
    limit = 2 * (80 - len(suffix))
    title = stem.encode("utf-16-le")[:limit].decode("utf-16-le", errors="ignore")
    while title and len(title) < len(stem):
        following = stem[len(title)]
        if (title.endswith("\u200d") or following == "\u200d"
                or unicodedata.category(following).startswith("M")
                or "\U0001f3fb" <= following <= "\U0001f3ff"):
            title = title[:-1]
        else:
            break
    # Regional indicators form flag emoji in pairs.
    if len(title) < len(stem) and "\U0001f1e6" <= stem[len(title)] <= "\U0001f1ff":
        indicators = re.search(r"[\U0001f1e6-\U0001f1ff]+$", title)
        if indicators and len(indicators[0]) % 2:
            title = title[:-1]
    return (title.rstrip() or "新项目") + suffix


def _import_media(files, subtitle=None, *, port=None):
    """Create one project only after the complete, ordered upload succeeds."""
    document = dict(schema=2, nodes=[], edges=[], groups=[], assets=[], timeline=None, view=None)
    if subtitle:
        path, expected, cues = subtitle
        _, current = _local_file(path, subtitle=True)
        _check_subtitle(current, expected)
        document["timeline"] = dict(width=1280, height=720, fps=24, clips=[], audio=[], captions=cues)
    title = _media_title(files[0][0].stem, len(files)) if files else "字幕分镜"
    seen = set()
    message = "本机服务校验失败，未创建项目。"
    try:
        with _verified_connection(port) as conn:
            for i, item in enumerate(files):
                print(f"正在上传素材 {i + 1}/{len(files)}…", flush=True)
                message = f"第 {i + 1} 份素材上传或校验失败，未创建项目。请检查文件格式和磁盘空间。"
                asset = _upload_asset(conn, *item)
                if asset["url"] not in seen:
                    document["assets"].append(asset)
                    seen.add(asset["url"])
                document["nodes"].append(dict(id=str(uuid.uuid4()), type="asset", asset=asset,
                                              x=(i % 4) * 350, y=(i // 4) * 365))
            print("正在创建项目…", flush=True)
            body = json.dumps(dict(title=title, document=document), ensure_ascii=False).encode("utf-8")
            message = UNKNOWN_PROJECT
            conn.request("POST", "/api/projects", body=body, headers={"Content-Type": "application/json"})
            reply = conn.getresponse()
            if reply.status != 201 or reply.getheader("X-YukiiFrame") != "1":
                raise BundleError(message)
            key = _project_id(_read_json(reply, 1024 * 1024))
            action = "roughcut" if files else "storyboard"
            return f"{_studio_url(port)}?project={key}&{action}=1"
    except TRANSFER_ERRORS as exc:
        raise BundleError(message) from exc


def service_state(port=None):
    # Direct loopback connection. Never use a system HTTP proxy or follow redirects.
    conn = http.client.HTTPConnection(HOST, PORT if port is None else port, timeout=1)
    try:
        conn.connect()
    except ConnectionRefusedError:
        return "free"
    except OSError:
        return "busy"
    try:
        if _healthy(conn):
            return "ready"
    except TRANSFER_ERRORS:
        pass
    finally:
        conn.close()
    return "busy"


def browsers():
    """Prefer standard installed locations, never an executable in the current folder."""
    if sys.platform != "win32":
        return
    for name, relative in (
        ("edge", "Microsoft/Edge/Application/msedge.exe"),
        ("chrome", "Google/Chrome/Application/chrome.exe"),
    ):
        for key in ("ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "LOCALAPPDATA"):
            root = os.environ.get(key)
            if root and Path(root).is_absolute():
                path = Path(root) / relative
                if path.is_file():
                    yield name, path
                    break


def open_studio(browser_mode, url=None):
    url = url or URL
    if not browser_mode:
        for name, exe in browsers():
            profile = BASE / ".local" / "browser" / name
            try:
                profile.mkdir(parents=True, exist_ok=True)
                child = subprocess.Popen([
                    str(exe), f"--app={url}", f"--user-data-dir={profile}",
                    "--no-first-run", "--no-default-browser-check", "--disable-background-networking",
                ])
                # A running process or a handoff to an existing window both count.
                if child.wait(timeout=.35) == 0:
                    return
            except subprocess.TimeoutExpired:
                return
            except OSError:
                continue
    try:
        if webbrowser.open(url):
            return
    except (OSError, webbrowser.Error):
        pass
    print(f"无法自动打开窗口，请在浏览器访问 {url}")


@contextmanager
def startup_lock():
    """Serialize concurrent double-clicks only until the HTTP service is ready."""
    path = BASE / ".local" / "launch.lock"
    path.parent.mkdir(exist_ok=True)
    with path.open("a+b") as guard:
        if os.name == "nt":
            import msvcrt
            deadline = time.monotonic() + 50
            while True:
                try:
                    msvcrt.locking(guard.fileno(), msvcrt.LK_NBLCK, 1)
                    break
                except OSError:
                    if time.monotonic() >= deadline:
                        raise TimeoutError("另一个启动进程仍在运行，请稍后重试")
                    time.sleep(.25)
        else:
            import fcntl
            fcntl.flock(guard, fcntl.LOCK_EX)
        yield  # closing the handle releases the OS lock, including after an error


def main(argv=None):
    parser = argparse.ArgumentParser(description="启动 YukiiFrame 本地创作工作台",
                                     allow_abbrev=False, exit_on_error=False)
    parser.add_argument("--browser", action="count", default=0, help="使用默认浏览器，访问原有站点数据")
    parser.add_argument("--port", action="append", metavar="N",
                        help="仅连接已启动的本机服务（1 到 65535）。优先于环境变量 YUKII_PORT")
    parser.add_argument("--project", action="append", metavar="ID", help="打开指定的本机项目")
    parser.add_argument("--frame", action="append", metavar="N", help="定位时间线第 N 帧，与 --project 配合使用")
    parser.add_argument("--list-projects", action="count", default=0, help="从已启动的本机服务列出项目 ID 和标题")
    parser.add_argument("files", nargs="*", help="一个 .yukii.zip 项目包、一份 SRT 字幕，或 1 到 64 份本地图片、视频和音频（可附一份 SRT 字幕）")
    # Do not let argparse include arbitrary file names or option values in diagnostics.
    try:
        options, extra = parser.parse_known_intermixed_args(argv)
    except argparse.ArgumentError:
        print("启动参数不完整或格式错误，请使用 --help 查看用法。")
        return 1
    if extra or options.browser > 1 or options.list_projects > 1:
        print("启动参数无效或重复，请使用 --help 查看用法。")
        return 1
    # An explicit port, even the default number, always means connect-only.
    port = options.port[0] if options.port else os.environ.get("YUKII_PORT")
    if port is not None:
        if (len(options.port or []) > 1 or not re.fullmatch("[1-9][0-9]{0,4}", port)
                or int(port) > 65535):
            print("请检查 --port 或 YUKII_PORT。端口仅接受一个 1 到 65535 的整数，不得有前导零。")
            return 1
        port = int(port)
    if sys.version_info < (3, 11):
        print("请使用 Python 3.11 或更新版本，推荐 Python 3.13。")
        return 1

    server = None
    try:
        files = options.files
        if options.list_projects:
            if files or options.project or options.frame or options.browser:
                print("--list-projects 只能与 --port 一起使用或单独使用。")
                return 1
            return _list_projects(port)
        url = _studio_url(port)
        if options.project:
            if files or len(options.project) != 1 or not re.fullmatch("[0-9a-f]{32}", options.project[0]):
                print("--project 只接受一个 32 位小写十六进制项目 ID，不能与文件导入混用。")
                return 1
            url += "?project=" + options.project[0]
        if options.frame:
            if (not options.project or len(options.frame) != 1
                    or not re.fullmatch("[1-9][0-9]{0,4}", options.frame[0]) or int(options.frame[0]) > 36000):
                print("--frame 需配合 --project 使用，仅接受一个不含前导零的帧号（1 到 36000）。")
                return 1
            url += "&timeline=1&frame=" + options.frame[0]
        bundle = len(files) == 1 and files[0].lower().endswith(".yukii.zip")
        if bundle:
            _local_package(files[0])
        elif files:
            media, subtitle = _prepare_media(files)
        if port is not None:
            if service_state(port) != "ready":
                print(f"无法确认本机端口 {port} 上的 YukiiFrame 服务。请先启动指定服务或检查端口。")
                return 1
        else:
            with startup_lock():
                state = service_state()
                if state == "busy":
                    print(f"端口 {PORT} 已被占用或服务无响应。如已在其他端口启动，请使用 --port 指定端口。")
                    return 1
                if state == "free":
                    print("正在启动 YukiiFrame，本地模型较多时可能需要稍等…", flush=True)
                    server = subprocess.Popen([sys.executable, str(BASE / "server.py")], cwd=BASE)
                    deadline = time.monotonic() + 45
                    while service_state() != "ready":
                        if server.poll() is not None:
                            print("启动失败，请检查 Python 依赖和上述错误。")
                            return 1
                        if time.monotonic() >= deadline:
                            print("启动超时，请检查模型目录及服务日志。")
                            return 1
                        time.sleep(.25)
        print(f"YukiiFrame 已就绪  {_studio_url(port)}", flush=True)
        if server is not None:
            print("请保留此终端。按 Ctrl+C 停止本地服务。", flush=True)
        if bundle:
            print("正在校验项目包并导入副本…", flush=True)
            url = import_bundle(files[0], port=port)
        elif files:
            url = _import_media(media, subtitle, port=port)
        open_studio(bool(options.browser), url)
        return server.wait() if server is not None else 0
    except KeyboardInterrupt:
        return 0
    except BundleError as exc:
        print(f"未能打开所选文件。{exc}")
        return 1
    except OSError:
        print("启动失败，请检查文件和项目目录权限及 Python 环境。")
        return 1
    finally:
        if server is not None and server.poll() is None:
            server.terminate()
            try:
                server.wait(timeout=5)
            except subprocess.TimeoutExpired:
                server.kill()
                server.wait()


if __name__ == "__main__":
    sys.exit(main())
