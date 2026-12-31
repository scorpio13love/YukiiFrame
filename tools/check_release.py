"""Offline release preflight. Never print matched content, identity values or Git errors.

Run python tools/check_release.py from the candidate worktree. Inspects all
commits reachable from local main and HEAD, index blobs and nonignored worktree
files. Only these two refs are covered. Ignored local data is not enumerated.
Exit 0 = no matches, 1 = review findings, 2 = incomplete scan.
"""
import hashlib
import os
from pathlib import Path
import re
import subprocess

BASE = Path(__file__).resolve().parents[1]
LIMIT = 8 * 1024 * 1024
# Only these exact, visually reviewed demo assets are public. Renames,
# replacements, project exports and unreviewed media still fail the scan.
REVIEWED_MEDIA = {
    "web/lighthouse.mp4": "2403bdd22ca04a0f8cb543bcabdba62dcde90f83fc111e7c6571d3ff813bdeeb",
    "docs/yukiiframe-demo.mp4": "584926418c54e59120512107dfbefca942aa6b4a70137a540db3c1cd01f3c79c",
    "docs/yukiiframe-demo.webp": "62174a0917aadbeddca5fa24245484e4904f24d859176994913cd181b3b4de76",
}
ENV = dict(os.environ, GIT_OPTIONAL_LOCKS="0", GIT_NO_REPLACE_OBJECTS="1",
           GIT_NO_LAZY_FETCH="1", GIT_ALLOW_PROTOCOL="", GIT_TERMINAL_PROMPT="0")
SAFE_NAMES = {"yukiiframe", "yukiiframe local", "yukiiframe contributors"}
LOCAL = "yukiiframe@localhost"
EMAIL = re.compile(r"(?i)\b[a-z0-9_+.-]+@(?:[a-z0-9.-]+\.[a-z]{2,}|localhost)\b")
DRIVE = re.compile(r"(?i)(?<![\w])(?:[a-z]:[\\/]|/(?:home|users|private|mnt|tmp|var|opt|root|srv)/|\\\\[\w.-]+\\)[^\s'\"<>]*")
RULES = {
    "local-account": r"\b(?:user(?:name)?|login|user\.name)\s*[:=]\s*['\"][\w.-]{2,}['\"]|"
                     r"(?:[\\/](?:users|home)[\\/]|file:///(?:users|home)/)[\w.-]+",
    "credential": r"(?:gh[pousr]_|github_pat_|sk-(?:proj-)?|(?-i:hf_)|xox[baprs]-|AIza)[\w-]{18,}|"
                  r"\b(?:AKIA|ASIA)[A-Z\d]{16}\b|\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}|"
                  r"-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:https?|ssh)://[^/\s@]+@|"
                  r"\bBearer\s+[\w.+/-]{12,}|"
                  r"(?:api[_-]?key|access[_-]?token|secret|password|passwd|token|cookie)['\"]?"
                  r"\s*[:=]\s*['\"]?[a-z0-9_./+=-]{8,}",
    "local-output": r"[/\\](?:outputs|exports)[/\\][\da-f]{32}\.(?:png|mp4)|"
                    r"/api/assets/[\da-f]{64}\b|\?project=[\da-f]{32}\b",
}
PATTERNS = [(key, re.compile(regex, re.I)) for key, regex in RULES.items()]
BLOCKED = re.compile(
    r"(?i)(?:^|/)(?:models|outputs|\.local|\.venv|node_modules|__pycache__|\.ssh|\.aws)(?:/|$)|"
    r"(?:^|/)(?:\.env(?:\..+)?|\.npmrc|id_rsa|credentials(?:\.json)?)$|"
    r"\.(?:safetensors|gguf|ckpt|pt|pth|bin|onnx|zip|db|sqlite3?|log|pem|key|pfx|p12|"
    r"png|jpe?g|webp|gif|mov|mp4|webm|wav|mp3|m4a|flac|ogg|aac)$"
)


def risks(text, path=""):
    if path in {"Dockerfile", "tools/check_release.py"}:
        text = re.sub(r"/(?:home/yukiiframe|var/lib/apt/lists/\*)(?=\s|$)", "", text)
    found = {key for key, regex in PATTERNS if regex.search(text)}
    for match in EMAIL.finditer(text):
        if match.group().lower() != LOCAL:
            found.add("email")
    for match in DRIVE.finditer(text):
        value = match.group().replace("\\", "/").rstrip(".,)")
        # Public examples and deliberately invalid fixture paths only.
        if path == "docs/deployment.md" and value in {"/tm" + "p/data.tar", "/tm" + "p/data.tar:ro"}:
            continue
        if path in {"README.md", "tools/check_release.py"} and value in {"D:/AI/models", "E:/weights"}:
            continue
        if path == "tests/test_bundle.py" and value in {
            "C:" + "/outside", "/tm" + "p/test.png", "E:" + "/weights/test"
        }:
            continue
        if path == "tests/test_render.py" and re.fullmatch(r"[CDE]:/video\.[a-z]{3}", value):
            continue
        found.add("absolute-path")
    return found


