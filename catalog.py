"""Local model inventory. No deserialization of weights or network access."""
import hashlib
import json
import os
from pathlib import Path

_WEIGHTS = {".safetensors", ".ckpt", ".gguf", ".bin", ".pth", ".pt", ".onnx"}
_PIPELINES = {
    "StableDiffusionPipeline": "SD",
    "StableDiffusionXLPipeline": "SDXL",
    "LatentConsistencyModelPipeline": "LCM",
    "StableVideoDiffusionPipeline": "SVD",
}

_SVD_COMPONENTS = {
    "unet": ["diffusers", "UNetSpatioTemporalConditionModel"],
    "vae": ["diffusers", "AutoencoderKLTemporalDecoder"],
    "image_encoder": ["transformers", "CLIPVisionModelWithProjection"],
    "feature_extractor": ["transformers", "CLIPImageProcessor"],
    "scheduler": ["diffusers", "EulerDiscreteScheduler"],
}


def _json(path: Path) -> dict:
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError, RecursionError):
        return {}


def _exists(path: Path) -> bool:
    return path.is_file() and path.stat().st_size > 0


def _weights(folder: Path, filename: str) -> bool:
    if _exists(folder / filename) or _exists((folder / filename).with_suffix(".fp16.safetensors")):
        return True
    mapping = _json(folder / (filename + ".index.json")).get("weight_map")
    if not isinstance(mapping, dict) or not mapping:
        return False
    if any(not isinstance(value, str) for value in mapping.values()):
        return False
    return all(
        Path(name).name == name and name.endswith(".safetensors") and _exists(folder / name)
        for name in set(mapping.values())
    )


def _component(folder: Path) -> bool:
    name = folder.name
    if name.startswith("tokenizer"):
        return bool(_json(folder / "tokenizer_config.json")) and (
            _exists(folder / "tokenizer.json")
            or (_exists(folder / "vocab.json") and _exists(folder / "merges.txt"))
        )
    if name == "scheduler":
        return bool(_json(folder / "scheduler_config.json"))
    if name == "feature_extractor":
        return bool(_json(folder / "preprocessor_config.json"))
    filename = ("diffusion_pytorch_model" if name in ("vae", "unet") else "model")
    return bool(_json(folder / "config.json")) and _weights(folder, filename + ".safetensors")


def _fp16_file(path: Path) -> bool:
    """Read only the tensor directory and verify the payload wasn't truncated."""
    if not _exists(path):
        return False
    with path.open("rb") as stream:
        length = int.from_bytes(stream.read(8), "little")
        if not 0 < length <= 16 * 1024 * 1024:
            return False
        try:
            header = json.loads(stream.read(length))
            header.pop("__metadata__", None)
            return (any(t["dtype"] == "F16" for t in header.values())
                    and max(t["data_offsets"][1] for t in header.values())
                    == path.stat().st_size - length - 8)
        except (ValueError, RecursionError, KeyError, TypeError, AttributeError, IndexError):
            return False


def _svd_problem(path: Path, index: dict) -> str:
    for name, spec in _SVD_COMPONENTS.items():
        folder = path / name
        if index.get(name) != spec:
            return f"SVD 组件缺失或不兼容：{name}"
        if name == "feature_extractor":
            if _json(folder / "preprocessor_config.json").get("image_processor_type") != spec[1]:
                return "SVD 图像预处理配置无效"
            continue
        if name == "scheduler":
            if _json(folder / "scheduler_config.json").get("_class_name") != spec[1]:
                return "SVD 调度器配置无效"
            continue
        config = _json(folder / "config.json")
        if name == "image_encoder":
            if config.get("architectures") != [spec[1]]:
                return "SVD 图像编码器配置无效"
        elif config.get("_class_name") != spec[1]:
            return f"SVD 配置无效：{name}"
        if name == "unet" and config.get("num_frames") != 14:
            return "仅支持 14 帧 SVD 模型"
        stem = "model" if name == "image_encoder" else "diffusion_pytorch_model"
        if not _fp16_file(folder / f"{stem}.fp16.safetensors"):
            return f"SVD 缺少完整的 FP16 权重：{name}"
    return ""


