"""Freeze an ordered set of generator inputs from a saved canvas."""
from pathlib import Path
import re

from PIL import Image, ImageOps

import projects
import h3_params
import video_engine


_IMAGE = re.compile(r"/(?:api/assets/([0-9a-f]{64})|outputs/([0-9a-f]{32}(?:\.input)?\.png))")


def _image_url(url):
    if not isinstance(url, str) or not _IMAGE.fullmatch(url):
        raise ValueError("参考图必须是本机素材或生成的图片")
    return url


def load_mask(root, output, url):
    mask = load_image(root, output, url, motion=True).convert("L")
    if not mask.getbbox():
        raise ValueError("重绘区域为空，请先绘制蒙版")
    return mask


def blend_edit(source, generated, mask):
    """Composite at output resolution. Black preserves the input, white selects new pixels."""
    base = source.convert("RGB").resize(generated.size, Image.Resampling.LANCZOS)
    alpha = mask.resize(generated.size, Image.Resampling.BILINEAR)
    return Image.composite(generated.convert("RGB"), base, alpha)


def static_image(image: Image.Image, *, motion=False) -> Image.Image:
    """Orient and flatten the first frame on white. Input copies contain pixels only."""
    # Ordinary jobs have always accepted a GIF/WebP poster. Motion comparisons
    # instead require one unambiguous still for all variants.
    if motion and getattr(image, "is_animated", False):
        raise ValueError("运动试拍需要静态首帧")
    if Image.MAX_IMAGE_PIXELS and image.width * image.height > Image.MAX_IMAGE_PIXELS:
        raise ValueError("参考图像素过多，请先缩小图片")
    source = ImageOps.exif_transpose(image)
    if "A" in source.getbands() or "transparency" in source.info:
        rgba = source.convert("RGBA")
        rgb = Image.new("RGB", rgba.size, "white")
        rgb.paste(rgba, mask=rgba.getchannel("A"))
    else:
        rgb = source.convert("RGB")
        # Pillow propagates EXIF, text and ICC data across convert and resize.
        rgb.info.clear()
    return rgb


def load_image(root: Path, output: Path, url: str, *, motion=False) -> Image.Image:
    """Use the same local pixels and 1536px long edge for every job queue."""
    asset, filename = _IMAGE.fullmatch(_image_url(url)).groups()
    try:
        base = root if asset else output
        if base.resolve(strict=True) != base.absolute():
            raise FileNotFoundError
        path = projects.asset_path(root, asset) if asset else output / filename
        if not path.is_file() or path.is_symlink() or path.resolve() != path.absolute():
            raise FileNotFoundError
        if path.suffix not in (".jpg", ".png", ".gif", ".webp"):
            raise ValueError("仅支持静态图片素材")
        with Image.open(path, formats=("JPEG", "PNG", "WEBP", "GIF")) as image:
            rgb = static_image(image, motion=motion)
            if max(rgb.size) <= 1536:
                return rgb
            scale = 1536 / max(rgb.size)
            size = tuple(max(1, int(edge * scale + .5)) for edge in rgb.size)
            return rgb.resize(size, Image.Resampling.LANCZOS)
    except (OSError, RuntimeError, SyntaxError, Image.DecompressionBombError) as exc:
        raise ValueError("无法读取本机参考图，请重新选择素材") from exc


def _integer(value, low, high, label):
    if type(value) is not int or not low <= value <= high:
        raise ValueError(f"{label}需要 {low} 到 {high} 之间的整数")
    return value


