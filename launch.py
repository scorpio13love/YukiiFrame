"""Launch a local YukiiFrame window and own only the server we start."""
import argparse
from contextlib import closing, contextmanager
import http.client
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import time
import webbrowser

BASE = Path(__file__).resolve().parent
HOST, PORT = "127.0.0.1", 7821
URL = f"http://{HOST}:{PORT}/"
MAX_BUNDLE = 4 * 1024 ** 3
LOCAL_ONLY = "只支持本地普通文件，请先将项目包复制到本机磁盘。"
UNKNOWN_RESULT = "未能确认导入结果。请先查看「本机项目」中是否已有副本，避免重复导入。"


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


def _local_package(value):
    raw = os.fspath(value)
    # Reject UNC, device paths, drive-relative paths and URLs before any stat.
    if (raw.replace("/", "\\").startswith("\\\\") or "://" in raw or "\0" in raw
            or (os.name == "nt" and ":" in re.sub(r"^[a-zA-Z]:[\\/]", "", raw))):
        raise BundleError(LOCAL_ONLY)
    if not raw.lower().endswith(".yukii.zip"):
        raise BundleError("请选择一个以 .yukii.zip 结尾的 YukiiFrame 项目包。")
    try:
        path = Path(os.path.abspath(raw))
        _check_volume(path)
        # A local-looking path may cross a junction or link to a remote share.
        for part in (*reversed(path.parents), path):
            info = part.lstat()
            if (stat.S_ISLNK(info.st_mode) or
                    getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT):
                raise BundleError(LOCAL_ONLY)
        if not stat.S_ISREG(info.st_mode):
            raise BundleError(LOCAL_ONLY)
        if not 0 < info.st_size <= MAX_BUNDLE:
            raise BundleError("项目包不能为空，且不能超过 4 GiB。")
        return path, info
    except (OSError, ValueError) as exc:
        raise BundleError("无法读取项目包，请检查文件位置和访问权限。") from exc


def _chunks(source, remaining):
    while remaining:
        block = source.read(min(remaining, 1024 * 1024))
        if not block:
            raise BundleError("上传期间文件已改变，请检查原项目包。")
        remaining -= len(block)
        yield block


def import_bundle(value):
    """Import exactly once on the same loopback connection as the identity check."""
    path, info = _local_package(value)
    attempted = False
    try:
        with path.open("rb") as source, closing(http.client.HTTPConnection(HOST, PORT, timeout=5)) as conn:
            opened = os.fstat(source.fileno())
            if (not stat.S_ISREG(opened.st_mode) or not os.path.samestat(opened, info)
                    or opened.st_size != info.st_size):
                raise BundleError("项目包已改变，请重新选择。")
            conn.request("GET", "/api/health")
            probe = conn.getresponse()
            if (probe.status != 200 or probe.getheader("X-YukiiFrame") != "1" or probe.will_close
                    or json.loads(probe.read(4096)) != {"status": "ok", "service": "YukiiFrame"}
                    or conn.sock is None):
                raise BundleError("未确认本机 YukiiFrame 服务，项目包未发送。")
            conn.auto_open = False  # Never reconnect to an unverified listener.
            conn.sock.settimeout(600)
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
            record = json.loads(reply.read(32 * 1024 * 1024))
            key = record.get("id")
            if not isinstance(key, str) or not re.fullmatch("[0-9a-f]{32}", key):
                raise BundleError(UNKNOWN_RESULT)
            timeline = record.get("document", {}).get("timeline")
            return f"{URL}?project={key}" + ("&timeline=1" if timeline else "")
    except (OSError, http.client.HTTPException, ValueError, AttributeError, RecursionError) as exc:
        message = UNKNOWN_RESULT if attempted else "本机服务校验或项目包读取失败，项目包未发送。"
        raise BundleError(message) from exc


def service_state():
    # Direct loopback connection. Never use a system HTTP proxy or follow redirects.
    conn = http.client.HTTPConnection(HOST, PORT, timeout=1)
    try:
        conn.connect()
    except ConnectionRefusedError:
        return "free"
    except OSError:
        return "busy"
    try:
        conn.request("GET", "/api/jobs")
        reply = conn.getresponse()
        if (reply.status == 200 and reply.getheader("X-YukiiFrame") == "1"
                and isinstance(json.loads(reply.read(4 * 1024 * 1024)).get("jobs"), list)):
            return "ready"
    except (OSError, http.client.HTTPException, ValueError, AttributeError, RecursionError):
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
    parser = argparse.ArgumentParser(description="启动 YukiiFrame 本地创作工作台")
    parser.add_argument("--browser", action="store_true", help="使用默认浏览器，访问原有站点数据")
    parser.add_argument("bundle", nargs="?", help="将一个本地 .yukii.zip 项目包导入为副本")
    options, extra = parser.parse_known_args(argv)
    if extra:
        print("只支持一个本地 .yukii.zip 项目包，可选参数为 --browser。")
        return 1
    if sys.version_info < (3, 11):
        print("请使用 Python 3.11 或更新版本，推荐 Python 3.13。")
        return 1

    server = None
    try:
        if options.bundle is not None:
            _local_package(options.bundle)
        with startup_lock():
            state = service_state()
            if state == "busy":
                print(f"端口 {PORT} 已被占用或服务无响应。请检查端口，或使用 python server.py --port 7822。")
                return 1
            if state == "free":
                print("正在启动 YukiiFrame，本地模型较多时可能需要稍等…", flush=True)
                server = subprocess.Popen([sys.executable, str(BASE / "server.py")], cwd=BASE)
                deadline = time.monotonic() + 45
                while service_state() != "ready":
                    if server.poll() is not None:
                        print(f"启动失败，请检查依赖和上述错误。当前 Python 为 {sys.executable}")
                        return 1
                    if time.monotonic() >= deadline:
                        print("启动超时，请检查模型目录及服务日志。")
                        return 1
                    time.sleep(.25)
        print(f"YukiiFrame 已就绪  {URL}", flush=True)
        if server is not None:
            print("请保留此终端。按 Ctrl+C 停止本地服务。", flush=True)
        url = URL
        if options.bundle is not None:
            print("正在校验项目包并导入副本…", flush=True)
            url = import_bundle(options.bundle)
        open_studio(options.browser, url)
        return server.wait() if server is not None else 0
    except KeyboardInterrupt:
        return 0
    except BundleError as exc:
        print(f"项目包未打开。{exc}")
        return 1
    except OSError as exc:
        print(f"启动失败，请检查项目目录权限和 Python 环境。{exc}")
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