def _pipeline(path: Path) -> tuple[str, str]:
    index = _json(path / "model_index.json")
    cls = index.get("_class_name")
    if not isinstance(cls, str):
        return "Diffusers", "model_index.json 无效或缺少管线类别"
    if cls not in _PIPELINES:
        return "Diffusers", f"尚未支持 {cls}"
    if any(path.glob("*.py")) or any(path.glob("*/*.py")):
        return _PIPELINES[cls], "不支持含自定义 Python 代码的模型"
    for name, spec in index.items():
        if cls == "StableVideoDiffusionPipeline" and not name.startswith("_") and name not in _SVD_COMPONENTS:
            return "SVD", f"不支持的 SVD 组件：{name}"
        if not name.startswith("_") and isinstance(spec, list):
            if len(spec) != 2 or spec[0] not in ("diffusers", "transformers", "stable_diffusion", None):
                return _PIPELINES[cls], f"不支持的组件：{name}"
    if cls == "StableVideoDiffusionPipeline":
        return "SVD", _svd_problem(path, index)
    required = ["unet", "vae", "scheduler", "tokenizer", "text_encoder"]
    if cls == "StableDiffusionXLPipeline":
        required.extend(["tokenizer_2", "text_encoder_2"])
    for name in ("safety_checker", "feature_extractor", "image_encoder"):
        if (index.get(name) not in (None, [None, None])
                or (index.get("requires_safety_checker") is True and name != "image_encoder")):
            required.append(name)
    invalid = []
    for name in required:
        spec = index.get(name)
        if not (isinstance(spec, list) and len(spec) == 2
                and all(isinstance(x, str) and x for x in spec)
                and _component(path / name)):
            invalid.append(name)
    reason = "缺少配置或标准 safetensors 组件：" + "、".join(invalid) if invalid else ""
    return _PIPELINES[cls], reason


def _is_adapter(path: Path) -> bool:
    """Some collections also place LoRA weights in the VAE directory."""
    if path.suffix.lower() != ".safetensors":
        return False
    with path.open("rb") as stream:
        header_size = int.from_bytes(stream.read(8), "little")
        sample = stream.read(min(header_size, 65536)).lower()
    return any(key in sample for key in (b".lora_a.", b".lora_down.", b".lora_up.", b'.diff"'))


def _single(path: Path) -> tuple[str, str]:
    folders = {part.lower() for part in path.parent.parts}
    name = path.stem.lower()
    if "lora" in name or folders & {"loras", "lora"} or _is_adapter(path):
        kind = "LoRA"
    elif "vae" in name or folders & {"vae", "vae_approx"}:
        kind = "VAE"
    elif folders & {"text_encoders", "clip", "clip_vision"}:
        kind = "Encoder"
    elif folders & {"upscale_models", "latent_upscale_models", "vosr2"}:
        kind = "Upscaler"
    elif "h3" in name:
        return "H3", "H3 权重需专用推理适配器，当前未支持"
    elif "controlnet" in folders:
        kind = "ControlNet"
    else:
        kind = "Checkpoint"
    return kind, "独立权重不可直接生成，请选择完整的 SD、SDXL 或 LCM Diffusers 目录"


def scan(roots: list[Path]) -> list[dict]:
    """Discover pipelines and loose weights, coalescing overlapping roots and hard links.

    Ready means the required files are present. Tensor compatibility is checked at load.
    """
    entries = []
    seen = set()

    def add(path: Path, pipeline: bool) -> None:
        try:
            stat = path.stat()
            identity = (stat.st_dev, stat.st_ino) if stat.st_ino else path
            if identity in seen:
                return
            if pipeline:
                kind, reason = _pipeline(path)
                size = sum(f.stat().st_size for f in path.rglob("*") if f.is_file())
            else:
                kind, reason = _single(path)
                size = stat.st_size
            seen.add(identity)
            entries.append({
                "id": hashlib.sha256(os.fsencode(os.path.normcase(path))).hexdigest()[:24],
                "name": path.name, "kind": kind, "ready": not reason, "reason": reason,
                "capability": "video" if kind == "SVD" else "image",
                "path": str(path), "size_bytes": size,
            })
        except OSError:
            # An external disk may go offline mid-scan.
            return

    canonical = set()
    for root in roots:
        try:
            canonical.add(Path(root).resolve(strict=True))
        except (OSError, RuntimeError):
            continue
    for root in sorted(canonical):
        if root.is_file() and root.suffix.lower() in _WEIGHTS:
            add(root, False)
            continue
        for base, dirs, files in os.walk(root):
            folder = Path(base)
            if "model_index.json" in files:
                dirs.clear()
                add(folder, True)
                continue
            dirs[:] = sorted(d for d in dirs if not d.startswith("."))
            for filename in sorted(files):
                if Path(filename).suffix.lower() in _WEIGHTS:
                    add(folder / filename, False)

    return sorted(entries, key=lambda m: (not m["ready"], m["kind"], m["name"].lower()))
