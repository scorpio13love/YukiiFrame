"""P-H3-Image INT8 ConvRot. Optional, isolated stable-diffusion.cpp CLI."""
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time

from PIL import Image

from inference_control import report_step

_STEM = "p-h3-image"
_SUFFIX = "_int8_convrot.safetensors"
_PARTS = {
    "dit": ("", {"audio_patch_proj.weight", "video_patch_proj.weight", "blocks.0.attn.qkv_proj.comfy_quant"}),
    "llm": ("_text_encoder", {"text_connector.proj.weight", "model.language_model.embed_tokens.weight"}),
    "vae": ("_vae", {"decoder.x_embedder.weight", "latents_mean", "latents_std"}),
}


def decorate(entries, check):
    """Require matching components. A video VAE cannot decode P-H3 images."""
    weights = {}
    for entry in entries:
        weights.setdefault(entry["name"].lower(), []).append(entry)
    for model in weights.get(_STEM + _SUFFIX, []):
        files, components = {}, []
        for key, (part, expected) in _PARTS.items():
            name = _STEM + part + _SUFFIX
            choices = [model] if key == "dit" else weights.get(name, [])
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
        model.update(kind="P-H3", name="P-H3 Image · INT8", ready=not missing,
                     reason=missing[0]["reason"] if missing else "", components=components,
                     missing=[c["name"] for c in missing], cli=str(cli), parts=files)


class Provider:
    name = "sd.cpp-p-h3"
    modes = ("txt2img", "img2img")

    @property
    def engine(self):
        return self

    def unload(self):
        # One process per job, with no resident model after completion.
        return False

    def generate(self, model, job, source, progress):
        progress(0.01)
        if job["steps"] != 8:
            raise ValueError("P-H3 Image 使用固定的 8 步采样")
        if re.search(r"<\s*(?:\w*lora\w*|lyco|embedding)\s*:", job["prompt"], re.I):
            raise ValueError("P-H3 提示词不支持加载额外权重")
        with tempfile.TemporaryDirectory(prefix="yukii-h3-") as directory:
            root = Path(directory)
            parts = model["parts"]
            prompt = job["prompt"]
            cmd = [model["cli"], "--diffusion-model", parts["dit"], "--llm", parts["llm"],
                   "--vae", parts["vae"], "--cfg-scale", "1", "--steps", "8",
                   "--sampling-method", "euler", "--sigmas", "p-h3-image", "--rng", "cpu",
                   "--mmap", "--params-backend", "disk", "--max-vram", str(model.get("budget_gib", 7)),
                   "--disable-image-metadata", "-s", str(job["seed"]),
                   "-W", str(job["width"]), "-H", str(job["height"]),
                   "--prompt-file", "prompt.txt", "-o", "out.png"]
            extras = model.get("extra_sources", [])
            if len(extras) != len(job.get("extra_images", [])) or (extras and source is None):
                raise ValueError("P-H3 补充参考图未就绪")
            if source is not None:
                for index, image in enumerate([source, *extras], 1):
                    filename = "ref.png" if index == 1 else f"ref-{index}.png"
                    ref = image.convert("RGB")
                    ref.info.clear()
                    ref.save(root / filename)
                    cmd.extend(["-r", filename])
                if "<Picture 1>" not in prompt:
                    prompt = "Edit <Picture 1>. " + prompt
                missing = [f"<Picture {i}>" for i in range(2, len(extras) + 2)
                           if f"<Picture {i}>" not in prompt]
                if missing:
                    prompt += " Use " + ", ".join(missing) + (" as a reference." if len(missing) == 1 else " as references.")
            (root / "prompt.txt").write_text(prompt, encoding="utf8")
            self._run(root, cmd, progress)
            try:
                with Image.open(root / "out.png", formats=("PNG",)) as image:
                    if image.size != (job["width"], job["height"]):
                        raise ValueError("P-H3 输出尺寸错误")
                    result = image.convert("RGB")
                    result.info.clear()
            except OSError:
                raise RuntimeError("P-H3 未输出有效图片") from None
            progress(1)
            return result

    @staticmethod
    def _run(root, cmd, progress):
        with (root / "run.log").open("wb") as log:
            try:
                proc = subprocess.Popen(cmd, cwd=root, stdin=subprocess.DEVNULL,
                                        stdout=log, stderr=subprocess.STDOUT,
                                        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            except OSError:
                raise RuntimeError("无法启动 sd-cli，请检查推理程序与运行库") from None
            start, step = time.monotonic(), 0
            try:
                while proc.poll() is None:
                    if time.monotonic() - start > 1800:
                        raise RuntimeError("P-H3 推理超时，请检查内存和设备配置")
                    with (root / "run.log").open("rb") as stream:
                        stream.seek(max(0, log.tell() - 4096))
                        for value in re.findall(rb"\b([1-8])/8\s+-[^\r\n]{0,32}(?:s/it|it/s)", stream.read(4096)):
                            step = max(step, int(value))
                    if step:
                        report_step(progress, .1 + .1 * step, step - 1, 8)
                    else:
                        progress(.03)
                    time.sleep(.3)
            finally:
                if proc.poll() is None:
                    proc.kill()
                proc.wait()
            if proc.returncode:
                raise RuntimeError(f"P-H3 推理失败（退出码 {proc.returncode}），请检查 sd-cli 版本、权重和显存")
