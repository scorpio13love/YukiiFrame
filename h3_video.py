"""Local MiniMax H3 FL2VA, isolated native inference and verified video output."""
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time

from PIL import ImageOps

from inference_control import report_step


_PARTS = {
    "diffusion-model": ("minimax_h3_fl2va_pruned_int8_convrot.safetensors",
                        {"video_patch_proj.weight", "audio_patch_proj.weight",
                         "blocks.49.attn.qkv_proj.comfy_quant"}),
    "llm": ("p-h3-image_text_encoder_int8_convrot.safetensors",
            {"text_connector.proj.weight", "model.language_model.embed_tokens.weight"}),
    "vae": ("minimax_h3_video_vae_fp16.safetensors", {"decoder.mask_token", "latents_mean", "latents_std"}),
    "audio-vae": ("minimax_h3_audio_vae_fp32.safetensors", {"dec_in_proj.weight", "latents_mean", "latents_std"}),
}
_TURBO = "minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors"
# out, in, rank. QKV uses the concatenated rank and its own alpha.
_PROJECTIONS = {
    "attn.out_proj": (5376, 7168, 128), "attn.qkv_proj": (21504, 5376, 384),
    "mlp.fc1": (28672, 5376, 128), "mlp.fc2": (5376, 14336, 128),
}


def _header(path):
    with path.open("rb") as stream:
        length = int.from_bytes(stream.read(8), "little")
        if not 0 < length <= 16 * 1024 * 1024:
            raise ValueError("Invalid tensor header")
        return json.loads(stream.read(length))


def _matches(base, adapter):
    """Check all 208 projections of the supported FL2VA Turbo recipe."""
    def match(name, dtype, shape):
        tensor = adapter[name]
        return tensor["dtype"] == dtype and tensor["shape"] == shape

    for prefix, count in (("blocks", 50), ("token_refiner.blocks", 2)):
        for index in range(count):
            for part, (out, inp, rank) in _PROJECTIONS.items():
                key = f"{prefix}.{index}.{part}"
                layer = "diffusion_model." + key
                if (base[key + ".weight"]["shape"] != [out, inp]
                        or not match(layer + ".lora_A.weight", "BF16", [rank, inp])
                        or not match(layer + ".lora_B.weight", "BF16", [out, rank])
                        or not match(layer + ".alpha", "F32", [])):
                    return False
    return True


def _compatible(base, path):
    try:
        return _matches(_header(Path(base)), _header(path))
    except (KeyError, OSError, ValueError, TypeError, RecursionError):
        return False


def decorate(entries, check):
    """Keep the optional Turbo adapter separate from the four required components."""
    weights = {}
    for entry in entries:
        weights.setdefault(entry["name"].lower(), []).append(entry)
    for model in weights.get(_PARTS["diffusion-model"][0], []):
        files, components = {}, []
        for key, (name, expected) in _PARTS.items():
            choices = [model] if key == "diffusion-model" else weights.get(name, [])
            for candidate in choices:
                if check(Path(candidate["path"]), expected=expected):
                    files[key] = candidate["path"]
                    break
            components.append(dict(name=name, ready=key in files,
                                   reason="" if key in files else "缺失或权重不匹配"))
        cli = Path(os.getenv("YUKII_SD_CLI", ""))
        valid = (cli.is_absolute() and cli.name.lower() in ("sd-cli", "sd-cli.exe")
                 and cli.is_file() and os.access(cli, os.X_OK))
        components.append(dict(name="sd-cli", ready=valid,
                               reason="" if valid else "请用 YUKII_SD_CLI 指定本机 sd-cli 绝对路径"))
        missing = [c for c in components if not c["ready"]]
        turbo = None
        for candidate in weights.get(_TURBO, []):
            path = Path(candidate["path"])
            if path.name == _TURBO and check(path) and _compatible(model["path"], path):
                turbo = str(path)
                break
        model.update(kind="H3-Video", capability="video", name="MiniMax H3 FL2VA · INT8",
                     ready=not missing, reason=missing[0]["reason"] if missing else "",
                     components=components, missing=[c["name"] for c in missing],
                     cli=str(cli), parts=files, turbo_available=bool(turbo), turbo_path=turbo)


def _command(model, job, budget):
    prompt = job["prompt"].strip()
    if not 1 <= len(prompt) <= 2000 or any(c in prompt for c in "<>\0"):
        raise ValueError("请使用 1 到 2000 字的纯文本提示词，不支持标签")
    cmd = [model["cli"], "-M", "vid_gen"]
    for key in _PARTS:
        cmd.extend(["--" + key, model["parts"][key]])
    cmd.extend(["--prompt-file", "prompt.txt", "--disable-image-metadata",
                "--mmap", "--params-backend", "disk", "--max-vram", str(budget),
                "--model-args", "minimax_h3_attn_chunk_budget=0.25",
                "--cfg-scale", "1", "--sampling-method", "euler", "--rng", "cpu",
                "--steps", str(job["steps"]), "-s", str(job["seed"]), "--fps", "24",
                "--video-frames", str(job["frames"]), "-W", str(job["width"]),
                "-H", str(job["height"]), "-o", "clip.avi", "-i", "first.png"])
    if job.get("turbo"):
        path = Path(model.get("turbo_path") or "")
        if job["steps"] != 8 or path.name != _TURBO or not _compatible(model["path"], path):
            raise ValueError("H3 Turbo 需要兼容的 8 步 LoRA，请重新扫描模型")
        cmd.extend(["--lora-model-dir", str(path.parent), "--lora-apply-mode", "at_runtime"])
        prompt = f"<lora:{path.stem}:1> " + prompt
    return cmd, prompt


