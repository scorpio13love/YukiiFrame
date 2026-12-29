"""Local-only Stable Video Diffusion, 14 frames at 7 fps."""
import gc
import os
from pathlib import Path
from threading import Lock
from typing import Callable

from PIL import Image, ImageOps

from catalog import _pipeline

SIZE = (1024, 576)
FPS = 7
FRAMES = 14


def chunk_size(free_bytes):
    """The same chunk size must divide temporal (14) and spatial (28) batches."""
    override = os.environ.get("YUKII_SVD_CHUNK", "auto")
    if override == "auto":
        return 7 if free_bytes >= 10 * 1024 ** 3 else 1
    if override not in {"1", "2", "7"}:
        raise ValueError("YUKII_SVD_CHUNK 必须为 auto、1、2 或 7")
    return int(override)


class VideoEngine:
    """Keep one pipeline in CPU memory and let Accelerate stage GPU work."""

    def __init__(self):
        self._lock = Lock()
        self._path = None
        self._pipe = None

    def _release(self, torch):
        self._pipe = self._path = None
        gc.collect()
        torch.cuda.empty_cache()

    def unload(self) -> bool:
        with self._lock:
            if self._pipe is None:
                return False
            import torch
            self._release(torch)
            return True

    def _load(self, path: Path, torch):
        if self._path == path:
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
        pipe.unet.enable_forward_chunking(chunk_size=chunk_size(torch.cuda.mem_get_info()[0]), dim=0)
        pipe.enable_model_cpu_offload()
        self._path, self._pipe = path, pipe

    def generate(
        self, model: dict, image: Image.Image, seed: int, steps: int,
        progress: Callable[[float], None],
    ) -> list[Image.Image]:
        if not isinstance(image, Image.Image):
            raise ValueError("图生视频需要一张参考图")
        if type(steps) is not int or not 1 <= steps <= 50:
            raise ValueError("SVD 需要 1 到 50 个推理步")
        path = Path(model["path"]).resolve(strict=True)
        frame = ImageOps.fit(ImageOps.exif_transpose(image).convert("RGB"), SIZE,
                             method=Image.Resampling.LANCZOS)

        def update(pipe, index, timestep, values):
            progress(0.1 + 0.80 * (index + 1) / max(pipe.num_timesteps, 1))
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
                        image=frame, width=SIZE[0], height=SIZE[1],
                        num_frames=FRAMES, fps=FPS, num_inference_steps=steps,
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
