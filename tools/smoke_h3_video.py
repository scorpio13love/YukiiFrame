#!/usr/bin/env python3
"""Run an isolated MiniMax H3 FL2VA test with local sd-cli weights."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parents[1]
if __name__ == "__main__":
    sys.path.insert(0, str(ROOT))

from catalog import _weight_file
from render import tools

COMPONENTS = {
    "--diffusion-model": ("diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors",
                          {"video_patch_proj.weight", "audio_patch_proj.weight",
                           "blocks.49.attn.qkv_proj.comfy_quant"}),
    "--llm": ("text_encoders/p-h3-image_text_encoder_int8_convrot.safetensors",
              {"text_connector.proj.weight", "model.language_model.embed_tokens.weight"}),
    "--vae": ("vae/minimax_h3_video_vae_fp16.safetensors",
              {"decoder.mask_token", "latents_mean", "latents_std"}),
    "--audio-vae": ("vae/minimax_h3_audio_vae_fp32.safetensors",
                    {"dec_in_proj.weight", "latents_mean", "latents_std"}),
}
PROMPT = ("A cinematic coastal landscape. A white lighthouse above rocky cliffs, "
          "waves breaking on the rocks, gentle camera push in. Natural sounds "
          "of ocean waves and wind only. No dialogue, no music.")
LANDSCAPE = (384, 224)


def read_prompt(path):
    if path is None:
        return PROMPT
    if not path.is_file():
        raise ValueError("Expected a local prompt file")
    with path.open("rb") as stream:
        raw = stream.read(8004)
    if len(raw) > 8003:
        raise ValueError("Prompt too long")
    text = raw.decode("utf-8-sig").strip()
    if not 1 <= len(text) <= 2000 or any(c in text for c in "<>\0"):
        raise ValueError("Expected 1–2000 characters of plain text without tags or NUL")
    return text


def weights(roots):
    flags = []
    for flag, (relative, keys) in COMPONENTS.items():
        for root in roots:
            path = root / relative
            if path.is_file() and _weight_file(path, expected=keys):
                flags.extend([flag, str(path.resolve())])
                break
        else:
            raise ValueError(f"Missing or incompatible {relative}")
    return flags


def command(args):
    cli = args.cli
    if not cli or not cli.is_file() or not os.access(cli, os.X_OK):
        raise ValueError("Specify a trusted local sd-cli via --cli or YUKII_SD_CLI")
    flags = [str(cli.resolve()), "-M", "vid_gen", *weights(args.models),
             "--prompt-file", "prompt.txt", "--disable-image-metadata",
             "--mmap", "--params-backend", "disk", "--max-vram", "7",
             "--model-args", "minimax_h3_attn_chunk_budget=0.25",
             "--cfg-scale", "1", "--sampling-method", "euler", "--rng", "cpu",
             "--steps", str(args.steps), "-s", str(args.seed), "--fps", "24",
             "--video-frames", str(args.frames), "-W", str(args.size[0]), "-H", str(args.size[1]),
             "-o", "clip.avi"]
    if args.reference:
        flags.extend(["-i", "first.png"])
    return flags


def validate(streams, frames, size):
    video = next((s for s in streams if s["codec_type"] == "video"), {})
    audio = next((s for s in streams if s["codec_type"] == "audio"), {})
    if (video.get("nb_read_frames") != str(frames) or video.get("avg_frame_rate") != "24/1"
            or (video.get("width"), video.get("height")) != size):
        raise RuntimeError("Unexpected frame count, size or frame rate")
    if audio.get("channels") != 2 or int(audio.get("nb_read_frames", "0")) < 1:
        raise RuntimeError("Missing stereo soundtrack")


def run(args):
    prompt = read_prompt(args.prompt_file)
    flags = command(args)
    ffmpeg, ffprobe = tools()
    local = ROOT / ".local"
    local.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="fl2va-", dir=local) as folder:
        work = Path(folder)
        (work / "prompt.txt").write_text(prompt, encoding="utf8")
        if args.reference:
            with Image.open(args.reference, formats=("PNG", "JPEG")) as source:
                image = ImageOps.fit(ImageOps.exif_transpose(source).convert("RGB"), args.size)
                image.info.clear()
                image.save(work / "first.png")
        start = time.monotonic()
        result = subprocess.run(flags, cwd=work, stdin=subprocess.DEVNULL, timeout=1800)
        if result.returncode:
            raise RuntimeError(f"sd-cli exited with code {result.returncode}")
        duration = time.monotonic() - start
        subprocess.run([ffmpeg, "-nostdin", "-v", "error", "-xerror", "-protocol_whitelist",
                        "file", "-f", "avi", "-i", "clip.avi", "-map", "0:v:0", "-map", "0:a:0",
                        "-map_metadata", "-1", "-c:v", "libx264", "-pix_fmt", "yuv420p",
                        "-c:a", "aac", "-movflags", "+faststart", "clip.mp4"],
                       cwd=work, check=True, timeout=120)
        info = subprocess.check_output([ffprobe, "-v", "error", "-protocol_whitelist", "file",
                                        "-count_frames", "-show_streams", "-of", "json", "clip.mp4"],
                                       cwd=work, timeout=60)
        validate(json.loads(info)["streams"], args.frames, args.size)
        output = local / (work.name + ".mp4")
        (work / "clip.mp4").rename(output)
        print(f"Verified {args.frames} frames at 24 fps with stereo audio. "
              f"Inference {duration:.1f}s. Saved .local/{output.name}")


def parse(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cli", type=Path, default=os.getenv("YUKII_SD_CLI"))
    parser.add_argument("--models", type=Path, action="append", required=True,
                        help="Local model root. Repeat to search additional roots.")
    parser.add_argument("--reference", type=Path, help="Optional first frame (PNG/JPEG)")
    parser.add_argument("--prompt-file", type=Path, help="UTF-8 plain text, up to 2000 characters")
    parser.add_argument("--seed", type=int, default=2352)
    parser.add_argument("--square", action="store_const", dest="size", const=(384, 384),
                        default=LANDSCAPE, help="Use 384 by 384 instead of 384 by 224")
    parser.add_argument("--frames", type=int, choices=(5, 22, 39, 56), default=5)
    parser.add_argument("--steps", type=int, choices=range(1, 41), default=20)
    args = parser.parse_args(argv)
    if not 0 <= args.seed < 2**31:
        parser.error("--seed must be in the range 0..2147483647")
    return args


if __name__ == "__main__":
    try:
        run(parse())
    except subprocess.TimeoutExpired:
        sys.exit("Inference or video processing timed out")
    except (ValueError, RuntimeError, OSError, subprocess.CalledProcessError) as error:
        sys.exit(str(error))
