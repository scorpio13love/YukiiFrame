"""Local UNet LoRA recipes. Only opaque model IDs and strength are persisted."""
import hashlib
import json
import math
import os
from pathlib import Path
import re
import tempfile


_KEY = re.compile(
    r"unet\.((?:(?:down|up)_blocks\.\d+|mid_block)\.attentions\.\d+\."
    r"transformer_blocks\.\d+\.attn[12]\.to_(?:q|k|v|out\.0))\.lora_([AB])\.weight"
)
_KOHYA = re.compile(
    r"lora_unet_(?:(down_blocks|up_blocks)_(\d+)|(mid_block))_attentions_(\d+)_"
    r"transformer_blocks_(\d+)_(attn[12])_to_(q|k|v|out_0)\.(lora_down\.weight|lora_up\.weight|alpha)"
)
_FAMILIES = {768: "SD", 2048: "SDXL"}
_ERROR = "需要配对的 UNet 注意力 LoRA 权重（SD 1.x 或 SDXL）"


def _target(key):
    if match := _KEY.fullmatch(key):
        return match[1], match[2]
    if match := _KOHYA.fullmatch(key):
        block = match[3] or f"{match[1]}.{match[2]}"
        layer = (f"{block}.attentions.{match[4]}.transformer_blocks.{match[5]}."
                 f"{match[6]}.to_{match[7].replace('out_0', 'out.0')}")
        return layer, {"lora_down.weight": "A", "lora_up.weight": "B", "alpha": "alpha"}[match[8]]
    raise ValueError(_ERROR)


def inspect_weights(path):
    """Read bounded safetensors metadata only. Never guess a base by filename."""
    size = path.stat().st_size
    if path.suffix.lower() != ".safetensors" or not 8 < size <= 1024**3:
        raise ValueError(_ERROR)
    with path.open("rb") as stream:
        n = int.from_bytes(stream.read(8), "little")
        if not 1 <= n <= min(size - 8, 2**20):
            raise ValueError(_ERROR)
        header = json.loads(stream.read(n))
    if not isinstance(header, dict):
        raise ValueError(_ERROR)
    pairs = {}
    spans = []
    for key, item in header.items():
        if key == "__metadata__":
            continue
        layer, role = _target(key)
        if not isinstance(item, dict):
            raise ValueError(_ERROR)
        shape, offsets = item.get("shape"), item.get("data_offsets")
        dtype = item.get("dtype")
        if (not isinstance(shape, list) or (shape not in ([], [1]) if role == "alpha" else len(shape) != 2)
                or not all(type(i) is int and 0 < i <= 4096 for i in shape)
                or dtype not in ("F16", "F32", "BF16")
                or not isinstance(offsets, list) or len(offsets) != 2
                or not all(type(i) is int for i in offsets)
                or offsets[1]-offsets[0] != math.prod(shape)*(4 if dtype == "F32" else 2)):
            raise ValueError(_ERROR)
        spans.append(offsets)
        pair = pairs.setdefault(layer, {})
        if role in pair:
            raise ValueError(_ERROR)
        pair[role] = (key, shape)
    cursor = 0
    for start, end in sorted(spans):
        if start != cursor:
            raise ValueError(_ERROR)
        cursor = end
    if cursor != size-8-n:
        raise ValueError(_ERROR)
    dims = set()
    for name, pair in pairs.items():
        if not {"A", "B"} <= pair.keys() or pair["A"][1][0] != pair["B"][1][1]:
            raise ValueError(_ERROR)
        if name.endswith(("attn2.to_k", "attn2.to_v")):
            dims.add(pair["A"][1][1])
    if len(dims) != 1 or next(iter(dims)) not in _FAMILIES:
        raise ValueError(_ERROR)
    return _FAMILIES[dims.pop()], pairs


def describe(path):
    try:
        family, _ = inspect_weights(path)
    except (OSError, ValueError, RecursionError):
        return {"reason": _ERROR}
    return dict(adapter_family=family, reason="可与兼容底模组合使用")