def inspect_commit(raw):
    headers, _, message = raw.partition("\n\n")
    found = risks(message)
    for role in ("author", "committer"):
        match = re.search(rf"^{role} (.*?) <([^>]*)> ", headers, re.M)
        if not match or match[1].lower() not in SAFE_NAMES or match[2].lower() != LOCAL:
            found.add(role + "-identity")
    return found


def git(*args):
    return subprocess.check_output(["git", *args], cwd=BASE, env=ENV, stderr=subprocess.DEVNULL)


def reviewed_media(path, data):
    return (path in REVIEWED_MEDIA and data is not None and len(data) <= LIMIT
            and hashlib.sha256(data).hexdigest() == REVIEWED_MEDIA[path])


def check():
    if git("rev-parse", "--is-shallow-repository").strip() != b"false":
        raise ValueError("partial history")
    commits = git("rev-list", "refs/heads/main", "HEAD").split()
    problems, seen, trees, tracked = set(), set(), set(), set()

    def flag(source, path, categories):
        # Do not reproduce suspicious file names or arbitrary branch/author text.
        safe = re.fullmatch(r"(?:(?:web|tests|tools|docs)/)?[\w.-]{1,90}", path, re.ASCII)
        label = path if safe and not risks(path) else "[redacted]"
        for category in categories:
            problems.add((source, label, category))

    def blocked(source, path, mode):
        categories = risks(path)
        if BLOCKED.search(path) and path not in REVIEWED_MEDIA:
            categories.add("private-file")
        if mode not in {b"100644", b"100755"}:
            categories.add("link-or-submodule")
        flag(source, path, categories)
        return bool(categories)

    def content(source, path, data):
        if data is None:
            flag(source, path, {"oversized"})
            return
        if path in REVIEWED_MEDIA:
            if not reviewed_media(path, data):
                flag(source, path, {"unreviewed-media"})
            return
        try:
            if b"\0" in data:
                raise ValueError
            flag(source, path, risks(data.decode("utf-8"), path))
        except ValueError:
            flag(source, path, {"binary-or-non-utf8"})

    # Inspect raw objects instead of checkouts, text conversion or Git filters.
    with subprocess.Popen(["git", "cat-file", "--batch-command"], cwd=BASE, env=ENV,
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as reader:
        def read(oid):
            reader.stdin.write(b"info " + oid + b"\n")
            reader.stdin.flush()
            size = int(reader.stdout.readline().split()[2])
            if size > LIMIT:
                return None
            reader.stdin.write(b"contents " + oid + b"\n")
            reader.stdin.flush()
            if reader.stdout.readline().split()[0] != oid:
                raise ValueError
            data = reader.stdout.read(size)
            if len(data) != size or reader.stdout.read(1) != b"\n":
                raise ValueError
            return data

        def scan(source, entries):
            for row in entries.rstrip(b"\0").split(b"\0"):
                if not row:
                    continue
                meta, filename = row.split(b"\t", 1)
                path = filename.decode()
                parts = meta.split()
                if source == "index":
                    tracked.add(path)
                if blocked(source, path, parts[0]):
                    continue
                oid = parts[1] if source == "index" else parts[2]
                if (path, oid) not in seen:
                    seen.add((path, oid))
                    content(source, path, read(oid))

        for oid in commits:
            data = read(oid)
            if data is None:
                raise ValueError
            commit = data.decode()
            flag("commit", oid[:10].decode(), inspect_commit(commit))
            tree = commit.splitlines()[0].split()[1]
            if tree not in trees:
                trees.add(tree)
                scan("history", git("ls-tree", "-r", "-z", tree))
        scan("index", git("ls-files", "--stage", "-z"))

    others = git("ls-files", "--others", "--exclude-standard", "-z")
    paths = tracked | {entry.decode() for entry in others.split(b"\0") if entry}
    for path in paths:
        if blocked("worktree", path, b"100644"):
            continue
        target = BASE / path
        if target.resolve() != target or target.is_symlink():
            flag("worktree", path, {"link-or-submodule"})
        elif target.is_file():
            with target.open("rb") as stream:
                data = stream.read(LIMIT + 1)
            content("worktree", path, data if len(data) <= LIMIT else None)
    return problems, len(commits), len(seen), len(paths)


def main():
    try:
        problems, commits, versions, paths = check()
    except (OSError, subprocess.CalledProcessError, ValueError, IndexError):
        print("Incomplete scan. Check the local main ref, history and Git 2.36+ availability.")
        return 2
    print(f"Inspected {commits} commits, {versions} file versions and {paths} candidate paths.")
    for item in sorted(problems):
        print(*item)
    print(f"{len(problems)} findings. Manual review is still required before publication.")
    return int(bool(problems))


if __name__ == "__main__":
    raise SystemExit(main())
