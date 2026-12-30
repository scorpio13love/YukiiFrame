"""Local-only Stable Video Diffusion, 14 frames at the requested frame rate."""
import gc
import os
from pathlib import Path
from threading import Lock
from typing import Callable

from PIL import Image, ImageEnhance, ImageFilter, ImageOps

from catalog import _pipeline
from inference_control import PROFILES, report_step

SIZE = (1024, 576)
VIDEO_SIZES = {"1024x576": SIZE, "576x1024": (576, 1024), "768x768": (768, 768)}
_UNSET = object()
FPS = 7
FRAMES = 14
MOTION_BUCKET_ID = 127
NOISE_AUG_STRENGTH = 0.02
IMAGE_FIT = "cover"
AUTO_CHUNK_THRESHOLD = 10 * 1024 ** 3


def motion_options(data):
    """One validation contract for API submissions and direct engine calls."""
    fps = data.get("fps", FPS)
    motion = data.get("motion_bucket_id", MOTION_BUCKET_ID)
    noise = data.get("noise_aug_strength", NOISE_AUG_STRENGTH)
    if type(fps) is not int or not 4 <= fps <= 14:
        raise ValueError("fps 需要 4 到 14 之间的整数")
    if type(motion) is not int or not 1 <= motion <= 255:
        raise ValueError("motion_bucket_id 需要 1 到 255 之间的整数")
    if type(noise) not in (int, float) or not 0 <= noise <= 1:
        raise ValueError("noise_aug_strength 需要 0 到 1 之间的有限数值")
    return dict(fps=fps, motion_bucket_id=motion, noise_aug_strength=float(noise))


def _image_fit(value):
    if not isinstance(value, str) or value not in ("cover", "contain"):
        raise ValueError("image_fit 仅支持 cover 或 contain")
    return value


def dimensions(video_size=_UNSET):
    if video_size is _UNSET:
        return SIZE
    if not isinstance(video_size, str) or video_size not in VIDEO_SIZES:
        raise ValueError("video_size 仅支持 1024x576、576x1024 或 768x768")
    return VIDEO_SIZES[video_size]


def _image_crop(value, image_fit, *, field="image_crop"):
    if image_fit != "cover":
        raise ValueError(f"{field} 仅适用于 cover")
    if not isinstance(value, dict) or value.keys() != {"x", "y", "zoom"}:
        raise ValueError(f"{field} 必须且只能包含 x、y、zoom")
    for key, low, high in (("x", 0, 1), ("y", 0, 1), ("zoom", 1, 4)):
        if type(value[key]) not in (int, float) or not low <= value[key] <= high:
            raise ValueError(f"{field}.{key} 需要 {low} 到 {high} 之间的有限数值")
    return value.copy()


def generation_options(data):
    """Persist explicit framing choices without expanding legacy job records."""
    options = motion_options(data)
    if "image_fit" in data:
        options["image_fit"] = _image_fit(data["image_fit"])
    if "video_size" in data:
        dimensions(data["video_size"])
        options["video_size"] = data["video_size"]
    if "image_crop" in data:
        options["image_crop"] = _image_crop(data["image_crop"], options.get("image_fit", IMAGE_FIT))
    return options


def first_frame(image: Image.Image, image_fit: str = IMAGE_FIT, *,
                video_size=_UNSET, image_crop=_UNSET) -> Image.Image:
    """Prepare the SVD conditioning image, keeping the source intact for retries."""
    _image_fit(image_fit)
    return frame_at_size(image, dimensions(video_size), image_fit, image_crop=image_crop)


