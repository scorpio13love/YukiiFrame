"""Optional, explicit model download. The server never runs this script."""
from pathlib import Path

if __package__:
    from .model_files import run
else:
    from model_files import run

REPO = "stabilityai/stable-video-diffusion-img2vid"
REVISION = "9cf024d5bfa8f56622af86c884f26a52f6676f2e"
HERE = Path(__file__).resolve().parent
DEST = HERE.parent / "models" / REPO.split("/")[1]


def main(argv=None):
    return run(REPO, REVISION, HERE / "svd.json", DEST, argv)


if __name__ == "__main__":
    raise SystemExit(main())