def variant_id(recipe):
    payload = json.dumps(recipe, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(("lora-v1:" + payload).encode()).hexdigest()[:24]


def _model_id(value):
    if not isinstance(value, str) or not re.fullmatch("[a-f0-9]{24}", value):
        raise ValueError("模型编号无效")
    return value


def _entry(data):
    if not isinstance(data, dict) or set(data) != {"adapter_id", "adapter_scale"}:
        raise ValueError("请选择 LoRA 和强度")
    scale = data["adapter_scale"]
    if (type(scale) not in (int, float) or not .05 <= scale <= 1.5
            or abs(scale*20-round(scale*20)) > 1e-6):
        raise ValueError("LoRA 强度范围为 0.05 到 1.5，步长 0.05")
    return dict(adapter_id=_model_id(data["adapter_id"]), adapter_scale=round(float(scale), 2))


def recipe_for(data):
    if not isinstance(data, dict) or "base_id" not in data:
        raise ValueError("请选择底模、LoRA 和强度")
    base_id = _model_id(data["base_id"])
    raw = data["adapters"] if set(data) == {"base_id", "adapters"} else [
        {k: v for k, v in data.items() if k != "base_id"}]
    if not isinstance(raw, list) or not 1 <= len(raw) <= 4:
        raise ValueError("请选择 1 到 4 个 LoRA")
    entries = [_entry(item) for item in raw]
    if len({item["adapter_id"] for item in entries}) != len(entries):
        raise ValueError("同一组合中不能重复添加相同的 LoRA")
    # Keep existing single-weight bindings and IDs, including one-entry lists.
    if len(entries) == 1:
        return dict(base_id=base_id, **entries[0])
    return dict(base_id=base_id, adapters=entries)


def combine(inventory, recipe):
    base = inventory.get(recipe["base_id"])
    entries = recipe.get("adapters") or [_entry({k: v for k, v in recipe.items() if k != "base_id"})]
    extras = [inventory.get(item["adapter_id"]) for item in entries]
    if not base or not base.get("ready") or base.get("base_id") or not all(extras):
        raise ValueError("未找到可用底模或 LoRA，请重新扫描")
    family = {"LCM": "SD", "SD": "SD", "SDXL": "SDXL"}.get(base["kind"])
    if not family or any(m["kind"] != "LoRA" or m.get("adapter_family") != family for m in extras):
        raise ValueError("底模与 LoRA 不兼容")
    label = base["name"] + "".join(f" + {Path(m['name']).stem} × {item['adapter_scale']:g}"
                                   for m, item in zip(extras, entries))
    variant = dict(base, **recipe, id=variant_id(recipe), name=label,
                   adapter_paths=[m["path"] for m in extras],
                   size_bytes=base["size_bytes"] + sum(m["size_bytes"] for m in extras))
    variant["adapters"] = entries
    if len(entries) == 1:
        variant["adapter_path"] = extras[0]["path"]
    return variant


class Recipes:
    def __init__(self, library):
        self.file = library / "adapters.json"
        self.invalid = False
        self.items = {}
        try:
            if not self.file.exists():
                return
            data = json.loads(self.file.read_text(encoding="utf-8"))
            if not isinstance(data, list) or len(data) > 128:
                raise ValueError()
            for item in data:
                recipe = recipe_for(item)
                self.items[variant_id(recipe)] = recipe
        except (ValueError, OSError, RecursionError):
            self.invalid = True

    def expand(self, inventory):
        for recipe in self.items.values():
            try:
                yield combine(inventory, recipe)
            except ValueError:
                # Removable drives may be offline. Keep bindings for the next scan.
                continue

    def update(self, inventory, data):
        if self.invalid:
            raise ValueError("模型组合配置不可读，请先修复本机 adapters.json")
        items = dict(self.items)
        if isinstance(data, dict) and set(data) == {"remove_id"}:
            key = data["remove_id"]
            if not isinstance(key, str) or key not in items:
                raise ValueError("未找到此组合")
            del items[key]
        else:
            recipe = recipe_for(data)
            key = combine(inventory, recipe)["id"]
            items[key] = recipe
            if len(items) > 128:
                raise ValueError("最多保存 128 个组合")
        self.file.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=self.file.parent, delete=False) as f:
            tmp = Path(f.name)
        try:
            tmp.write_text(json.dumps(list(items.values())), encoding="utf-8")
            os.replace(tmp, self.file)
        finally:
            tmp.unlink(missing_ok=True)
        self.items = items
        return key


def _weights(model):
    if model.get("adapters"):
        for path, item in zip(model["adapter_paths"], model["adapters"], strict=True):
            yield Path(path), item["adapter_scale"]
    elif model.get("adapter_id"):
        yield Path(model["adapter_path"]), model["adapter_scale"]


def adapter_identity(model):
    files = []
    try:
        for path, scale in _weights(model):
            stat = path.stat()
            files.append((path, stat.st_mtime_ns, stat.st_size, scale))
    except OSError as exc:
        raise ValueError("LoRA 文件不可用，请重新扫描本机模型") from exc
    return tuple(files) or None


def apply_adapter(pipe, model):
    for path, scale in _weights(model):
        _apply_one(pipe, model["kind"], path, scale)


def _apply_one(pipe, kind, path, strength):
    """Merge B @ A into this freshly loaded, unpublished UNet. No disk writes."""
    import torch
    from safetensors import safe_open

    try:
        family, pairs = inspect_weights(path)
        if family != ("SDXL" if kind == "SDXL" else "SD"):
            raise ValueError()
        layers = dict(pipe.unet.named_modules())
        with safe_open(str(path), framework="pt", device="cpu") as weights, torch.no_grad():
            for name, pair in pairs.items():
                layer = layers[name]
                if not isinstance(layer, torch.nn.Linear):
                    raise ValueError()
                weight = layer.weight
                a, b = (weights.get_tensor(pair[k][0]) for k in ("A", "B"))
                if tuple(weight.shape) != (b.shape[0], a.shape[1]):
                    raise ValueError()
                delta = b.to(weight.device, torch.float32) @ a.to(weight.device, torch.float32)
                scale = strength
                if "alpha" in pair:
                    alpha = weights.get_tensor(pair["alpha"][0]).item()
                    if not math.isfinite(alpha) or alpha <= 0:
                        raise ValueError()
                    scale *= alpha/a.shape[0]
                weight.add_(delta, alpha=scale)
                if not torch.isfinite(weight).all():
                    raise ValueError()
    except torch.cuda.OutOfMemoryError:
        raise
    except Exception as exc:
        raise ValueError("LoRA 加载失败，请核对注意力层、张量尺寸和底模版本") from exc