def _source_cut(still):
    """A small edit hint, separate from model settings and inference inputs."""
    frame = still.get("frameSource")
    mark = frame.get("selection") if isinstance(frame, dict) else None
    if not isinstance(mark, dict):
        return None
    key, t = frame.get("assetId"), frame.get("time")
    start, end = mark.get("start"), mark.get("end")
    if (not isinstance(key, str) or not 1 <= len(key) <= 256
            or type(mark.get("index")) is not int or type(mark.get("last")) is not int
            or not 0 <= mark["index"] == mark["last"] <= 2**53 - 1
            or any(type(value) not in (int, float) for value in (start, t, end))
            or not 0 <= start <= t < end <= 1e9 or start > 86400):
        return None
    cut = dict(assetId=key, start=start, end=end)
    origin = mark.get("originNodeId")
    if isinstance(origin, str) and 0 < len(origin) <= 256:
        cut["originNodeId"] = origin
    return cut


def _settings(gen, text, url):
    """Keep the same sparse settings as graph.js, including video defaults."""
    model = gen.get("model")
    if not isinstance(model, str) or not model.strip():
        raise ValueError("请为生成节点选择模型")
    params = dict(model_id=model, seed=_integer(gen.get("seed"), 0, 2**31-1, "随机种子"),
                  steps=_integer(gen.get("steps"), 1, 50, "推理步数"))
    if "segment_frames" in gen or (not gen.get("h3") and not {"end_image", "end_image_crop"}.isdisjoint(gen)):
        raise ValueError("视频节点参数无效")
    if gen.get("video"):
        if "h3" in gen or "turbo" in gen:
            controls = dict(gen)
            if text is not None:
                if text.get("type") != "text":
                    raise ValueError("H3 提示词需要文本节点")
                controls["prompt"] = text.get("prompt")
            if url is None:
                for key in ("image_crop", "end_image", "end_image_crop"):
                    controls.pop(key, None)
            else:
                params["url"] = url
            return dict(params, **h3_params.options(controls))
        if url is None:
            raise ValueError("图生视频需要连接一张图片")
        options = video_engine.generation_options(gen)
        defaults = dict(video_engine.motion_options({}), image_fit="cover", video_size="1024x576",
                        image_crop=dict(x=.5, y=.5, zoom=1))
        params.update({k: v for k, v in options.items() if v != defaults[k]})
        params["url"] = url
        count = _integer(gen.get("segments", 1), 1, 4, "连续生成段数")
        if count > 1:
            params["segments"] = count
        return params
    if not {"video_size", "image_crop", "image_fit", "segments", "h3", "turbo", "end_image", "end_image_crop"}.isdisjoint(gen):
        raise ValueError("图片生成节点不支持视频参数")
    prompt = text.get("prompt") if text and text.get("type") == "text" else None
    if not isinstance(prompt, str) or not 1 <= len(prompt.strip()) <= 2000:
        raise ValueError("请连接提示词节点并填写 1 到 2000 个字符")
    size = gen.get("size")
    if not isinstance(size, str) or not re.fullmatch(r"[0-9]{3,4}x[0-9]{3,4}", size):
        raise ValueError("图片尺寸格式错误")
    width, height = map(int, size.split("x"))
    if any(not 256 <= edge <= 1024 or edge % 64 for edge in (width, height)):
        raise ValueError("图片宽高须为 256 至 1024 之间的 64 倍数")
    params.update(prompt=prompt.strip(), width=width, height=height)
    if url is not None:
        strength = gen.get("strength")
        if type(strength) not in (int, float) or not .1 <= strength <= 1:
            raise ValueError("重绘强度范围为 0.1 至 1")
        params.update(url=url, strength=strength)
        if "edit_mask" in gen:
            params["edit_mask"] = projects.edit_mask(gen)
        if "extra_images" in gen:
            refs = projects.extra_images(gen)
            if url in refs:
                raise ValueError("补充参考图不能与主图重复")
            params["extra_images"] = refs
    return params


def _take_url(upstream, pin):
    versions = upstream.get("versions")
    if not isinstance(versions, list) or not versions:
        raise ValueError("上游尚无可用图片版本")
    if pin is None:
        take = versions[-1]
    else:
        matches = [v for v in versions if isinstance(v, dict) and v.get("id") == pin]
        if not isinstance(pin, str) or not pin or len(matches) != 1:
            raise ValueError("锁定的图片版本已缺失或重复")
        take = matches[0]
    if not isinstance(take, dict) or take.get("kind", "image") != "image":
        raise ValueError("上游结果不是图片")
    return _image_url(take.get("url"))


