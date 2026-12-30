"""Shared H3 video contract for canvas jobs and saved background runs."""
import video_engine


def options(data):
    if data.get("h3") is not True:
        raise ValueError("请选择 H3 视频模式")
    if not {"motion_bucket_id", "noise_aug_strength", "image_fit"}.isdisjoint(data):
        raise ValueError("H3 视频不支持 SVD 运动或补边参数")
    prompt = data.get("prompt")
    if (not isinstance(prompt, str) or not 1 <= len(prompt.strip()) <= 2000
            or any(c in prompt for c in "<>\0")):
        raise ValueError("H3 视频需要 1 到 2000 个字符的纯文本提示词，不能包含尖括号或空字符")
    turbo = data.get("turbo", False)
    if type(turbo) is not bool:
        raise ValueError("请选择是否启用 H3 Turbo")
    steps = data.get("steps", 8 if turbo else 20)
    if type(steps) is not int or not 1 <= steps <= 40 or (turbo and steps != 8):
        raise ValueError("H3 Turbo 固定使用 8 步，普通模式支持 1 到 40 步")
    size = data.get("video_size", "384x224")
    if size not in ("384x224", "384x384", "224x384", "640x384", "384x640", "512x512", "1280x720"):
        raise ValueError("不支持的 H3 画幅")
    frames, fps = data.get("frames", 22), data.get("fps", 24)
    if type(frames) is not int or frames not in (5, 22, 39, 56) or type(fps) is not int or fps != 24:
        raise ValueError("H3 视频支持 5、22、39、56 帧，固定 24 fps")
    result = dict(h3=True, prompt=prompt.strip(), turbo=turbo, steps=steps, video_size=size,
                  frames=frames, fps=fps)
    count = data.get("segments", 1)
    if type(count) is not int or not 1 <= count <= 4:
        raise ValueError("H3 需要 1 至 4 段")
    if count > 1:
        result["segments"] = count
    if "image_crop" in data:
        result["image_crop"] = video_engine._image_crop(data["image_crop"], "cover")
    if "end_image" in data:
        from run_spec import _image_url
        result["end_image"] = _image_url(data["end_image"])
    if "end_image_crop" in data:
        if "end_image" not in result:
            raise ValueError("请先选择尾帧图片再调整尾帧取景")
        result["end_image_crop"] = video_engine._image_crop(data["end_image_crop"], "cover", field="end_image_crop")
    return result


def validate_binding(model, data):
    if model.get("kind") == "H3-Video":
        if data.get("h3") is not True:
            raise ValueError("请重新绑定 H3 视频节点")
        if data.get("turbo") and not model.get("turbo_available"):
            raise ValueError("缺少兼容的 H3 Turbo LoRA，请关闭加速或重新扫描")
    elif not {"h3", "turbo", "end_image", "end_image_crop"}.isdisjoint(data):
        raise ValueError("当前模型不支持 H3 视频参数")
