#!/usr/bin/env python3
"""Run the offline CPU inference check from the repository root.

    python tools/smoke_inference.py

Inside an already running container, from a POSIX shell
    docker compose exec -T yukiiframe python - < tools/smoke_inference.py

Or from PowerShell
    Get-Content -Raw tools/smoke_inference.py | docker compose exec -T yukiiframe python -

The tiny pipeline has random weights. Its noise images verify execution only.
No trained models, existing projects, network access or GPU are needed.
"""

import json
import os
from pathlib import Path
import sys
import tempfile
import warnings

SIZE = 16


def require(value, message):
    if not value:
        raise RuntimeError(message)


def build_pipeline(root):
    from diffusers import AutoencoderKL, DDIMScheduler, StableDiffusionPipeline, UNet2DConditionModel
    from diffusers.utils import logging
    from transformers import CLIPTextConfig, CLIPTextModel, CLIPTokenizer

    logging.disable_progress_bar()
    vocab = {"<|startoftext|>": 0, "<|endoftext|>": 1, "a</w>": 2, "b</w>": 3}
    vocab_file, merges = root / "vocab.json", root / "merges.txt"
    vocab_file.write_text(json.dumps(vocab), encoding="utf-8")
    merges.write_text("#version: 0.2\n", encoding="utf-8")
    tokenizer = CLIPTokenizer(vocab_file=str(vocab_file), merges_file=str(merges),
                              model_max_length=8)
    require(tokenizer("a b").input_ids == [0, 2, 3, 1], "tiny tokenizer mismatch")
    encoder = CLIPTextModel(CLIPTextConfig(
        vocab_size=len(vocab), max_position_embeddings=8, hidden_size=8,
        intermediate_size=16, num_hidden_layers=1, num_attention_heads=2,
        bos_token_id=0, eos_token_id=1, pad_token_id=1,
    ))
    vae = AutoencoderKL(
        sample_size=SIZE, block_out_channels=(8, 8), norm_num_groups=4,
        down_block_types=("DownEncoderBlock2D",) * 2, up_block_types=("UpDecoderBlock2D",) * 2,
    )
    unet = UNet2DConditionModel(
        sample_size=SIZE // 2, block_out_channels=(8,), norm_num_groups=4,
        down_block_types=("CrossAttnDownBlock2D",), up_block_types=("CrossAttnUpBlock2D",),
        layers_per_block=1, cross_attention_dim=8, attention_head_dim=2,
    )
    pipeline = StableDiffusionPipeline(
        text_encoder=encoder, tokenizer=tokenizer, vae=vae, unet=unet,
        scheduler=DDIMScheduler(num_train_timesteps=20, steps_offset=1, clip_sample=False),
        safety_checker=None, feature_extractor=None, requires_safety_checker=False,
    )
    pipeline.save_pretrained(root / "tiny", safe_serialization=True)


def infer(engine, model, image=None):
    progress = []
    mode = "txt2img" if image is None else "img2img"
    result = engine.generate(
        model=model, prompt="a b" if image is None else "b a", seed=42,
        width=SIZE, height=SIZE, steps=2, progress=progress.append, image=image, strength=0.5,
    )
    require(result.mode == "RGB" and result.size == (SIZE, SIZE), f"{mode} image shape mismatch")
    require(any(lo != hi for lo, hi in result.getextrema()), f"{mode} produced constant pixels")
    require(progress and progress == sorted(progress) and progress[-1] == 1
            and any(.1 < p < 1 for p in progress), f"{mode} missing denoising progress")
    if image is not None:
        require(result.tobytes() != image.tobytes(), "img2img returned the input unchanged")
    print(f"PASS {mode} ({SIZE}x{SIZE}, RGB, CPU)", flush=True)
    return result


def run(root):
    # The device mask and offline flags must precede even indirect torch imports.
    os.environ.update(
        CUDA_VISIBLE_DEVICES="-1", HIP_VISIBLE_DEVICES="-1", OMP_NUM_THREADS="1",
        HF_HUB_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1", HF_HUB_DISABLE_PROGRESS_BARS="1",
        HF_HOME=str(root / "hf"), HF_HUB_CACHE=str(root / "hf" / "hub"),
        TORCH_HOME=str(root / "torch"), TOKENIZERS_PARALLELISM="false",
    )
    # Some optional pipeline imports decorate GPU-only functions even on CPU.
    warnings.filterwarnings("ignore", module=r"torch\.amp\.autocast_mode",
                            message="User provided device_type of 'cuda', but CUDA is not available")
    sys.dont_write_bytecode = True
    base = Path.cwd() if __file__ == "<stdin>" else Path(__file__).resolve().parents[1]
    sys.path.insert(0, str(base))
    import torch
    from catalog import scan
    from engine import Engine

    require(not torch.cuda.is_available(), "CPU isolation failed")
    torch.set_num_threads(1)
    torch.random.default_generator.manual_seed(42)
    build_pipeline(root)
    models = scan([root / "tiny"])
    require(len(models) == 1 and models[0]["ready"] and models[0]["kind"] == "SD",
            "catalog did not recognize the temporary pipeline")
    print(f"PASS catalog (random SD pipeline, {models[0]['size_bytes']} bytes)", flush=True)
    engine = Engine()
    try:
        still = infer(engine, models[0])
        infer(engine, models[0], still)
        require(not torch.cuda.is_initialized(), "unexpected CUDA context")
    finally:
        engine.unload()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="yukiiframe-inference-") as directory:
        run(Path(directory))
    print("PASS offline CPU pipeline. Untrained weights produce noise for testing only.")
