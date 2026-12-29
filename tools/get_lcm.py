"""Optional, explicit model download. The server never runs this script."""
from pathlib import Path

if __package__:
    from .model_files import run
else:
    from model_files import run

REPO = "SimianLuo/LCM_Dreamshaper_v7"
REVISION = "a85df6a8bd976cdd08b4fd8f3b73f229c9e54df5"
HERE = Path(__file__).resolve().parent
DEST = HERE.parent / "models" / REPO.split("/")[1]


def main(argv=None):
    return run(REPO, REVISION, HERE / "lcm.json", DEST, argv)


if __name__ == "__main__":
    raise SystemExit(main())
