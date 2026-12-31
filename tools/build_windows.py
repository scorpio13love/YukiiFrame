"""Build and smoke-test the self-contained Windows x64 editor installer."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from urllib.request import urlopen
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[1]
TOOLS = ROOT / "tools"
URL = "https://www.python.org/ftp/python/3.12.10/python-3.12.10-embed-amd64.zip"
DIGEST = "4acbed6dd1c744b0376e3b1cf57ce906f9dc9e95e68824584c8099a63025a3c3"


def prepare(dest, args):
    runtime = dest / "runtime"
    if args.runtime:
        data = args.runtime.read_bytes()
    else:
        with urlopen(URL, timeout=90) as remote:
            data = remote.read()
    if hashlib.sha256(data).hexdigest() != DIGEST:
        raise ValueError("Python runtime checksum mismatch")
    path = dest.parent / "python.zip"
    path.write_bytes(data)
    with ZipFile(path) as archive:
        archive.extractall(runtime)
    # Isolated search path. Never import user-site or application files from cwd.
    (runtime / "python312._pth").write_text("python312.zip\n.\npackages\n..\n", encoding="ascii")
    cmd = [sys.executable, "-m", "pip", "--disable-pip-version-check", "install",
           "--require-hashes", "--only-binary=:all:", "--no-compile", "--target", str(runtime / "packages"),
           "-r", str(TOOLS / "windows-editor.lock")]
    if args.wheels:
        cmd.extend(["--no-index", "--find-links", str(args.wheels.resolve())])
    subprocess.run(cmd, check=True)
    # Share the container's explicit source list. No models, library, tests or Git metadata.
    entries = (ROOT / ".dockerignore").read_text(encoding="utf8").splitlines()
    paths = ["LICENSE", "launch.py"] + [s[1:] for s in entries if s.startswith("!") and
                                        (s.endswith(".py") or s.startswith("!web/") and not s.endswith("/"))]
    for name in paths:
        if name not in ("launch.py", "LICENSE") and (len(Path(name).parts) > 2 or
                Path(name).parent not in (Path("."), Path("web"))):
            raise ValueError("Unexpected package entry")
        (dest / name).parent.mkdir(exist_ok=True)
        shutil.copyfile(ROOT / name, dest / name)
    shutil.copyfile(TOOLS / "windows" / "Editor.cmd", dest / "Editor.cmd")


def package_files(app):
    # Pip's generated CLI wrappers embed the absolute path of the build
    # interpreter. Only the embedded python.exe and importable packages are used.
    paths = (ROOT, Path.home(), Path(sys.executable))
    private = {value.lower().encode(encoding) for path in paths
               for value in (str(path), path.as_posix()) for encoding in ("utf8", "utf-16le")}
    for source in sorted(app.rglob("*")):
        if not source.is_file():
            continue
        rel = source.relative_to(app).as_posix()
        if rel.lower().startswith(("runtime/packages/bin/", "runtime/packages/scripts/")):
            continue
        if source.name == "direct_url.json":
            raise ValueError("Local package metadata detected")
        content = source.read_bytes().lower()
        if any(token in content for token in private):
            raise ValueError("Private build path in " + rel)
        yield source, rel


def smoke(exe, root, browser):
    extracted = root / "Test Editor"
    subprocess.run([str(exe), "--extract", str(extracted)], check=True, timeout=90)
    if subprocess.run([str(exe), "--extract", str(extracted)], timeout=30).returncode == 0:
        raise RuntimeError("Installer allowed overwrite")
    runtime = str(extracted / "runtime" / "python.exe")
    env = dict(os.environ, YUKII_RUNTIME="editor", YUKII_EDITOR_HOME=str(root / "Data"))
    subprocess.run([runtime, "-B", "-X", "utf8", "-c",
                    "import launch,render,server; assert launch.PORT==7822; print('Editor imports OK')"],
                   cwd=extracted, env=env, check=True)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    server = subprocess.Popen([runtime, "-B", "-X", "utf8", "server.py", "--port", str(port)],
                              cwd=extracted, env=env)
    try:
        base = f"http://127.0.0.1:{port}"
        for _ in range(120):
            if server.poll() is not None:
                raise RuntimeError("Packaged server exited")
            try:
                with urlopen(base + "/api/models", timeout=2) as r:
                    if not json.load(r)["editor_only"]:
                        raise RuntimeError("Editor runtime mismatch")
                break
            except OSError:
                time.sleep(.25)
        else:
            raise RuntimeError("Editor startup timed out")
        for route in ["/", "/studio.js", "/camera.js", "/timeline.js", "/tracks.css", "/vault.js",
                      "/vault.css", "/frame-pair.js", "/lighthouse.mp4", "/api/projects", "/api/cast", "/api/vault"]:
            with urlopen(base + route, timeout=5) as r:
                if not r.read():
                    raise RuntimeError("Empty route " + route)
        if not (root / "Data" / "outputs").is_dir():
            raise RuntimeError("Workspace must be separate from program files")
        if browser:
            ffmpeg = subprocess.check_output([runtime, "-B", "-X", "utf8", "-c",
                                              "import render; print(render.tools()[0])"],
                                             cwd=extracted, env=env, encoding="utf8").strip()
            for name in ("edit-groups", "tracks", "frame-pair", "shot-link"):
                subprocess.run(["node", str(ROOT / "tests" / (name + ".cjs"))], check=True,
                               env=dict(env, YUKII_URL=base, YUKII_FFMPEG=ffmpeg), cwd=ROOT, timeout=180)
    finally:
        server.terminate()
        server.wait(timeout=20)
    print("PASS installer extraction, overwrite protection, editor launch and API")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runtime", type=Path, help="cached official embeddable Python ZIP")
    parser.add_argument("--wheels", type=Path, help="offline wheel directory")
    parser.add_argument("--browser", action="store_true", help="test packaged editor with Chrome and FFmpeg")
    args = parser.parse_args()
    if sys.platform != "win32" or sys.version_info[:2] != (3, 12) or sys.maxsize < 2**32:
        raise SystemExit("Use Windows x64 and CPython 3.12 x64")
    out = ROOT / ".local" / "dist"
    out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp).resolve()
        app = root / "app"
        prepare(app, args)
        with ZipFile(root / "Editor.zip", "w", compression=ZIP_DEFLATED) as archive:
            for source, relative in package_files(app):
                archive.write(source, relative)
        compiler = Path(os.environ["SystemRoot"]) / "Microsoft.NET" / "Framework64" / "v4.0.30319" / "csc.exe"
        exe = root / "YukiiFrame-Editor-Setup-x64.exe"
        subprocess.run([str(compiler), "/nologo", "/target:winexe", "/platform:x64", "/optimize+",
                        "/codepage:65001", "/resource:Editor.zip,Editor.zip", "/out:" + exe.name,
                        "/reference:System.IO.Compression.dll", "/reference:System.IO.Compression.FileSystem.dll",
                        "/reference:Microsoft.CSharp.dll", "/reference:System.Windows.Forms.dll",
                        str(TOOLS / "windows" / "Setup.cs")], cwd=root, check=True)
        smoke(exe, root, args.browser)
        digest = hashlib.sha256(exe.read_bytes()).hexdigest()
        shutil.copyfile(exe, out / exe.name)
        (out / (exe.name + ".sha256")).write_text(f"{digest}  {exe.name}\n", encoding="ascii")
        print(f"{exe.name}  SHA256 {digest}")


if __name__ == "__main__":
    main()