class _Monitor:
    """Read actual sampler ticks only, excluding tensor downloads and VAE passes."""
    def __init__(self, steps):
        self.steps = steps
        self.step = 0
        self.tail = b""
        self.turbo_applied = False
        self.sampling = False
        self.pattern = re.compile(rb"\b(\d{1,2})/" + str(steps).encode() + rb"\s+-\s*[\d.]+(?:s/it|it/s)")

    def feed(self, data):
        buf = self.tail + data
        # A load message is not sufficient. Reject partial applications.
        self.turbo_applied |= b"(624 / 624) LoRA tensors have been applied" in buf
        # The VAE runs an unrelated four-tick encode before the text tower.
        if not self.sampling:
            for marker in (b"qwen3vl build", b"minimax_h3 build"):
                if marker in buf:
                    buf = buf.split(marker, 1)[1]
                    self.sampling = True
                    break
        if self.sampling:
            for value in self.pattern.findall(buf):
                if int(value) <= self.steps:
                    self.step = max(self.step, int(value))
        self.tail = buf[-256:]


def _run(work, cmd, job, progress):
    monitor = _Monitor(job["steps"])
    with (work / "run.log").open("wb") as log, (work / "run.log").open("rb") as reader:
        try:
            proc = subprocess.Popen(cmd, cwd=work, stdin=subprocess.DEVNULL, stdout=log,
                                    stderr=subprocess.STDOUT,
                                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        except OSError:
            raise RuntimeError("无法启动 sd-cli，请检查 H3 运行环境") from None
        start = time.monotonic()
        try:
            while proc.poll() is None:
                if time.monotonic() - start > 1800:
                    raise RuntimeError("H3 视频生成超时，请检查设备负载")
                monitor.feed(reader.read(65536))
                if monitor.step:
                    report_step(progress, .1 + .76 * monitor.step / monitor.steps,
                                monitor.step - 1, monitor.steps)
                else:
                    progress(.03)
                time.sleep(.25)
        finally:
            if proc.poll() is None:
                proc.kill()
            proc.wait()
        if proc.returncode:
            raise RuntimeError(f"H3 视频生成失败（退出码 {proc.returncode}），请检查权重、显存与 sd-cli 版本")
        # The final application count is normally emitted just before exit.
        while data := reader.read(65536):
            monitor.feed(data)
        if job.get("turbo") and not monitor.turbo_applied:
            raise RuntimeError("无法确认 H3 Turbo 已应用，请检查 LoRA 与 sd-cli 版本")


def _encode(work, ffmpeg, ffprobe, job):
    try:
        subprocess.run([ffmpeg, "-nostdin", "-v", "error", "-xerror", "-protocol_whitelist",
                        "file", "-f", "avi", "-i", "clip.avi", "-map", "0:v:0", "-map", "0:a:0",
                        "-map_metadata", "-1", "-c:v", "libx264", "-pix_fmt", "yuv420p",
                        "-c:a", "aac", "-movflags", "+faststart", "clip.mp4"],
                       cwd=work, check=True, timeout=120, stderr=subprocess.DEVNULL)
        info = subprocess.check_output([ffprobe, "-v", "error", "-protocol_whitelist", "file",
                                        "-count_frames", "-show_streams", "-of", "json", "clip.mp4"],
                                       cwd=work, timeout=60, stderr=subprocess.DEVNULL)
        streams = {s["codec_type"]: s for s in json.loads(info)["streams"]}
        video, audio = streams["video"], streams["audio"]
        if (video["nb_read_frames"] != str(job["frames"]) or video["avg_frame_rate"] != "24/1"
                or video["width"] != job["width"] or video["height"] != job["height"]
                or audio["channels"] != 2 or int(audio["nb_read_frames"]) < 1):
            raise ValueError()
    except (OSError, subprocess.SubprocessError, ValueError, TypeError, KeyError):
        raise RuntimeError("H3 视频编码或校验失败，请检查帧数、画幅与立体声音轨") from None


def generate(model, job, source, progress, target, budget):
    """Render in private staging. Publish only the verified MP4."""
    progress(.01)
    cmd, prompt = _command(model, job, budget)
    import render
    ffmpeg, ffprobe = render.tools()
    with tempfile.TemporaryDirectory(dir=target.parent) as folder:
        work = Path(folder)
        image = ImageOps.fit(ImageOps.exif_transpose(source).convert("RGB"), (job["width"], job["height"]))
        image.info.clear()
        image.save(work / "first.png")
        (work / "prompt.txt").write_text(prompt, encoding="utf8")
        _run(work, cmd, job, progress)
        progress(.9)
        _encode(work, ffmpeg, ffprobe, job)
        progress(1)
        (work / "clip.mp4").replace(target)
