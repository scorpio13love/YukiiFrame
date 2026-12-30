"""Local MiniMax H3 FL2VA, isolated native inference and verified video output."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time

from PIL import Image, ImageOps

from inference_control import Activity, report_step
from h3_checkpoint import Checkpoints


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
_LIGHT_VAE = "minimax_h3_video_vae_int8_convrot.safetensors"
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
        # Give the quantized VAE its own binding. Installing a new file must
        # never change the conditioning pixels of an existing project.
        for candidate in weights.get(_LIGHT_VAE, []):
            keys = _PARTS["vae"][1] | {"decoder.transformer_blocks.0.attn.to_qkv.comfy_quant",
                                      "decoder.transformer_blocks.0.attn.to_qkv.weight_scale"}
            if not check(Path(candidate["path"]), expected=keys):
                continue
            info = [dict(name=_LIGHT_VAE, ready=True, reason="") if c["name"] == _PARTS["vae"][0]
                    else c for c in components]
            blockers = [c for c in info if not c["ready"]]
            identity = "h3-light:" + model["id"] + ":" + candidate["id"]
            entries.append(dict(model, id=hashlib.sha256(identity.encode()).hexdigest()[:24],
                                name=model["name"] + " · 轻量 VAE", vae_precision="INT8",
                                ready=not blockers, reason=blockers[0]["reason"] if blockers else "",
                                missing=[c["name"] for c in blockers], components=info,
                                parts=dict(files, vae=candidate["path"])))
            break


def _native_size(job):
    size = job["width"], job["height"]
    return (1280, 736) if size == (1280, 720) else size


def _aligned(image):
    # H3 requires multiples of 32. Extend only the hidden scanlines so the
    # selected framing survives the final 720p center cut without rescaling.
    if image.size != (1280, 720):
        return image
    out = Image.new("RGB", (1280, 736))
    out.paste(image, (0, 8))
    for y, start in ((0, 0), (719, 728)):
        edge = image.crop((0, y, 1280, y + 1))
        out.paste(edge.resize((1280, 8)), (0, start))
    return out


def _command(model, job, budget, *, with_end=False, with_first=True):
    width, height = _native_size(job)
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
                "--video-frames", str(job["frames"]), "-W", str(width),
                "-H", str(height), "-o", "clip.avi"])
    if with_first:
        cmd.extend(["-i", "first.png"])
    if with_end:
        cmd.extend(["--end-img", "last.png"])
    if job.get("turbo"):
        path = Path(model.get("turbo_path") or "")
        if job["steps"] != 8 or path.name != _TURBO or not _compatible(model["path"], path):
            raise ValueError("H3 Turbo 需要兼容的 8 步 LoRA，请重新扫描模型")
        cmd.extend(["--lora-model-dir", str(path.parent), "--lora-apply-mode", "at_runtime"])
        prompt = f"<lora:{path.stem}:1> " + prompt
    return cmd, prompt


class _Monitor:
    """Read actual sampler ticks only, excluding tensor downloads and VAE passes."""
    _phases = ((b"[I] generate_video ", "采样"),
               (b"[I] sampling completed", "采样结束"),
               (b"[I] decoding audio latent completed", "音频解码结束"),
               (b"[I] decode_first_stage completed", "视频解码结束"),
               (b"[I] generate_video completed", "生成结束"),
               (b"[I] save result video", "写入视频"))

    def __init__(self, steps):
        self.steps = steps
        self.step = 0
        self.tail = b""
        self.turbo_applied = False
        self.end_conditioned = False
        self.sampling = False
        self.phase = "启动或加载"
        self.gpu_oom = self.host_oom = False
        self.pattern = re.compile(rb"\b(\d{1,2})/" + str(steps).encode() + rb"\s+-\s*[\d.]+(?:s/it|it/s)")

    def feed(self, data):
        buf = self.tail + data
        # Keep only known diagnostic flags. The log may contain prompts and paths.
        low = buf.lower()
        self.gpu_oom |= any(s in low for s in (b"cuda error: out of memory", b"cuda_error_out_of_memory",
                                              b"cudaerrormemoryallocation", b"cudamalloc failed: out of memory",
                                              b"vk_error_out_of_device_memory"))
        self.host_oom |= any(s in low for s in (b"std::bad_alloc", b"cannot allocate memory",
                                               b"vk_error_out_of_host_memory"))
        for marker, phase in self._phases:
            if marker in buf:
                self.phase = phase
        # A load message is not sufficient. Reject partial applications.
        self.turbo_applied |= b"(624 / 624) LoRA tensors have been applied" in buf
        self.end_conditioned |= b"MiniMax-H3 FL2VA" in buf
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

    def failure(self, code, index, segments):
        # 0xC0000409 is also raised by general Windows fast-fail paths.
        # It cannot identify an allocation failure on its own.
        status = code & 0xffffffff
        label = f"0x{status:08X}" if 0xc0000000 <= status < 0xd0000000 else str(code)
        if self.gpu_oom:
            hint = "检测到显存分配失败，请关闭占用显卡的程序，降低画幅或每段帧数"
        elif self.host_oom or status in (0xc0000017, 0xc000012d):
            hint = "检测到内存分配失败，请检查系统可用内存和交换空间"
        elif status in (0xc0000409, 0xc0000005):
            hint = "sd-cli 异常终止，原因未确定。请检查运行库与显卡驱动，先试较小画幅和较短单段"
        elif status in (0xc0000135, 0xc000007b):
            hint = "请检查 sd-cli 配套运行库是否完整且架构匹配"
        else:
            hint = "请检查权重、可用内存与 sd-cli 版本"
        return f"H3 第 {index + 1}/{segments} 段生成失败（最后阶段为{self.phase}，退出码 {label}）。{hint}"


def _run(work, cmd, job, progress, *, index=0, segments=1):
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
                    value = .1 + .76 * monitor.step / monitor.steps
                    report_step(progress, (index + value) / segments,
                                index * monitor.steps + monitor.step - 1, segments * monitor.steps)
                else:
                    progress(max(.01, (index + .03) / segments))
                time.sleep(.25)
        finally:
            if proc.poll() is None:
                proc.kill()
            proc.wait()
        # Both failure details and the final adapter count can arrive just before exit.
        while data := reader.read(65536):
            monitor.feed(data)
        if proc.returncode:
            raise RuntimeError(monitor.failure(proc.returncode, index, segments))
        if "--end-img" in cmd and not monitor.end_conditioned:
            raise RuntimeError("无法确认 H3 已使用尾帧，请检查 sd-cli 版本")
        if job.get("turbo") and not monitor.turbo_applied:
            raise RuntimeError("无法确认 H3 Turbo 已应用，请检查 LoRA 与 sd-cli 版本")


def _last_frame(work, ffmpeg, segment, frames):
    # Decode just the last MJPEG frame for the next invocation. Keep the carry
    # lossless until it enters the next VAE, with no intermediate H.264 encode.
    try:
        subprocess.run([ffmpeg, "-nostdin", "-v", "error", "-xerror", "-protocol_whitelist",
                        "file", "-f", "avi", "-i", f"part{segment}.avi",
                        "-vf", f"select=eq(n\\,{frames - 1})", "-frames:v", "1", "-update", "1",
                        "-map_metadata", "-1", "carry.png"],
                       cwd=work, check=True, timeout=60, stderr=subprocess.DEVNULL)
        (work / "carry.png").replace(work / "first.png")
    except (OSError, subprocess.SubprocessError):
        raise RuntimeError("H3 未能提取上段末帧，已停止接续") from None


def _merge_inputs(count, frames, *, hd=False):
    # Each overlap is one video frame, exactly 2000 samples at 48 kHz.
    # Match audio lengths before dissolving to avoid cumulative sample drift.
    args, graph = [], []
    samples = frames * 2000
    for i in range(count):
        args.extend(["-protocol_whitelist", "file", "-f", "avi", "-i", f"part{i}.avi"])
        crop = "crop=1280:720:0:8," if hd else ""
        graph.append(f"[{i}:v]{crop}trim=start_frame={int(i > 0)},setpts=N/(24*TB)[v{i}]")
        graph.append(f"[{i}:a]aresample=48000,apad=whole_len={samples},"
                     f"atrim=end_sample={samples},asetpts=N/SR/TB[a{i}]")
    videos = "".join(f"[v{i}]" for i in range(count))
    graph.append(f"{videos}concat=n={count}:v=1:a=0[vout]")
    audio = "a0"
    for i in range(1, count):
        graph.append(f"[{audio}][a{i}]acrossfade=ns=2000:c1=tri:c2=tri[mix{i}]")
        audio = f"mix{i}"
    return args + ["-filter_complex", ";".join(graph), "-map", "[vout]", "-map", f"[{audio}]"]


def _encode(work, ffmpeg, ffprobe, job):
    count = job.get("segments", 1)
    hd = _native_size(job) == (1280, 736)
    inputs = (_merge_inputs(count, job["segment_frames"], hd=hd) if count > 1 else
              ["-protocol_whitelist", "file", "-f", "avi", "-i", "clip.avi",
               "-map", "0:v:0", "-map", "0:a:0"])
    if count == 1:
        if hd:
            inputs.extend(["-vf", "crop=1280:720:0:8"])
        samples = job["frames"] * 2000
        inputs.extend(["-af", f"aresample=48000,apad=whole_len={samples},atrim=end_sample={samples}"])
    try:
        subprocess.run([ffmpeg, "-nostdin", "-v", "error", "-xerror", *inputs,
                        "-map_metadata", "-1", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-threads", "4",
                        "-c:a", "aac", "-movflags", "+faststart", "clip.mp4"],
                       cwd=work, check=True, timeout=120, stderr=subprocess.DEVNULL)
        info = subprocess.check_output([ffprobe, "-v", "error", "-protocol_whitelist", "file",
                                        "-count_frames", "-show_streams", "-of", "json", "clip.mp4"],
                                       cwd=work, timeout=60, stderr=subprocess.DEVNULL)
        streams = {s["codec_type"]: s for s in json.loads(info)["streams"]}
        video, audio = streams["video"], streams["audio"]
        if (video["nb_read_frames"] != str(job["frames"]) or video["avg_frame_rate"] != "24/1"
                or video["width"] != job["width"] or video["height"] != job["height"]
                or audio["channels"] != 2 or int(audio["nb_read_frames"]) < 1
                or abs(float(audio["duration"]) - job["frames"] / 24) > .002):
            raise ValueError()
    except (OSError, subprocess.SubprocessError, ValueError, TypeError, KeyError):
        raise RuntimeError("H3 视频编码或校验失败，请检查帧数、画幅与立体声音轨") from None


def generate(model, job, source, progress, target, budget, end_image=None):
    """Render in private staging. Publish only the verified MP4."""
    from video_engine import frame_at_size

    progress(.01)
    count = job.get("segments", 1)
    frames = job.get("segment_frames", job["frames"])
    if count not in (1, 2, 3, 4) or job["frames"] != 1 + (frames - 1) * count:
        raise ValueError("H3 视频分段帧数不匹配")
    size = (job["width"], job["height"])
    import render
    ffmpeg, ffprobe = render.tools()
    with tempfile.TemporaryDirectory(dir=target.parent) as folder:
        work = Path(folder)
        if source is not None:
            if "image_crop" in job:
                image = frame_at_size(source, size, image_crop=job["image_crop"])
            else:
                # Preserve the original H3 conditioning resampler on older jobs.
                image = ImageOps.fit(ImageOps.exif_transpose(source).convert("RGB"), size)
            image.info.clear()
            _aligned(image).save(work / "first.png")
        elif end_image is not None or "image_crop" in job:
            raise ValueError("文生视频不能使用首尾帧参数")
        if end_image is not None:
            end = (frame_at_size(end_image, size, image_crop=job["end_image_crop"])
                   if "end_image_crop" in job else frame_at_size(end_image, size))
            end.info.clear()
            _aligned(end).save(work / "last.png")
        checkpoints = None
        resumed = 0
        if count > 1 and model.get("h3_checkpoint_dir"):
            checkpoints = Checkpoints(model, job, work)
            resumed = checkpoints.restore(work, count)
            if isinstance(progress, Activity):
                progress.h3_checkpoint(resumed, resumed)
            if resumed:
                report_step(progress, resumed / count, resumed * job["steps"] - 1,
                            count * job["steps"])
                if resumed < count:
                    _last_frame(work, ffmpeg, resumed - 1, frames)
        for i in range(resumed, count):
            final = i == count - 1
            segment = dict(job, frames=frames, seed=(job["seed"] + i) % (1 << 31))
            # Text-only generation omits the first reference for segment zero.
            # Every continuation, including a restored one, uses its predecessor.
            cmd, prompt = _command(model, segment, budget, with_end=final and end_image is not None,
                                   with_first=source is not None or i > 0)
            (work / "prompt.txt").write_text(prompt, encoding="utf8")
            _run(work, cmd, segment, progress, index=i, segments=count)
            if count > 1:
                part = work / f"part{i}.avi"
                (work / "clip.avi").replace(part)
                if checkpoints:
                    checkpoints.save(part, i, ffprobe, frames, _native_size(job))
                    if isinstance(progress, Activity):
                        progress.h3_checkpoint(i + 1, resumed)
            progress((i + .9) / count)
            if not final:
                _last_frame(work, ffmpeg, i, frames)
                progress((i + 1) / count)
        _encode(work, ffmpeg, ffprobe, job)
        progress(1)
        (work / "clip.mp4").replace(target)
        if checkpoints:
            if "h3_commit" in model:
                model["h3_commit"].append(checkpoints.clear)
            else:
                checkpoints.clear()
