"""Local inference adapters. The studio worker owns calls and device lifetime."""
from pathlib import Path

from PIL import Image, ImageOps

import video_engine
import h3_image
import h3_video


# A model is an internal invocation descriptor. Never serialize its paths or
# provider-specific loader options into the public catalog or a job receipt.
PUBLIC_FIELDS = (
    "id", "name", "kind", "ready", "reason", "checking", "missing", "size_bytes",
    "base_id", "adapter_id", "adapter_scale", "adapter_family", "turbo_available", "vae_precision",
)


class ImageProvider:
    name = "diffusers-image"
    modes = ("txt2img", "img2img")

    def __init__(self, engine):
        self.engine = engine

    def generate(self, model, job, source, progress):
        args = {key: job[key] for key in ("prompt", "width", "height", "seed", "steps")}
        if source is not None:
            args.update(image=ImageOps.fit(source, (args["width"], args["height"]),
                                           method=Image.Resampling.LANCZOS),
                        strength=job["strength"])
        return self.engine.generate(model=model, progress=progress, **args)


class VideoProvider:
    name = "diffusers-svd"
    modes = ("img2vid",)

    def __init__(self, engine):
        self.engine = engine

    def generate(self, model, job, source, progress):
        options = video_engine.generation_options(job)
        if job.get("segments", 1) > 1:
            # The previous segment's lossless last frame is already cropped.
            options.pop("image_crop", None)
        return self.engine.generate(
            model=model, image=source, seed=job.get("segment_seed", job["seed"]),
            steps=job["steps"], progress=progress, **options)


class H3VideoProvider:
    name = "sd.cpp-h3-video"
    modes = ("img2vid", "txt2vid")

    @property
    def engine(self):
        return self

    def unload(self):
        return False  # Process exits with each job.

    def generate(self, model, job, source, progress, target):
        extra = {"end_image": model["end_source"]} if "end_source" in model else {}
        return h3_video.generate(model, job, source, progress, target, model["budget_gib"], **extra)


class Providers:
    def __init__(self, image, video):
        self.adapters = {"image": ImageProvider(image), "video": VideoProvider(video),
                         "ph3": h3_image.Provider(), "h3video": H3VideoProvider()}

    def resolve(self, model):
        # Legacy inventories omit capability on images. Explicit unknown values
        # cannot silently fall back to the image engine.
        if model.get("kind") == "P-H3" and model.get("capability") == "image":
            return self.adapters["ph3"]
        if model.get("kind") == "H3-Video" and model.get("capability") == "video":
            return self.adapters["h3video"]
        capability = model.get("capability", "image")
        return self.adapters.get(capability) if capability in ("image", "video") else None

    def public(self, model, loaded):
        provider = self.resolve(model)
        # Loose weights share the inventory's image category but are not
        # pipelines. Only a compatible combination gets a runnable provider.
        if not model["ready"] and model.get("kind") not in (None, "SD", "SDXL", "LCM", "SVD"):
            provider = None
        result = {key: model[key] for key in PUBLIC_FIELDS if key in model}
        if model.get("adapters"):
            result["adapters"] = [{k: a[k] for k in ("adapter_id", "adapter_scale")}
                                  for a in model["adapters"]]
        if model.get("config_path"):
            result["format"] = "single-file"
        if "components" in model:
            result["components"] = [
                {key: item[key] for key in ("name", "ready", "reason") if key in item}
                for item in model["components"]]
        return dict(result, capability=model.get("capability", "image"), loaded=loaded,
                    provider=provider.name if provider else None,
                    modes=list(provider.modes) if provider and model["ready"] else [])

    def mode(self, model, has_source):
        if not model["ready"]:
            raise ValueError(model.get("reason") or "模型不可用")
        provider = self.resolve(model)
        if model.get("capability") == "video":
            if not has_source and provider is not self.adapters["h3video"]:
                raise ValueError("图生视频需要一张参考图")
            mode = "img2vid" if has_source else "txt2vid"
        else:
            mode = "img2img" if has_source else "txt2img"
        if not provider or mode not in provider.modes:
            raise ValueError("模型不支持此生成方式")
        return mode

    def generate(self, model, job, source, progress, *, target=None):
        if job["mode"] != self.mode(model, source is not None):
            raise ValueError("模型与任务类型不匹配")
        active = self.resolve(model)
        for provider in self.adapters.values():
            if provider is not active:
                provider.engine.unload()
        if active is self.adapters["h3video"]:
            if target is None or not job.get("h3"):
                raise ValueError("H3 视频需要独立的输出文件")
            return active.generate(model, job, source, progress, target)
        return active.generate(model, job, source, progress)

    @staticmethod
    def resident(engine):
        identifier = getattr(engine, "loaded_id", None)
        if isinstance(identifier, str) and identifier:
            return identifier
        path = getattr(engine, "loaded_path", None)
        return path if isinstance(path, Path) else None

    def loaded(self):
        return any(self.resident(p.engine) is not None for p in self.adapters.values())

    def loaded_ids(self, models):
        # Variants can share a directory. Prefer the engine's precise identity;
        # legacy engines only expose a path, scoped to the matching provider.
        residents = {p: self.resident(p.engine) for p in self.adapters.values()}
        result = []
        for model in models:
            key = residents.get(self.resolve(model))
            if key == model["id"] or (isinstance(key, Path) and model.get("path")
                                      and not model.get("base_id") and key == Path(model["path"])):
                result.append(model["id"])
        return result

    def unload_if_loaded(self, capability):
        engine = self.adapters[capability].engine
        if self.resident(engine) is not None:
            engine.unload()

    def unload(self):
        released = False
        failure = None
        for provider in self.adapters.values():
            try:
                released = provider.engine.unload() or released
            except Exception as exc:
                failure = exc
        if failure is not None:
            raise failure
        return bool(released)