def frame_at_size(image, size, image_fit=IMAGE_FIT, *, image_crop=_UNSET):
    """Use the canvas cover anchor at an already validated provider resolution."""
    width, height = size
    source = ImageOps.exif_transpose(image).convert("RGB")
    if image_crop is not _UNSET:
        # Invert CSS cover + scale at the same anchor. Resample once from
        # a floating-point source rectangle, even at maximum zoom.
        crop = _image_crop(image_crop, image_fit)
        w = min(source.width, source.height * width / height) / crop["zoom"]
        h = min(source.height, source.width * height / width) / crop["zoom"]
        left = (source.width - w) * crop["x"]
        top = (source.height - h) * crop["y"]
        box = (left, top, min(source.width, left + w), min(source.height, top + h))
        return source.resize((width, height), Image.Resampling.LANCZOS, box=box)
    cover = ImageOps.fit(source, (width, height), method=Image.Resampling.LANCZOS)
    if image_fit == "cover" or source.width * height == source.height * width:
        return cover

    # Blur at output resolution so the effect is independent of input size.
    background = ImageEnhance.Brightness(cover.filter(ImageFilter.GaussianBlur(24))).enhance(.52)
    scale = min(width / source.width, height / source.height)
    # Keep at least one pixel for the thin edge of a very narrow panorama.
    size = tuple(max(1, round(edge * scale)) for edge in source.size)
    foreground = source.resize(size, Image.Resampling.LANCZOS)
    background.paste(foreground, ((width - foreground.width) // 2, (height - foreground.height) // 2))
    return background


def chunk_size(free_bytes, profile="auto"):
    """The same chunk size must divide temporal (14) and spatial (28) batches."""
    override = os.environ.get("YUKII_SVD_CHUNK", "auto")
    if override == "auto":
        return PROFILES[profile] or (7 if free_bytes >= AUTO_CHUNK_THRESHOLD else 1)
    if override not in {"1", "2", "7"}:
        raise ValueError("YUKII_SVD_CHUNK 必须为 auto、1、2 或 7")
    return int(override)


class VideoEngine:
    """Keep one pipeline in CPU memory and let Accelerate stage GPU work."""

    def __init__(self):
        self._lock = Lock()
        self._path = None
        self._pipe = None
        self._profile = "auto"
        self._active_chunk = None

    @property
    def loaded_path(self):
        """Non-blocking snapshot for the local device monitor."""
        return self._path

    @property
    def active_chunk(self):
        """The applied UNet setting, not the preference for the next pass."""
        return self._active_chunk if self._path is not None else None

    def set_profile(self, profile):
        if not isinstance(profile, str) or profile not in PROFILES:
            raise ValueError("SVD 显存策略须为 auto、lean 或 balanced")
        if not self._lock.acquire(blocking=False):
            raise RuntimeError("视频模型正在使用，请稍后再切换显存策略")
        try:
            self._profile = profile
        finally:
            self._lock.release()

    def _release(self, torch):
        self._pipe = self._path = self._active_chunk = None
        gc.collect()
        torch.cuda.empty_cache()

    def unload(self) -> bool:
        with self._lock:
            if self._pipe is None:
                return False
            import torch
            self._release(torch)
            return True

    def _configure_chunk(self, pipe, torch):
        free = torch.cuda.mem_get_info()[0]
        # A previous pass can leave reusable blocks in the CUDA allocator.
        # Recheck under pressure rather than treating fragmented reservations
        # as fully available or flushing the cache after every frame.
        if (self._active_chunk is not None and free < AUTO_CHUNK_THRESHOLD
                and self._profile == "auto" and os.environ.get("YUKII_SVD_CHUNK", "auto") == "auto"):
            torch.cuda.empty_cache()
            free = torch.cuda.mem_get_info()[0]
        chunk = chunk_size(free, self._profile)
        if chunk != self._active_chunk:
            pipe.unet.enable_forward_chunking(chunk_size=chunk, dim=0)
            self._active_chunk = chunk

    def _load(self, path: Path, torch):
        if self._path == path:
            self._configure_chunk(self._pipe, torch)
            return
        kind, reason = _pipeline(path)
        if kind != "SVD" or reason:
            raise ValueError(reason or "请选择完整的 14 帧 SVD FP16 模型")
        if self._pipe is not None:
            self._release(torch)

        from diffusers import StableVideoDiffusionPipeline
        pipe = StableVideoDiffusionPipeline.from_pretrained(
            str(path), torch_dtype=torch.float16, variant="fp16",
            local_files_only=True, use_safetensors=True,
        )
        pipe.set_progress_bar_config(disable=True)
        self._configure_chunk(pipe, torch)
        pipe.enable_model_cpu_offload()
        self._path, self._pipe = path, pipe

    def generate(
        self, model: dict, image: Image.Image, seed: int, steps: int,
        progress: Callable[[float], None], *, fps: int = FPS,
        motion_bucket_id: int = MOTION_BUCKET_ID, noise_aug_strength: float = NOISE_AUG_STRENGTH,
        image_fit: str = IMAGE_FIT, video_size=_UNSET, image_crop=_UNSET,
    ) -> list[Image.Image]:
        if not isinstance(image, Image.Image):
            raise ValueError("图生视频需要一张参考图")
        if type(steps) is not int or not 1 <= steps <= 50:
            raise ValueError("SVD 需要 1 到 50 个推理步")
        motion = motion_options(dict(fps=fps, motion_bucket_id=motion_bucket_id,
                                     noise_aug_strength=noise_aug_strength))
        frame = first_frame(image, image_fit, video_size=video_size, image_crop=image_crop)
        path = Path(model["path"]).resolve(strict=True)

        def update(pipe, index, timestep, values):
            count = max(pipe.num_timesteps, 1)
            report_step(progress, 0.1 + 0.80 * (index + 1) / count, index, count)
            return values

        with self._lock:
            progress(0.01)
            import torch
            if not torch.cuda.is_available():
                raise RuntimeError("SVD 图生视频需要 CUDA 显卡")
            try:
                self._load(path, torch)
                progress(0.1)
                with torch.inference_mode():
                    frames = self._pipe(
                        image=frame, width=frame.width, height=frame.height,
                        # Diffusers applies SVD's fps - 1 convention internally.
                        num_frames=FRAMES, num_inference_steps=steps, **motion,
                        generator=torch.Generator(device="cpu").manual_seed(seed),
                        decode_chunk_size=2, callback_on_step_end=update,
                        output_type="pil",
                    ).frames[0]
                if len(frames) != FRAMES:
                    raise RuntimeError("SVD 输出帧数不完整")
                progress(1.0)
                return frames
            except torch.cuda.OutOfMemoryError as exc:
                self._release(torch)
                raise RuntimeError("SVD 显存不足，请释放其他模型后重试") from exc
            except Exception:
                # A failed pass may leave offload hooks and the VAE in a partial state.
                self._release(torch)
                raise
