"""Explicit downloads of version-pinned model files. Can verify fully offline."""
import argparse
import hashlib
import json
from pathlib import Path


def valid(path: Path, entry: dict) -> bool:
    if not path.is_file() or path.stat().st_size != entry["size"]:
        return False
    if entry["sha256"]:
        with path.open("rb") as stream:
            return hashlib.file_digest(stream, "sha256").hexdigest() == entry["sha256"]
    return True


def run(repo: str, revision: str, manifest: Path, dest: Path, argv=None) -> int:
    files = json.loads(manifest.read_text(encoding="utf-8-sig"))
    size_gb = sum(entry["size"] for entry in files) / 1e9
    parser = argparse.ArgumentParser(description=f"Download {repo} (~{size_gb:.2f} GB).")
    parser.add_argument("--check", action="store_true", help="verify locally without downloading")
    args = parser.parse_args(argv)
    failed = []
    for entry in files:
        name = entry["rfilename"]
        path = dest / name
        if not path.resolve().is_relative_to(dest.resolve()):
            raise ValueError(f"Model path outside destination: {name}")
        if not args.check and not path.exists():
            from huggingface_hub import hf_hub_download
            hf_hub_download(repo, filename=name, revision=revision, local_dir=dest)
        if valid(path, entry):
            print("OK", name, flush=True)
        else:
            failed.append(name)
    if failed:
        print("Missing or invalid (existing files left unchanged):", *failed, sep="\n")
        return 1
    print("Ready:", dest.name)
    return 0
