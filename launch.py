"""Launch a local YukiiFrame window and own only the server we start."""
import argparse
from contextlib import contextmanager
import http.client
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import webbrowser

BASE = Path(__file__).resolve().parent
HOST, PORT = "127.0.0.1", 7821
URL = f"http://{HOST}:{PORT}/"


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


def open_studio(browser_mode):
    if not browser_mode:
        for name, exe in browsers():
            profile = BASE / ".local" / "browser" / name
            try:
                profile.mkdir(parents=True, exist_ok=True)
                child = subprocess.Popen([
                    str(exe), f"--app={URL}", f"--user-data-dir={profile}",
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
        if webbrowser.open(URL):
            return
    except (OSError, webbrowser.Error):
        pass
    print(f"无法自动打开窗口，请在浏览器访问 {URL}")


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
    options = parser.parse_args(argv)
    if sys.version_info < (3, 11):
        print("请使用 Python 3.11 或更新版本，推荐 Python 3.13。")
        return 1

    server = None
    try:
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
        open_studio(options.browser)
        return server.wait() if server is not None else 0
    except KeyboardInterrupt:
        return 0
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
