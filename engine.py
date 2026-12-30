"""Local text-to-image and image-to-image runtime with shared model weights."""

import gc
import json
from pathlib import Path
from threading import Lock
from typing import Callable

from PIL import Image

from inference_control import report_step
from adapters import adapter_identity, apply_adapter


class GenerationCancelled(Exception):
    """Raised by the progress callback at a cooperative cancellation point."""


def _read_pipeline(path: Path) -> tuple[str, str | None]:
    if not path.is_dir():
        raise ValueError("需要完整的本地 Diffusers 模型目录")
    index = json.loads((path / "model_index.json").read_text(encoding="utf-8"))
    family = index.get("_class_name")
    if family not in ("StableDiffusionPipeline", "StableDiffusionXLPipeline",
                      "LatentConsistencyModelPipeline"):
        raise ValueError("目前仅支持 Stable Diffusion、SDXL 和 LCM 文生图管线")

    # Diffusers can import Python files in a local component folder even offline.
    if any(path.glob("*.py")) or any(path.glob("*/*.py")):
        raise ValueError("不支持带自定义 Python 代码的模型")
    for key, component in index.items():
        if key.startswith("_") or not isinstance(component, list):
            continue
        if len(component) != 2 or component[0] not in (
            "diffusers", "transformers", "stable_diffusion", None
        ):
            raise ValueError(f"不支持自定义模型组件 {key}")

    variant = None
    for part in ("unet", "vae", "text_encoder", "text_encoder_2", "safety_checker", "image_encoder"):
        if not index.get(part) or index[part][0] is None:
            continue
        stem = "diffusion_pytorch_model" if part in ("unet", "vae") else "model"
        folder = path / part
        if any((folder / (stem + suffix)).is_file() for suffix in
               (".safetensors", ".safetensors.index.json")):
            continue
        if (folder / f"{stem}.fp16.safetensors").is_file():
            variant = "fp16"
            continue
        raise ValueError(f"{part} 缺少 safetensors 权重")
    return family, variant


class Engine:
    """Serialize calls since pipelines mutate scheduler state during denoising."""

    def __init__(self):
        self._lock = Lock()
        self._pipe = None
        self._img_pipe = None
        self._path = None
        self._variant = None
        self.loaded_id = None

    @property
    def loaded_path(self):
        """Non-blocking snapshot for the local device monitor."""
        return self._path

    def _release(self, torch):
        self.loaded_id = self._variant = None
        self._pipe = self._img_pipe = self._path = None
        gc.collect()
        if torch.cuda.is_available():
            torch.cuda.empty_cache()

    def unload(self):
        with self._lock:
            if self._pipe is None:
                return False
            import torch
            self._release(torch)
            return True

    def _load(self, path, torch, device, model):
        identity = adapter_identity(model)
        config = model.get("config_path")
        if config:
            stat = path.stat()
            identity = (identity, config, stat.st_mtime_ns, stat.st_size)
        if path == self._path and identity == self._variant:
            self.loaded_id = model.get("id")
            return
        if self._pipe is not None:
            self._release(torch)
        dtype = torch.float16 if device == "cuda" else torch.float32
        if config:
            import single_file
            pipe = single_file.load(path, Path(config), dtype)
        else:
            import diffusers
            family, variant = _read_pipeline(path)
            cls = getattr(diffusers, family)
            pipe = cls.from_pretrained(
                str(path), local_files_only=True, use_safetensors=True,
                variant=variant, torch_dtype=dtype,
            )
        pipe.set_progress_bar_config(disable=True)
        pipe.to(device)
        if model.get("base_id"):
            # Never modify the cached base. Each recipe starts from a fresh
            # pipeline, and becomes available only after all layers succeed.
            apply_adapter(pipe, model)
        self._variant = identity
        self.loaded_id = model.get("id")
        self._pipe, self._path = pipe, path

    def _image_pipeline(self):
        if self._img_pipe is None:
            import diffusers
            classes = {
                diffusers.LatentConsistencyModelPipeline: diffusers.LatentConsistencyModelImg2ImgPipeline,
                diffusers.StableDiffusionPipeline: diffusers.StableDiffusionImg2ImgPipeline,
                diffusers.StableDiffusionXLPipeline: diffusers.StableDiffusionXLImg2ImgPipeline,
            }
            # from_pipe normally casts shared components to float32. Keep the
            # original precision and device for both entry points.
            cls = classes[type(self._pipe)]
            self._img_pipe = cls.from_pipe(self._pipe, torch_dtype=None)
            self._img_pipe.set_progress_bar_config(disable=True)
        return self._img_pipe

    def generate(
        self, model: dict, prompt: str, seed: int, width: int, height: int,
        steps: int, progress: Callable[[float], None],
        image: Image.Image | None = None, strength: float = 0.65,
    ) -> Image.Image:
        if not prompt.strip() or width <= 0 or height <= 0 or width % 8 or height % 8 or steps < 1:
            raise ValueError("请填写提示词，使用 8 的倍数作为宽高，并设置正数步数")
        if image is not None:
            if image.size != (width, height):
                raise ValueError("输入图片尺寸与目标宽高不一致")
            if not 0 < strength <= 1:
                raise ValueError("重绘强度须大于 0 且不超过 1")
        path = Path(model["path"]).resolve(strict=True)
        with self._lock:
            progress(0.01)
            import torch
            from diffusers import LCMScheduler, LatentConsistencyModelPipeline

            device = "cuda" if torch.cuda.is_available() else "cpu"
            try:
                self._load(path, torch, device, model)
                progress(0.1)
                scheduler = self._pipe.scheduler
                if isinstance(self._pipe, LatentConsistencyModelPipeline):
                    guidance = 8.5
                    original = scheduler.config.original_inference_steps
                    limit = int(original * strength) if image is not None else original
                    if steps > limit:
                        raise ValueError(f"当前 LCM 设置最多支持 {limit} 步，请减少步数或提高重绘强度")
                else:
                    guidance = 1.0 if isinstance(scheduler, LCMScheduler) else 7.0
                    if image is not None and int(steps * strength) < 1:
                        raise ValueError("重绘强度与步数的乘积须至少为 1")
                if image is None:
                    pipe = self._pipe
                    inputs = {"width": width, "height": height}
                else:
                    pipe = self._image_pipeline()
                    inputs = {"image": image, "strength": strength}

                def update(pipe, index, timestep, values):
                    count = max(pipe.num_timesteps, 1)
                    report_step(progress, 0.1 + 0.84 * (index + 1) / count, index, count)
                    return values

                with torch.inference_mode():
                    result = pipe(
                        prompt=prompt.strip(), **inputs,
                        num_inference_steps=steps, guidance_scale=guidance,
                        generator=torch.Generator(device="cpu").manual_seed(seed),
                        callback_on_step_end=update, output_type="pil",
                    )
            except GenerationCancelled:
                # A step callback can interrupt the pipeline before it resets
                # its scheduler and any shared img2img state.
                self._release(torch)
                raise
            except torch.cuda.OutOfMemoryError as exc:
                self._release(torch)
                raise RuntimeError("显存不足，请减小图片尺寸或释放其他程序占用的显存") from exc
            if getattr(result, "nsfw_content_detected", None) and result.nsfw_content_detected[0]:
                raise ValueError("模型的安全检查拦截了本次生成结果")
            progress(1.0)
            return result.images[0]
