"""Offline SD 1.x LDM safetensors with a local tokenizer and safety configuration."""
import json
from pathlib import Path

_UNET = "model.diffusion_model."
_CLIP = "cond_stage_model.transformer.text_model."
_VAE = "first_stage_model."
_PROJECTION = _UNET + "time_embed.cond_proj.weight"
_MARKERS = {
    _UNET + "input_blocks.0.0.weight": [320, 4, 3, 3],
    _UNET + "input_blocks.1.1.transformer_blocks.0.attn2.to_k.weight": [320, 768],
    _UNET + "out.2.weight": [4, 320, 3, 3],
    _CLIP + "embeddings.token_embedding.weight": [49408, 768],
    _CLIP + "final_layer_norm.weight": [768],
    _VAE + "encoder.conv_in.weight": [128, 3, 3, 3],
    _VAE + "decoder.conv_out.weight": [3, 128, 3, 3],
}


def _identify(path):
    import catalog
    if (path.suffix.lower() != ".safetensors" or path.stat().st_size > 8 * 1024**3
            or not catalog._weight_file(path, expected=set(_MARKERS))):
        return None
    with path.open("rb") as stream:
        size = int.from_bytes(stream.read(8), "little")
        if not 0 < size <= catalog._MAX_HEADER:
            return None
        header = json.loads(stream.read(size))
    if any(header[key]["shape"] != shape for key, shape in _MARKERS.items()):
        return None
    # Minimum SD 1.x component counts. Validate exact keys and shapes at load.
    for prefix, minimum in ((_UNET, 686), (_VAE, 248), (_CLIP, 196)):
        tensors = [v for k, v in header.items() if k.startswith(prefix) and not k.endswith("position_ids")]
        if len(tensors) < minimum or any(t["dtype"] not in ("F16", "BF16", "F32") for t in tensors):
            return None
    if _PROJECTION in header:
        return "LCM" if header[_PROJECTION]["shape"] == [320, 256] else None
    return "SD"


def _compatible(path):
    import catalog
    config = catalog._json(path / "unet" / "config.json")
    return (config.get("cross_attention_dim") == 768 and config.get("in_channels") == 4
            and config.get("block_out_channels") == [320, 640, 1280, 1280]
            and (path / "tokenizer" / "vocab.json").is_file()
            and (path / "tokenizer" / "merges.txt").is_file())


def decorate(entries):
    """Bind offline dependencies deterministically. Never expose config_path in public models."""
    configs = [m for m in entries if m["ready"] and m["kind"] in ("LCM", "SD")
               and _compatible(Path(m["path"]))]
    for item in entries:
        # Some complete checkpoints contain "bakedVAE" in the filename.
        if item["kind"] not in ("Checkpoint", "VAE"):
            continue
        try:
            family = _identify(Path(item["path"]))
        except (OSError, ValueError, RecursionError, KeyError, TypeError):
            continue
        if not family:
            continue
        if not configs:
            item["reason"] = "请添加完整的 SD 1.x 或 LCM 本地目录以提供分词器和配置"
            continue
        source = min(configs, key=lambda m: (m["kind"] != family, m["id"]))
        item.update(kind=family, config_path=source["path"], ready=True, reason="")


def load(path, config_path, dtype):
    """All learned generation tensors must come from the file, never the config donor."""
    import catalog
    family = _identify(path)
    kind, reason = catalog._pipeline(config_path)
    if not family or reason or kind not in ("SD", "LCM") or not _compatible(config_path):
        raise ValueError("单文件权重或本地配置已变更，请重新扫描")
    import torch
    from diffusers import (AutoencoderKL, DDIMScheduler, LCMScheduler, LatentConsistencyModelPipeline,
                           StableDiffusionPipeline, UNet2DConditionModel)
    from diffusers.loaders.single_file_utils import (
        convert_ldm_clip_checkpoint, convert_ldm_unet_checkpoint, convert_ldm_vae_checkpoint,
    )
    from diffusers.pipelines.stable_diffusion.safety_checker import StableDiffusionSafetyChecker
    from safetensors.torch import load_file
    from transformers import CLIPImageProcessor, CLIPTextConfig, CLIPTextModel, CLIPTokenizer

    unet_cfg = catalog._json(config_path / "unet" / "config.json")
    unet_cfg["time_cond_proj_dim"] = 256 if family == "LCM" else None
    vae_cfg = catalog._json(config_path / "vae" / "config.json")
    text_cfg = catalog._json(config_path / "text_encoder" / "config.json")
    with torch.device("meta"):
        unet = UNet2DConditionModel.from_config(unet_cfg)
        vae = AutoencoderKL.from_config(vae_cfg)
    # CLIP also initializes non-persistent position buffers on the CPU.
    text_encoder = CLIPTextModel(CLIPTextConfig.from_dict(text_cfg))
    state = load_file(str(path), device="cpu")
    weights = convert_ldm_unet_checkpoint(state, unet_cfg)
    if family == "LCM":
        weights["time_embedding.cond_proj.weight"] = state[_PROJECTION]
    text_weights = convert_ldm_clip_checkpoint(state)
    text_weights.pop("text_model.embeddings.position_ids", None)
    for module, tensors in ((unet, weights), (vae, convert_ldm_vae_checkpoint(state, vae_cfg)),
                            (text_encoder, text_weights)):
        try:
            module.load_state_dict(tensors, strict=True, assign=True)
        except RuntimeError as exc:
            raise ValueError("单文件 SD 权重缺失或形状不匹配") from exc
        module.eval().to(dtype=dtype)

    index = catalog._json(config_path / "model_index.json")
    checker = extractor = None
    if index.get("safety_checker") not in (None, [None, None]):
        folder = config_path / "safety_checker"
        variant = "fp16" if ((folder / "model.fp16.safetensors").exists()
                             and not (folder / "model.safetensors").exists()) else None
        checker = StableDiffusionSafetyChecker.from_pretrained(
            folder, use_safetensors=True, local_files_only=True, torch_dtype=dtype, variant=variant)
        extractor = CLIPImageProcessor.from_pretrained(config_path / "feature_extractor", local_files_only=True)
    tokenizer = CLIPTokenizer.from_pretrained(config_path / "tokenizer", local_files_only=True)
    if family == "LCM":
        pipeline, scheduler = LatentConsistencyModelPipeline, LCMScheduler()
    else:
        pipeline = StableDiffusionPipeline
        scheduler = DDIMScheduler(beta_start=0.00085, beta_end=0.012, beta_schedule="scaled_linear",
                                  clip_sample=False, set_alpha_to_one=False, steps_offset=1)
    return pipeline(unet=unet, vae=vae, text_encoder=text_encoder, tokenizer=tokenizer,
                    scheduler=scheduler, safety_checker=checker, feature_extractor=extractor,
                    requires_safety_checker=index.get("requires_safety_checker", True))