def build_steps(doc, ids) -> list[dict]:
    """Resolve live outputs by generator ID and freeze pinned or cached images."""
    if (not isinstance(ids, list) or not 1 <= len(ids) <= 64
            or any(not isinstance(k, str) or not k.strip() for k in ids) or len(set(ids)) != len(ids)):
        raise ValueError("请选择 1 到 64 个不重复的生成节点")
    if (not isinstance(doc, dict) or not isinstance(doc.get("nodes"), list)
            or not isinstance(doc.get("edges"), list) or not isinstance(doc.get("pending", {}), dict)):
        raise ValueError("项目画布格式无效")
    nodes, numbers, incoming = {}, {}, {}
    for number, node in enumerate(doc["nodes"], 1):
        if not isinstance(node, dict) or not isinstance(node.get("id"), str) or node["id"] in nodes:
            raise ValueError("画布节点编号缺失或重复")
        nodes[node["id"]] = node
        numbers[node["id"]] = number
    for edge in doc["edges"]:
        if not isinstance(edge, dict) or not isinstance(edge.get("to"), str):
            raise ValueError("画布连线格式无效")
        incoming.setdefault(edge["to"], []).append(edge)

    def inputs(node, ports):
        links = {}
        for edge in incoming.get(node["id"], ()):
            port, key = edge.get("port"), edge.get("from")
            if port not in ports or port in links or not isinstance(key, str) or key not in nodes:
                raise ValueError("输入端口无效、连线重复或缺少上游节点")
            links[port] = nodes[key]
        return links

    scheduled = set(ids)
    pending = doc.get("pending", {})
    resolved = {}
    for key in ids:
        gen = nodes.get(key)
        if not gen or gen.get("type") != "gen" or type(gen.get("video", False)) is not bool:
            raise ValueError("请选择画布上的生成节点")
        if key in pending:
            raise ValueError("生成节点仍有待处理任务")
        video = gen.get("video", False)
        links = inputs(gen, ("image",) if video and not gen.get("h3") else ("text", "image"))
        image = links.get("image")
        source = url = None
        if image and image.get("type") == "asset":
            asset = image.get("asset")
            if not isinstance(asset, dict) or asset.get("kind") != "image":
                raise ValueError("请输入有效的图片素材")
            url = _image_url(asset.get("url"))
        elif image:
            if image.get("type") != "result":
                raise ValueError("图片输入仅支持图片素材或图片生成结果")
            upstream = inputs(image, ("result",)).get("result")
            if not upstream or upstream.get("type") != "gen" or upstream.get("video", False) is not False:
                raise ValueError("图片结果缺少上游图片生成节点")
            parent, pin = upstream["id"], image.get("pinned")
            if parent == key:
                raise ValueError("生成节点不能循环引用自身")
            if pin is None and parent in pending:
                raise ValueError("上游仍有待处理任务，请先锁定一个版本")
            if pin is None and parent in scheduled:
                if parent not in resolved:
                    raise ValueError("执行顺序错误或存在循环，请先运行上游节点")
                source, url = parent, ""
            else:
                url = _take_url(upstream, pin)
        params = _settings(gen, links.get("text"), url)
        mode = ("图生视频" if image else "文生视频") if video else ("图生图" if image else "文生图")
        resolved[key] = dict(id=key, params=params, video=video, source=source,
                             count=1 if params.get("h3") else params.get("segments", 1),
                             title=f"{numbers[key]:02d} · {mode}")
        if video and image and image["type"] == "asset":
            cut = _source_cut(image)
            if cut:
                resolved[key]["sourceCut"] = cut
    return list(resolved.values())
