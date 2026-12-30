"""Local model inventory. No deserialization of weights or network access."""
import hashlib
import json
import os
from pathlib import Path
import re

import adapters
import single_file
import h3_image
import h3_video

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
_IMAGE_COMPONENTS = ("unet", "vae", "scheduler", "tokenizer", "text_encoder")
_OPTIONAL_COMPONENTS = ("safety_checker", "feature_extractor", "image_encoder")
_IMAGE_WEIGHTS = ("unet", "vae", "text_encoder", "text_encoder_2", "safety_checker", "image_encoder")
_LIBRARIES = ("diffusers", "transformers", "stable_diffusion")
_MAX_HEADER = 16 * 1024 * 1024
_ELEMENT_BYTES = {
    "BOOL": 1, "I8": 1, "U8": 1, "F8_E4M3": 1, "F8_E5M2": 1,
    "I16": 2, "U16": 2, "F16": 2, "BF16": 2,
    "I32": 4, "U32": 4, "F32": 4,
    "I64": 8, "U64": 8, "F64": 8, "C64": 8,
}


def _json(path: Path) -> dict:
    try:
        if not path.is_file():
            return {}
        size = path.stat().st_size
        if not 0 < size <= _MAX_HEADER:
            return {}
        with path.open("rb") as stream:
            data = json.loads(stream.read(size).decode("utf-8-sig"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError, RecursionError):
        return {}


def _weight_file(path: Path, *, half=False, expected=None) -> bool:
    """Check the directory and file length, without reading any tensor payload."""
    try:
        if not path.is_file():
            return False
        with path.open("rb", buffering=0) as stream:
            length = int.from_bytes(stream.read(8), "little")
            payload = os.fstat(stream.fileno()).st_size - length - 8
            if not 0 < length <= _MAX_HEADER or payload <= 0:
                return False
            header = json.loads(stream.read(length))
        if not isinstance(header, dict):
            return False
        metadata = header.pop("__metadata__", {})
        if not isinstance(metadata, dict) or any(not isinstance(v, str) for v in metadata.values()):
            return False
        if expected and not expected.issubset(header):
            return False
        spans, has_half = [], False
        for tensor in header.values():
            dtype = tensor["dtype"]
            size = _ELEMENT_BYTES[dtype]
            start, stop = tensor["data_offsets"]
            if type(start) is not int or type(stop) is not int or not 0 <= start <= stop <= payload:
                return False
            if not isinstance(tensor["shape"], list):
                return False
            for dimension in tensor["shape"]:
                if type(dimension) is not int or dimension < 0 or size > payload:
                    return False
                size *= dimension
            if stop - start != size:
                return False
            has_half |= dtype == "F16" and size > 0
            spans.append((start, stop))
        cursor = 0
        for start, stop in sorted(spans):
            if start != cursor:
                return False
            cursor = stop
        return cursor == payload and (has_half or not half)
    except (OSError, ValueError, RecursionError, KeyError, TypeError):
        return False


def _shards(folder, index):
    mapping = _json(index).get("weight_map")
    if not isinstance(mapping, dict) or not mapping:
        return "safetensors 分片索引缺失或无效"
    files = {}
    for key, name in mapping.items():
        # A model's index may be read on either Windows or Linux. Never
        # follow path components or send arbitrary index values to the UI.
        if not key or not isinstance(name, str) or not re.fullmatch(r"[a-zA-Z0-9_.-]+\.safetensors", name):
            return "safetensors 分片索引无效"
        files.setdefault(name, set()).add(key)
        if len(files) > 2048:
            return "safetensors 分片过多"
    if not all(_weight_file(folder / name, expected=keys) for name, keys in files.items()):
        return "safetensors 分片缺失、不完整或与索引不符"
    return ""


def _stem(name):
    return "diffusion_pytorch_model" if name in ("unet", "vae") else "model"


def _prefers_half(path, required):
    # Mirror engine._read_pipeline: a single FP16-only component selects
    # variant="fp16" for the pipeline, including folders with both versions.
    for name in _IMAGE_WEIGHTS:
        if name not in required:
            continue
        folder, stem = path / name, _stem(name)
        if ((folder / f"{stem}.fp16.safetensors").is_file()
                and not (folder / f"{stem}.safetensors").is_file()
                and not (folder / f"{stem}.safetensors.index.json").is_file()):
            return True
    return False


def _image_component(folder, spec, prefer_half):
    if (not isinstance(spec, list) or len(spec) != 2 or spec[0] not in _LIBRARIES
            or not isinstance(spec[1], str) or not spec[1].isidentifier()):
        return "model_index.json 缺少组件声明或声明不兼容"
    name = folder.name
    config = ("tokenizer_config.json" if name.startswith("tokenizer") else
              "scheduler_config.json" if name == "scheduler" else
              "preprocessor_config.json" if name == "feature_extractor" else "config.json")
    if not _json(folder / config):
        return f"缺少或无法读取 {config}"
    if name.startswith("tokenizer"):
        if _json(folder / "tokenizer.json"):
            return ""
        merges = folder / "merges.txt"
        if _json(folder / "vocab.json") and merges.is_file():
            with merges.open("rb") as stream:
                head = stream.read(64)
            if head.strip() and not head.startswith(b"version https://git-lfs.github.com/"):
                return ""
        return "需要有效的 tokenizer.json 或 vocab.json 和 merges.txt"
    if name in ("scheduler", "feature_extractor"):
        return ""
    stem = _stem(name)
    regular = folder / f"{stem}.safetensors"
    index = folder / f"{stem}.safetensors.index.json"
    half = folder / f"{stem}.fp16.safetensors"
    if prefer_half and half.is_file():
        return "" if _weight_file(half, half=True) else "FP16 权重格式无效或文件不完整"
    if index.is_file() and (stem == "diffusion_pytorch_model" or not regular.is_file()):
        return _shards(folder, index)
    if regular.is_file():
        return "" if _weight_file(regular) else "safetensors 权重格式无效或文件不完整"
    return f"缺少 {stem}.safetensors、FP16 权重或分片索引"


def _video_component(folder, declared):
    name = folder.name
    spec = _SVD_COMPONENTS[name]
    if declared != spec:
        return f"SVD 组件缺失或不兼容：{name}"
    if name == "feature_extractor":
        if _json(folder / "preprocessor_config.json").get("image_processor_type") != spec[1]:
            return "SVD 图像预处理配置无效"
        return ""
    if name == "scheduler":
        if _json(folder / "scheduler_config.json").get("_class_name") != spec[1]:
            return "SVD 调度器配置无效"
        return ""
    config = _json(folder / "config.json")
    if name == "image_encoder":
        if config.get("architectures") != [spec[1]]:
            return "SVD 图像编码器配置无效"
    elif config.get("_class_name") != spec[1]:
        return f"SVD 配置无效：{name}"
    if name == "unet" and config.get("num_frames") != 14:
        return "仅支持 14 帧 SVD 模型"
    stem = _stem(name)
    if not _weight_file(folder / f"{stem}.fp16.safetensors", half=True):
        return f"SVD 缺少完整的 FP16 权重：{name}"
    return ""


def _diagnose(path: Path):
    index = _json(path / "model_index.json")
    cls = index.get("_class_name")
    if not isinstance(cls, str) or cls not in _PIPELINES:
        reason = ("model_index.json 无效或缺少管线类别" if not isinstance(cls, str)
                  else "尚未支持此 Diffusers 管线类型")
        return "Diffusers", reason, [dict(name="model_index.json", ready=False, reason=reason)]
    kind = _PIPELINES[cls]
    required = list(_SVD_COMPONENTS if kind == "SVD" else _IMAGE_COMPONENTS)
    if kind == "SDXL":
        required.extend(["tokenizer_2", "text_encoder_2"])
    if kind != "SVD":
        for name in _OPTIONAL_COMPONENTS:
            if (index.get(name) not in (None, [None, None])
                    or (index.get("requires_safety_checker") is True and name != "image_encoder")):
                required.append(name)

    # Preserve the loader's first blocking reason, but diagnose every required
    # component even if the pipeline itself is unsupported.
    reason = ""
    if any(path.glob("*.py")) or any(path.glob("*/*.py")):
        reason = "不支持含自定义 Python 代码的模型"
    else:
        for name, spec in index.items():
            if name.startswith("_"):
                continue
            if kind == "SVD" and name not in _SVD_COMPONENTS:
                reason = "不支持的 SVD 组件"
                break
            if isinstance(spec, list) and (len(spec) != 2 or spec[0] not in (*_LIBRARIES, None)):
                reason = f"不支持的组件：{name}" if name in required else "不支持的组件"
                break
    prefer_half = kind != "SVD" and _prefers_half(path, required)
    components = []
    for name in required:
        try:
            problem = (_video_component(path / name, index.get(name)) if kind == "SVD"
                       else _image_component(path / name, index.get(name), prefer_half))
        except OSError:
            problem = "组件目录不可读"
        components.append(dict(name=name, ready=not problem, reason=problem))
    failures = [component for component in components if not component["ready"]]
    if failures and not reason:
        reason = (failures[0]["reason"] if kind == "SVD" else
                  "缺少配置或标准 safetensors 组件：" + "、".join(c["name"] for c in failures))
    return kind, reason, components


def _pipeline(path: Path) -> tuple[str, str]:
    """Keep the pair consumed by VideoEngine without exposing filesystem details."""
    kind, reason, _ = _diagnose(path)
    return kind, reason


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
                kind, reason, components = _diagnose(path)
                size = sum(f.stat().st_size for f in path.rglob("*") if f.is_file())
            else:
                kind, reason = _single(path)
                components = []
                size = stat.st_size
            seen.add(identity)
            entries.append({
                "id": hashlib.sha256(os.fsencode(os.path.normcase(path))).hexdigest()[:24],
                "name": path.name, "kind": kind, "ready": not reason, "reason": reason,
                "components": components, "missing": [c["name"] for c in components if not c["ready"]],
                "capability": "video" if kind == "SVD" else "image",
                "path": str(path), "size_bytes": size,
            })
            if kind == "LoRA":
                entries[-1].update(adapters.describe(path))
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

    single_file.decorate(entries)
    h3_image.decorate(entries, _weight_file)
    h3_video.decorate(entries, _weight_file)
    return sorted(entries, key=lambda m: (not m["ready"], m["kind"], m["name"].lower()))
