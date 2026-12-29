"""Optional, explicit model download. The server never runs this script."""
import hashlib
import json
from pathlib import Path
import sys

REPO = "SimianLuo/LCM_Dreamshaper_v7"
REVISION = "a85df6a8bd976cdd08b4fd8f3b73f229c9e54df5"
HERE = Path(__file__).resolve().parent
DEST = HERE.parent / "models" / REPO.split("/")[1]


def valid(path, entry):
    if not path.is_file() or path.stat().st_size != entry["size"]:
        return False
    if entry["sha256"]:
        with path.open("rb") as stream:
            return hashlib.file_digest(stream, "sha256").hexdigest() == entry["sha256"]
    return True


def main():
    import argparse
    parser = argparse.ArgumentParser(description="Download LCM DreamShaper v7 (~5.5 GB).")
    parser.add_argument("--check", action="store_true", help="verify locally without downloading")
    args = parser.parse_args()
    manifest = json.loads((HERE / "lcm.json").read_text(encoding="utf8"))
    failed = []
    for entry in manifest:
        name = entry["rfilename"]
        path = DEST / name
        if not valid(path, entry):
            if not args.check and not path.exists():
                from huggingface_hub import hf_hub_download
                hf_hub_download(REPO, filename=name, revision=REVISION, local_dir=DEST)
            if not valid(path, entry):
                failed.append(name)
                continue
        print("OK", name, flush=True)
    if failed:
        print("Missing or invalid (existing files left unchanged):", *failed, sep="\n")
        return 1
    print("Ready:", DEST)
    return 0


if __name__ == "__main__":
    sys.exit(main())
