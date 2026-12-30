"""Local-only FFmpeg renderer for the main edit, picture layers, captions and sound."""
import asyncio
import base64
import io
import json
import logging
import math
import os
import re
import shutil
import subprocess
import tempfile
import uuid
from pathlib import Path

from aiohttp import web
from PIL import Image

import projects
from projects import MIME, asset_path

LOG = logging.getLogger("yukii.render")
# No playlist or concat demuxers. Neither tool needs network access.
INPUT_OPTIONS = [
    "-protocol_whitelist", "file", "-format_whitelist",
    "mov,matroska,webm,mp3,wav,flac,ogg,aac,image2,png_pipe,jpeg_pipe,webp_pipe,webp,gif",
]
FLAGS = getattr(subprocess, "CREATE_NO_WINDOW", 0)
CAPTION_URI = "data:image/png;base64,"
MAX_CAPTION_BYTES = 1024 * 1024


def tools():
    paths = os.get_exec_path()
    if os.name == "nt" and "LOCALAPPDATA" in os.environ:
        # WinGet installations may post-date the launching shell's PATH.
        winget = Path(os.environ["LOCALAPPDATA"]) / "Microsoft/WinGet"
        paths.append(str(winget / "Links"))
        paths.extend(str(p) for p in (winget / "Packages").glob("Gyan.FFmpeg*/*/bin"))
    for folder in paths:
        if not os.path.isabs(folder):
            continue
        pair = tuple(shutil.which(name, path=folder) for name in ("ffmpeg", "ffprobe"))
        if all(pair):
            return pair
    raise ValueError("请将 FFmpeg 与 FFprobe 加入 PATH 后重启工作台")


def encode_video(ffmpeg, frames, dest: Path, fps):
    """Encode a short, fixed-size sequence and atomically publish an MP4."""
    width, height = frames[0].size
    if any(frame.size != (width, height) for frame in frames):
        raise ValueError("视频帧尺寸不一致")
    with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
        partial = Path(tmp) / "video.mp4"
        result = subprocess.run(
            [ffmpeg, "-nostdin", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24",
             "-s:v", f"{width}x{height}", "-framerate", str(fps), "-i", "pipe:0",
             "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-threads", "4",
             "-preset", "veryfast", "-crf", "18", "-movflags", "+faststart", str(partial)],
            input=b"".join(frame.convert("RGB").tobytes() for frame in frames),
            stderr=subprocess.PIPE, timeout=120, creationflags=FLAGS)
        if result.returncode:
            LOG.error("Video encoding failed: %s", result.stderr[-1024:].decode(errors="replace"))
            raise ValueError("视频编码失败，请检查 FFmpeg 是否支持 libx264")
        partial.replace(dest)


def _source(url, library, output):
    if not isinstance(url, str):
        raise ValueError("缺少素材地址")
    if match := re.fullmatch(r"/outputs/([a-f0-9]{32}\.(?:png|mp4))", url):
        path = output / match[1]
        if path.is_file() and not path.is_symlink():
            return path
        raise FileNotFoundError
    if match := re.fullmatch(r"/api/assets/([a-f0-9]{64})", url):
        return asset_path(library, match[1])
    raise ValueError("仅支持本机素材库或生成结果")


def _number(obj, key, low, high, default=None):
    val = obj.get(key, default)
    if type(val) not in (int, float) or not low <= val <= high:
        raise ValueError(f"{key} 须为 {low} 到 {high} 的数字")
    return round(val, 6)


def _caption_png(uri, size):
    """Decode the canvas strip and pass only freshly encoded pixels to FFmpeg."""
    if not isinstance(uri, str) or not uri.startswith(CAPTION_URI):
        raise ValueError("字幕图须为 PNG 数据")
    if len(uri) - len(CAPTION_URI) > 4 * ((MAX_CAPTION_BYTES + 2) // 3):
        raise ValueError("单张字幕图不能超过 1 MiB")
    try:
        raw = base64.b64decode(uri[len(CAPTION_URI):], validate=True)
        # Check IHDR bounds before asking a decoder to allocate pixels.
        header = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR" + b"".join(n.to_bytes(4, "big") for n in size)
        if (len(raw) > MAX_CAPTION_BYTES or not raw.startswith(header + b"\x08\x06")
                or not raw.endswith(b"\0\0\0\0IEND\xaeB\x60\x82")):
            raise ValueError
        stream = io.BytesIO(raw)
        with Image.open(stream, formats=["PNG"]) as im:
            if im.mode != "RGBA" or im.size != size or im.is_animated or "loop" in im.info:
                raise ValueError
            im.verify()
            # Pillow verifies up to IEND, sometimes leaving its four-byte
            # CRC unread. Reject concatenated payloads after the first image.
            if stream.tell() < len(raw) - 4:
                raise ValueError
        with Image.open(io.BytesIO(raw), formats=["PNG"]) as im:
            im.load()
            im.info.clear()
            output = io.BytesIO()
            im.save(output, format="PNG")
            return output.getvalue()
    except (OSError, ValueError, SyntaxError, EOFError, Image.DecompressionBombError) as exc:
        raise ValueError(f"字幕图须为 {size[0]}×{size[1]} 的静态 RGBA PNG") from exc


def _caption_track(data, w, h, fps, frames):
    cues = projects.captions(data)
    if data.get("captionsHidden"):
        cues = []
    images = data.get("captionImages", [])
    if not isinstance(images, list) or len(images) != len(cues):
        raise ValueError("字幕条目和字幕图数量须一致")
    scale = min(1, 1280 / max(w, h))
    size = max(1, int(w * scale + .5)), max(1, int(h * scale * .22 + .5))
    track = []
    for cue, uri in zip(cues, images):
        png = _caption_png(uri, size)
        # Cue times are validated milliseconds. Ceil both boundaries to make
        # [start, end) exact, including e.g. 140 ms at 50 fps.
        first, stop = (min(frames, (round(cue[key] * 1000) * fps + 999) // 1000)
                       for key in ("start", "end"))
        if first < stop:
            track.append((first, stop, cue["position"], png))
    return track


def _cutaway_frames(item, shots, fps):
    """Share adjacent boundaries, including half-frame ties after a rate change."""
    def boundary(seconds):
        frame = seconds * fps
        half = math.floor(frame) + .5
        return round(half if abs(frame - half) < 1e-8 else frame)

    end = item["at"] + item["duration"]
    adjacent = next((s["at"] for s in shots if s["id"] != item["id"] and abs(s["at"] - end) <= 1e-6), end)
    return boundary(item["at"]), boundary(adjacent)


def _plan(data, library, output):
    if not isinstance(data, dict):
        raise ValueError("需要时间线对象")
    w, h, fps = (data.get(k) for k in ("width", "height", "fps"))
    if (any(type(n) is not int or not 64 <= n <= 3840 or n % 2 for n in (w, h))
            or w * h > 3840 * 2160):
        raise ValueError("宽高须为 64–3840 的偶数，总像素不超过 4K")
    if type(fps) is not int or not 1 <= fps <= 60:
        raise ValueError("帧率须为 1–60 的整数")
    clips, audio = data.get("clips"), data.get("audio", [])
    if not isinstance(clips, list) or not 1 <= len(clips) <= 64:
        raise ValueError("需要 1–64 个视觉片段")
    if not isinstance(audio, list) or len(audio) > 16:
        raise ValueError("最多支持 16 个音频片段")
    overlaps = projects.transition_offsets(clips, audio, fps)
    records = []
    total = 0
    for i, item in enumerate(clips + audio):
        if not isinstance(item, dict):
            raise ValueError("片段格式无效")
        path = _source(item.get("url"), library, output)
        kind = item.get("kind")
        expected = MIME[path.suffix[1:]].split("/")[0]
        if kind != expected or (i < len(clips)) != (kind in ("image", "video")):
            raise ValueError("片段类型与素材或轨道不匹配")
        start = _number(item, "start", 0, 86400, 0)
        duration = _number(item, "duration", 0.05, 600)
        fades = projects.clip_fades(item)
        speed = projects.clip_speed(item)
        source_duration = duration * speed
        muted = item.get("muted", False)
        if type(muted) is not bool:
            raise ValueError("静音须为布尔值")
        if kind != "audio":
            # Snap boundaries rather than independent lengths to avoid cumulative
            # frame rounding drift against the audio overlays.
            previous_end = round(total * fps)
            start_time = total - overlaps[i]
            first = round(start_time * fps)
            total = start_time + duration
            frames = round(total * fps) - first
            if frames < 1:
                raise ValueError("视觉片段不足一帧，请增加时长或提高帧率")
            duration = frames / fps
        if i < len(clips) and data.get("mainMuted"):
            muted = True
        record = dict(path=path, kind=kind, start=start, duration=duration, muted=muted,
                      speed=speed, source_duration=source_duration, fades=fades,
                      at=_number(item, "at", 0, 600, 0), volume=_number(item, "volume", 0, 2, 1))
        if kind != "audio":
            record["first"] = first
            record["overlap"] = previous_end - first
            if overlaps[i]:
                record["transition"] = item["transition"]["type"]
        fit = projects.clip_fit(item)
        camera = projects.clip_camera(item)
        if camera:
            record["camera"] = camera
        if fit is not None:
            record["fit"] = fit
        records.append(record)
    if round(total, 6) > 600:
        raise ValueError("时间线不能超过 10 分钟")
    frames = round(total * fps)
    layers = []
    # A cutaway is a silent, full-canvas layer below annotations. Keep the
    # original main track intact, including its transitions and audio clock.
    shots = projects.cutaways(data)
    for item in shots:
        first, stop = _cutaway_frames(item, shots, fps)
        stop = min(frames, stop)
        if item.get("disabled") or first >= stop:
            continue
        path = _source(item["url"], library, output)
        if MIME[path.suffix[1:]].split("/")[0] != item["kind"]:
            raise ValueError("替换镜头类型与素材不匹配")
        layers.append(dict(item, path=path, start=item.get("start", 0), first=first, stop=stop,
                           cutaway=True, x=0, y=0, opacity=1))
    for item in projects.overlays(data):
        track = data["videoTracks"][item["track"]] if "track" in item else {}
        if track.get("hidden"):
            continue
        path = _source(item["url"], library, output)
        if MIME[path.suffix[1:]].split("/")[0] != item["kind"]:
            raise ValueError("画中画类型与素材不匹配")
        # Both boundaries round up. Absorb only the floating point noise of
        # additions like .1 + .2, so a start at 1/3s lands on frame 8 at 24fps.
        at = item["at"]
        first, stop = (min(frames, math.ceil(t * fps - 1e-9)) for t in (at, at + item["duration"]))
        if first < stop:
            layers.append(dict(item, path=path, start=item.get("start", 0), first=first, stop=stop,
                               audible=item["kind"] == "video" and not track.get("muted", True)))
    area = projects.work_area(data)
    return w, h, fps, records, len(clips), frames / fps, area, layers, _caption_track(data, w, h, fps, frames)


async def _process(args, timeout, job=None, total=None):
    proc = await asyncio.create_subprocess_exec(
        *args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
        stderr=subprocess.PIPE, creationflags=FLAGS)
    errors = None
    try:
        async with asyncio.timeout(timeout):
            if job is None:
                out, err = await proc.communicate()
            else:
                # Drain stderr concurrently, even for badly damaged media.
                errors = asyncio.create_task(proc.stderr.read())
                async for line in proc.stdout:
                    if line.startswith(b"out_time_us="):
                        ts = line.partition(b"=")[2].strip()
                        if ts.isdigit():
                            job["progress"] = min(.99, .05 + .94 * int(ts) / 1e6 / total)
                err = await errors
                out = None
                await proc.wait()
        if proc.returncode:
            LOG.warning("Media process failed: %s", err[-1024:].decode(errors="replace"))
            raise ValueError("无法处理素材，请检查媒体格式、片段入点及 FFmpeg 编码器")
        return out
    finally:
        if proc.returncode is None:
            proc.kill()
            if errors is not None:
                errors.cancel()
                await asyncio.gather(errors, return_exceptions=True)
            await proc.communicate()


def _tempo(speed):
    # Keep each pitch-preserving stage within [0.5, 2]. Large single
    # factors skip samples in FFmpeg, and factors below 0.5 are invalid.
    if speed < .5:
        return f"atempo=0.5,atempo={speed * 2:.12g}"
    if speed > 2:
        return f"atempo=2,atempo={speed / 2:.12g}"
    return f"atempo={speed:.12g}"


def _picture_fades(item, fps, offset=0):
    fade_in, fade_out = item["fades"]
    if not (fade_in or fade_out):
        return ""
    duration = item["duration"]
    # Use microseconds so partial-frame fade lengths stay precise. Shifting
    # the clock by fade_out keeps its start nonnegative on a shortened cut.
    shift = round(fade_out * 1e6) + round(offset * 1e6 / fps)
    effect = f",settb=AVTB,setpts=PTS+{shift}"
    overlap = fade_in + fade_out > duration
    cross = duration * fps * fade_in / (fade_in + fade_out) - offset
    if fade_in:
        effect += f",fade=t=in:st={fade_out:.6f}:d={max(1e-6, fade_in):.6f}"
        if overlap:
            effect += f":enable='lt(n,{cross:.9f})'"
    if fade_out:
        effect += f",fade=t=out:st={duration:.6f}:d={max(1e-6, fade_out):.6f}"
        if overlap:
            effect += f":enable='gte(n,{cross:.9f})'"
    return effect + f",settb=1/{fps},setpts=N"


def _camera_curve(keys, field, frames, offset):
    """Sum clipped per-segment ramps, matching the editor's cubic progress."""
    value = str(keys[0][field])
    if frames == 1:
        return value
    # The perspective filter's output frame counter starts at one.
    t = f"(on-1+{offset})/{frames-1}"
    for left, right in zip(keys, keys[1:]):
        delta = right[field] - left[field]
        if delta:
            span = right["t"] - left["t"]
            u = f"clip(({t}-{left['t']})/{span},0,1)"
            if "ease" in left:
                a, b = left["ease"]
                u = f"({u}*({3*a}+{u}*({3*b-6*a}+{u}*({1+3*a-3*b}))))"
            value += f"+({delta})*{u}"
    return value


def _camera_filter(keys, w, h, frames, frame_offset=0):
    """Map a subpixel source rectangle onto the output without a giant canvas.

    Perspective samples at native resolution, so even a portrait film from
    a panorama at 4x zoom never allocates the full enlarged source. Align
    pixel centres before scaling the sampled rectangle to its final aspect.
    """
    zoom = _camera_curve(keys, "zoom", frames, frame_offset)
    coords = []
    for axis, size, other, width, height in (("x", "W", "H", w, h), ("y", "H", "W", h, w)):
        pos = _camera_curve(keys, axis, frames, frame_offset)
        span = f"min({size},{other}*{width}/{height})/({zoom})"
        offset = f"({size}-{span})*({pos}-0.5/{size})"
        far = f"{size}-({size}-{span})*(1-({pos})+0.5/{size})"
        for corner in range(4):
            end = corner % 2 if axis == "x" else corner // 2
            coords.append(f"{axis}{corner}='{far if end else offset}'")
    mode = "init" if len(keys) == 1 or frames == 1 else "frame"
    return (f"format=yuv444p,perspective={':'.join(coords)}:sense=source:eval={mode},"
            f"scale={w}:{h}:flags=lanczos")


def _blur_filter(i, w, h):
    """Mirror SVD contain framing with a dim, blurred copy behind the original."""
    # Crop before scaling to bound the background even for thin panoramas.
    # Keep 4:4:4 through compositing to preserve odd widths and offsets.
    sigma = 24 * max(w, h) / 1024
    return (
        f"format=yuv444p,split[bg{i}][fg{i}];"
        f"[bg{i}]crop=w='max(1,round(min(iw,ih*{w}/{h})))':h='max(1,round(min(ih,iw*{h}/{w})))',"
        f"scale={w}:{h}:flags=lanczos,setsar=1,gblur=sigma={sigma}:steps=3,"
        "lutyuv=y='16+(val-16)*0.52':u='128+(val-128)*0.52':v='128+(val-128)*0.52'"
        f"[dim{i}];[fg{i}]scale=w='max(1,round(min({w},iw*{h}/ih)))':"
        f"h='max(1,round(min({h},ih*{w}/iw)))':flags=lanczos,setsar=1[full{i}];"
        f"[dim{i}][full{i}]overlay=(W-w)/2:(H-h)/2:format=yuv444,format=yuv420p"
    )


def _sound_gain(item):
    effect = "" if item["volume"] == 1 else f",volume={item['volume']:.6f}"
    fade_in, fade_out = (max(1, round(t * 48000)) if t else 0 for t in item["fades"])
    samples = round(item["duration"] * 48000)
    # A frame-rounded cut can be a little shorter than its requested fades.
    # At the crossing use the lesser gain, not two successive multiplications.
    if fade_in + fade_out > samples:
        up = f"n/{fade_in}" if fade_in else "1"
        down = f"({samples}-n)/{fade_out}" if fade_out else "1"
        return effect + f",aeval=exprs='val(ch)*min(1,min({up},{down}))':c=stereo"
    if fade_in:
        effect += f",afade=t=in:ss=0:ns={fade_in}"
    if fade_out:
        effect += f",afade=t=out:ss={samples-fade_out}:ns={fade_out}"
    return effect


def _layer_fit(item, w, h):
    if item.get("cutaway"):
        # The preview draws the entire shot on black before applying fades.
        # Premultiply RGB before discarding alpha so even the hidden colours
        # of transparent pixels cannot bleed into the scaled picture.
        flatten = "format=gbrap,premultiply=inplace=1," if item["kind"] == "image" else ""
        # Crop at input size before scaling to bound memory for panoramas.
        if item.get("fit", "cover") == "cover":
            fit = (f"crop=w='max(1,round(min(iw,ih*{w}/{h})))':h='max(1,round(min(ih,iw*{h}/{w})))',"
                   f"scale={w}:{h}:flags=lanczos")
        else:
            fit = (f"scale=w='max(1,round(min({w},iw*{h}/ih)))':h='max(1,round(min({h},ih*{w}/iw)))'"
                   f":flags=lanczos,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:black")
        return f"{flatten}format=yuv444p,{fit},setsar=1,format=yuva444p"
    box_w, box_h = w * item["scale"], h * item["scale"]
    return (f"scale=w='2*max(1,round(min({box_w},iw*{box_h}/ih)/2))':"
            f"h='2*max(1,round(min({box_h},ih*{box_w}/iw)/2))':flags=lanczos,"
            "setsar=1,format=yuva444p")


def _layer_track(layers, w, h, fps, index, args, filters):
    """Composite in painter's order on the final clock, below caption strips."""
    if not layers:
        return "[video]"
    filters.append(f"[video]settb=1/{fps},setpts=N,format=yuv444p[canvas0]")
    for i, item in enumerate(layers):
        first, stop = item["first"], item["stop"]
        length = stop - first
        fit = _layer_fit(item, w, h)
        offset = item.get("offset", 0)
        args += [*INPUT_OPTIONS, "-threads", "1"]
        if item["kind"] == "image":
            # Freeze animated assets at frame zero. Scale once before repeating.
            chain = f"trim=end_frame=1,{fit}"
            if length > 1:
                chain += f",loop=loop={length-1}:size=1:start=0"
        else:
            # The first visible sample can fall partway through a source frame.
            # Decode ahead of the in-point and take the latest PTS <= sample.
            # Cutaways start on a snapped frame. Even for a single PNG, keep
            # the source in-point and rate conversion identical to the movie;
            # trim after fps to avoid seeking to the wrong side of a boundary.
            start = item["start"]
            if not item.get("cutaway"):
                start += max(0, first / fps - item["at"])
            lead = min(start, 1)
            speed = item.get("speed", 1)
            limit = lead + (length + offset) * speed / fps
            args += ["-ss", f"{start-lead:.6f}", "-t", f"{limit:.6f}"]
            chain = (f"tpad=stop_mode=clone:stop=1,settb=1/{fps*1000000},"
                     f"setpts=(PTS-round({lead:.12f}/TB))/{speed},fps={fps}:start_time=0:round=up:eof_action=pass,"
                     f"tpad=stop_mode=clone:stop={length+offset},"
                     f"trim=start_frame={offset}:end_frame={length+offset},{fit}")
        args += ["-i", str(item["path"])]
        chain += f",settb=1/{fps},setpts=N+{first}"
        # Multiply native alpha rather than replacing it. Only the alpha plane
        # needs per-pixel evaluation when a fade crosses a fractional frame.
        opacity = item["opacity"]
        if item.get("fadeIn") or item.get("fadeOut"):
            elapsed = (f"((N+{offset})/{fps})" if item.get("cutaway")
                       else f"((N+{first})/{fps}-{item['at']})")
            gain = "1"
            if item.get("fadeIn"):
                gain = f"min({gain},{elapsed}/{item['fadeIn']})"
            if item.get("fadeOut"):
                gain = f"min({gain},({item['duration']}-{elapsed})/{item['fadeOut']})"
            chain += (f",split[color{i}][mask{i}];[mask{i}]alphaextract,"
                      f"geq=lum='lum(X,Y)*{opacity}*max(0,{gain})':i=nearest[alpha{i}];"
                      f"[color{i}][alpha{i}]alphamerge")
        elif opacity != 1:
            chain += f",lut=a='val*{opacity}'"
        filters.append(f"[{index+i}:v:0]{chain}[layer{i}]")
        # Park inactive layers off-canvas, using the same frame clock as captions.
        x = f"round((W-w)*{item['x']})"
        y = f"if(between(round(t*{fps}),{first},{stop-1}),round((H-h)*{item['y']}),-h)"
        filters.append(f"[canvas{i}][layer{i}]overlay=x='{x}':y='{y}':format=yuv444[canvas{i+1}]")
    filters.append(f"[canvas{len(layers)}]format=yuv420p[layered]")
    return "[layered]"


def _overlay_captions(track, w, h, fps, index, path, args, filters, video):
    # One sparse PNG stream and one blend pass, even for 64 cues at 4K.
    # The filter expressions contain only server-computed frame/pixel indices.
    args += ["-protocol_whitelist", "file", "-f", "image2pipe", "-framerate", str(fps),
             "-threads", "1", "-c:v", "png", "-i", str(path)]
    # Overlay positions on a 4:2:0 video are aligned to the chroma grid.
    height = 2 * round(h * .11)
    offsets = {"top": 0, "middle": 2 * round(h * .195), "bottom": h - height}
    # Use one clock for both position and visibility. On FFmpeg 5.1 the
    # generic 'enable' counter can skip a frame after a sparse PNG arrives.
    # With no active cue, park the entire strip just above the image.
    pts, positions = [], [str(-height)]
    for i, (first, stop, position, _) in enumerate(track):
        pts.append(f"{first}*eq(N,{i})")
        positions.append(f"{height+offsets[position]}*between(round(t*{fps}),{first},{stop-1})")
    filters.append(f"{video}settb=1/{fps},setpts=N[clock]")
    filters.append(f"[{index}:v:0]settb=1/{fps},setpts='{'+'.join(pts)}',"
                   f"scale={w}:{height}:flags=lanczos,format=yuva420p[strips]")
    filters.append(f"[clock][strips]overlay=x=0:y='{'+'.join(positions)}'[captioned]")


def _continuous_ranges(records, count, fps):
    """Keep one resampling clock across unedited cuts of the same movie.

    Restarting the fps filter at each slice changes which frames repeat when
    e.g. a 5 fps shot is split at 2.8 seconds on a 24 fps timeline. Only the
    private render plan is combined. The editable clips and history stay intact.
    """
    ranges = []
    for item in records[:count]:
        prev = ranges[-1] if ranges else None
        if (prev and item["kind"] == prev["kind"] == "video"
                and not (item.get("camera") or prev.get("camera"))
                and all(item.get(k) == prev.get(k) for k in ("path", "speed", "fit", "muted", "volume"))
                and not item.get("overlap")
                and not (prev["fades"][1] or item["fades"][0])
                and abs(prev["start"] + prev["source_duration"] - item["start"]) < .000001):
            ranges[-1] = dict(prev, duration=round((prev["duration"] + item["duration"]) * fps) / fps,
                              source_duration=prev["source_duration"] + item["source_duration"],
                              fades=(prev["fades"][0], item["fades"][1]))
        else:
            ranges.append(item)
    return ranges + records[count:], len(ranges)


def _join_visual_track(records, fps, filters):
    """Crossfade adjacent runs, then concatenate the hard cuts between runs."""
    inputs = []
    for i, item in enumerate(records):
        overlap = item["overlap"]
        outgoing = i + 1 < len(records) and records[i + 1]["overlap"]
        if not overlap and not outgoing:
            inputs.append(f"[v{i}][a{i}]")
            continue

        # xfade requires equal constant rates, time bases and full-resolution
        # planes. The fade is measured in ticks of the integer output clock.
        filters.append(f"[v{i}]format=yuv444p,settb=1/{fps},setpts=N[x{i}]")
        if not overlap:
            origin = item["first"]
            video, audio = f"[x{i}]", f"[a{i}]"
            continue

        first = item["first"]
        offset = (first - origin) / fps
        samples = round((first + overlap) * 48000 / fps) - round(first * 48000 / fps)
        # FFmpeg's 'dissolve' is a random pixel pattern; 'fade' is linear.
        # P runs from 1 down to 0. Round its product to recover integer ticks
        # before testing pixel positions, including at the leading boundary.
        transition = {
            "dissolve": "fade",
            "wipeleft": f"custom:expr='if(gte(X*{overlap},W*round(P*{overlap})),B,A)'",
            "wiperight": f"custom:expr='if(lt(X*{overlap},W*round((1-P)*{overlap})),B,A)'",
        }[item["transition"]]
        filters.append(f"{video}[x{i}]xfade=transition={transition}:duration={overlap/fps:.9f}:"
                       f"offset={offset:.9f},settb=1/{fps},setpts=N[mv{i}]")
        filters.append(f"{audio}[a{i}]acrossfade=ns={samples}:c1=tri:c2=tri[ma{i}]")
        video, audio = f"[mv{i}]", f"[ma{i}]"
        if not outgoing:
            filters.append(f"{video}format=yuv420p[cut{i}]")
            inputs.append(f"[cut{i}]{audio}")
    filters.append(f"{''.join(inputs)}concat=n={len(inputs)}:v=1:a=1[video][base]")


def _join_frame(records, index, filters):
    """Evaluate the same transition as xfade, without rendering earlier frames."""
    if len(records) == 1:
        filters.append("[v0]null[video]")
        return
    incoming = records[1]
    n = incoming["overlap"]
    k = index - incoming["first"]
    expr = {
        "dissolve": f"(A*{n-k}+B*{k})/{n}",
        "wipeleft": f"if(gte(X*{n},W*{n-k}),B,A)",
        "wiperight": f"if(lt(X*{n},W*{k}),B,A)",
    }[incoming["transition"]]
    filters.extend(("[v0]format=yuv444p[left]", "[v1]format=yuv444p[right]",
                    f"[left][right]blend=all_expr='{expr}',format=yuv420p[video]"))


async def _render(plan, job, dest, binaries, *, index=None):
    ffmpeg, ffprobe = binaries
    w, h, fps, records, count, total, area, layers, captions = plan
    args = [ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-nostats",
            "-filter_complex_threads", "2"]
    if index is None:
        args += ["-progress", "pipe:1"]
    else:
        if not 0 <= index < round(total * fps):
            raise ValueError("所选帧超出时间线范围")
        # Match the movie's resampling clock across contiguous splits. Decode
        # only the active shot (two in a transition) and visible layers.
        records, count = _continuous_ranges(records, count, fps)
        records = [r for r in records[:count] if r["first"] <= index < r["first"] + round(r["duration"] * fps)]
        count = len(records)
        layers = [dict(r, first=0, stop=1, at=r["at"] - index / fps,
                       offset=index-r["first"] if r.get("cutaway") else 0)
                  for r in layers if r["first"] <= index < r["stop"]]
        captions = [(0, 1, pos, png) for a, b, pos, png in captions if a <= index < b]
    filters, streams, overlays = [], {}, []
    # Validate every original in-point before combining contiguous ranges.
    for item in records + layers:
        path, kind = item["path"], item["kind"]
        if kind == "image":
            continue
        if path not in streams:
            raw = await _process([ffprobe, "-v", "error", *INPUT_OPTIONS,
                                  "-show_entries", "stream=codec_type:format=duration",
                                  "-of", "json", str(path)], 20)
            info = json.loads(raw)
            streams[path] = ({s["codec_type"] for s in info["streams"]},
                             float(info.get("format", {}).get("duration", "inf")))
        types, length = streams[path]
        if kind not in types or item["start"] >= length:
            raise ValueError("素材缺少所需媒体流或片段入点超出原时长")
    if index is None:
        records, count = _continuous_ranges(records, count, fps)
        # The same file may be used several times, each with its own in-point
        # and fades. Reuse the audio mixer and retain the main cut as the clock.
        sounds = [
            dict(kind="audio", path=r["path"], duration=r["duration"], source_duration=r["duration"],
                 start=r["start"], at=r["at"], muted=False, speed=1, volume=1, fades=projects.clip_fades(r))
            for r in layers if r.get("audible") and "audio" in streams[r["path"]][0]
        ]
        records = records + sounds
    has_transitions = any(item["overlap"] for item in records[:count])
    for i, item in enumerate(records):
        path, kind = item["path"], item["kind"]
        start, dur = item["start"], item["duration"]
        speed = item["speed"]
        # A selected range can begin inside a source frame, even at normal
        # speed. Keep the frame on screen at the in-point. Never read past
        # the out-point to fill an edit rounded up to the output clock.
        lead = min(start, 1) if kind == "video" else 0
        limit = lead + item["source_duration"]
        args += [*INPUT_OPTIONS, "-threads", "1"]
        if kind != "image":
            args += ["-ss", f"{start - lead:.6f}"]
        seconds = f"{dur:.6f}"
        args += ["-t", f"{limit:.6f}", "-i", str(path)]
        if i < count:
            # Freeze the first frame even for animated still formats.
            timing = f"setpts=PTS-STARTPTS,fps={fps}"
            if kind == "image":
                timing = f"trim=end_frame=1,tpad=stop_mode=clone:stop_duration={seconds},{timing}"
            else:
                # Resample on the output clock. Round up so the next source
                # frame never appears early, including at slow-motion cuts.
                timing = (f"tpad=stop_mode=clone:stop=1,settb=1/{fps * 1000000},"
                          f"setpts=(PTS-round({lead:.6f}/TB))/{speed:.12g},"
                          f"fps={fps}:start_time=0:round=up:eof_action=pass")
            camera = item.get("camera")
            frames = round(dur * fps)
            hold = f"tpad=stop_mode=clone:stop_duration={seconds},trim=end_frame={frames}"
            offset = 0
            if index is not None:
                offset = index - item["first"]
                if kind == "image":
                    timing = "trim=end_frame=1"
                else:
                    timing += f",{hold},trim=start_frame={offset}:end_frame={offset+1}"
                timing += f",settb=1/{fps},setpts=0"
                hold = "null"
            if item["fit"] == "blur":
                framing = _blur_filter(i, w, h)
                if kind == "image":
                    visual = f"{framing},{timing},{hold}"
                else:
                    visual = f"{timing},{framing},{hold}"
            elif camera:
                framing = _camera_filter(camera, w, h, frames, offset)
                if kind == "image" and len(camera) == 1:
                    # Sample a static photo once, then replicate the framed result.
                    visual = f"{framing},setsar=1,format=yuv420p,{timing},{hold}"
                else:
                    # Continue panning over a held last frame, even after EOF.
                    visual = f"{timing},{hold},{framing},setsar=1,format=yuv420p"
            else:
                if item["fit"] == "cover":
                    framing = (f"scale={w}:{h}:force_original_aspect_ratio=increase:force_divisible_by=2,"
                               f"crop={w}:{h}:(iw-ow)/2:(ih-oh)/2:exact=1")
                else:
                    framing = (f"scale={w}:{h}:force_original_aspect_ratio=decrease:force_divisible_by=2,"
                               f"pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:black")
                visual = f"{timing},{framing},setsar=1,format=yuv420p,{hold}"
            filters.append(f"[{i}:v:0]{visual}{_picture_fades(item, fps, offset)}[v{i}]")
        if index is not None:
            continue
        audible = kind != "image" and not item["muted"] and "audio" in streams[path][0]
        source = f"[{i}:a:0]aresample=48000" if audible else "anullsrc=r=48000:cl=stereo"
        if audible and (lead or speed != 1):
            # Trim in source time before stretching. A short silent tail
            # flushes atempo's window even on very short slow-motion clips.
            source += f",atrim=start={lead:.6f}:end={limit:.6f},asetpts=PTS-STARTPTS"
            if speed != 1:
                source += f",apad=pad_dur=0.1,{_tempo(speed)}"
        trim = f"duration={seconds}"
        if has_transitions and i < count:
            # Round absolute boundaries, just like acrossfade. With frame rates
            # such as 29 Hz a frame spans a fractional number of PCM samples.
            first = item["first"]
            end = first + round(dur * fps)
            trim = f"end_sample={round(end * 48000 / fps) - round(first * 48000 / fps)}"
        chain = (f"{source},aformat=sample_fmts=fltp:channel_layouts=stereo,"
                 f"apad,atrim={trim},asetpts=PTS-STARTPTS")
        if audible:
            chain += _sound_gain(item)
        if kind == "audio":
            delay = round(item["at"] * 1000)
            chain += f",adelay={delay}|{delay}"
            overlays.append(f"[a{i}]")
        filters.append(f"{chain}[a{i}]")
    if index is None:
        _join_visual_track(records[:count], fps, filters)
    else:
        _join_frame(records, index, filters)
    audio = "[base]"
    if overlays:
        filters.append(f"[base]{''.join(overlays)}amix=inputs={1+len(overlays)}:"
                       "duration=first:normalize=0[mixed]")
        audio = "[mixed]"
    # File-backed graphs avoid both the Windows command line limit and
    # Linux's per-argument limit on projects with many keyframed shots.
    with tempfile.TemporaryDirectory(dir=dest.parent) as temp:
        video = _layer_track(layers, w, h, fps, len(records), args, filters)
        if captions:
            path = Path(temp) / "captions.bin"
            await asyncio.to_thread(path.write_bytes, b"".join(frame[3] for frame in captions))
            _overlay_captions(captions, w, h, fps, len(records) + len(layers), path, args, filters, video)
            video = "[captioned]"
        if area and index is None:
            # Trim the composite and final mix together. Every transition,
            # overlay and effect is still evaluated at its original time.
            first, end = area["first"], area["end"]
            total = (end-first) / fps
            filters.append(f"{video}trim=start_frame={first}:end_frame={end},settb=1/{fps},setpts=N[region]")
            filters.append(f"{audio}atrim=start_sample={round(first*48000/fps)}:"
                           f"end_sample={round(end*48000/fps)},asetpts=PTS-STARTPTS[sound]")
            video, audio = "[region]", "[sound]"
        graph = ";\n".join(filters)
        if len(graph) > 24000 or (os.name == "nt" and len(subprocess.list2cmdline(args)) + len(graph) > 30000):
            script = Path(temp) / "filters.txt"
            script.write_text(graph, encoding="ascii")
            # Bookworm's FFmpeg requires the legacy option. Newer builds
            # can remove it, so check the actual binary for large graphs.
            options = await _process([ffmpeg, "-hide_banner", "-h", "long"], 10)
            option = "-filter_complex_script" if b"-filter_complex_script " in options else "-/filter_complex"
            args += [option, str(script)]
        else:
            args += ["-filter_complex", graph]
        if index is not None:
            args += ["-map", video, "-frames:v", "1", "-c:v", "png", "-threads", "1",
                     "-pix_fmt", "rgb24", "-f", "image2pipe", "pipe:1"]
            png = await _process(args, 120)
            if not png.startswith(b"\x89PNG\r\n\x1a\n"):
                raise ValueError("无法提取所选帧")
            return png
        partial = Path(temp) / "render.mp4"
        args += ["-map", video, "-map", audio,
                 "-r", str(fps), "-t", f"{total:.6f}", "-c:v", "libx264", "-preset", "veryfast",
                 "-crf", "19", "-threads", "4", "-c:a", "aac", "-b:a", "192k",
                 "-movflags", "+faststart", str(partial)]
        await _process(args, 3600, job, total)
        partial.replace(dest)


def install(app, library: Path, output: Path):
    app[projects.OUTPUT] = output
    folder = output / "exports"
    folder.mkdir(parents=True, exist_ok=True)
    jobs = {}
    active = {}
    queue = asyncio.Queue(maxsize=3)
    planning = asyncio.Semaphore(2)
    frame_slot = asyncio.Semaphore(1)

    async def work():
        while True:
            job, plan, binaries, project, sequence = await queue.get()
            key = job["id"]
            job.update(status="running", progress=.01)
            try:
                await _render(plan, job, folder / f"{key}.mp4", binaries)
                url = f"/exports/{key}.mp4"
                if project is not None:
                    try:
                        await asyncio.to_thread(projects.record_export, library, project, output, url, sequence)
                    except (ValueError, OSError, RecursionError):
                        LOG.warning("Could not persist export %s", key, exc_info=True)
                        job["warning"] = "成片已生成，但独立导出记录保存失败，请及时下载"
                job.update(status="done", progress=1, url=url)
            except ValueError as exc:
                job.update(status="error", error=str(exc))
            except Exception:
                LOG.exception("Export failed")
                job.update(status="error", error="导出失败，请检查 FFmpeg 和可用磁盘空间")
            finally:
                plan = None  # Drop transient caption pixels while the worker is idle.
                active.pop(key, None)
                queue.task_done()

    async def lifetime(app):
        worker = asyncio.create_task(work())
        yield
        worker.cancel()
        await asyncio.gather(worker, return_exceptions=True)

    def fail(error, status=400):
        return web.json_response({"error": error}, status=status)

    async def frame(request):
        values = request.query.getall("index", [])
        if len(values) != 1 or not re.fullmatch(r"[0-9]{1,5}", values[0]):
            return fail("请指定从 0 开始的帧编号")
        if frame_slot.locked():
            return fail("正在提取其他帧，请稍后重试", 429)
        async with frame_slot:
            return await submit(request, index=int(values[0]))

    async def extract(request, project, plan, binaries, index):
        key = uuid.uuid4().hex
        if project:
            active[key] = project
        task = asyncio.create_task(_render(plan, None, folder / "frame.png", binaries, index=index))
        try:
            # aiohttp's default handler can outlive a disconnected client.
            # Don't retain a large compositor while no one awaits its output.
            while not task.done():
                if request.transport is None or request.transport.is_closing():
                    return fail("客户端已断开", 499)
                await asyncio.wait([task], timeout=.15)
            return web.Response(body=task.result(), content_type="image/png",
                                headers={"Cache-Control": "no-store"})
        except TimeoutError:
            return fail("提取画面超时，请检查素材", 504)
        finally:
            if not task.done():
                task.cancel()
            await asyncio.gather(task, return_exceptions=True)
            active.pop(key, None)

    async def submit(request, *, index=None):
        try:
            project = request.headers.get("X-Yukii-Project")
            if project is not None:
                try:
                    await asyncio.to_thread(projects._read_raw, library, project)
                except FileNotFoundError:
                    return fail("未找到项目，请先保存", 404)
            data = await request.json()
            if not isinstance(data, dict):
                return fail("需要时间线对象")
            sequence = {k: v for k, v in data.items() if k != "captionImages"}
            if project is not None:
                projects.check_sequence(sequence)
            async with planning:
                if index is None and queue.full():
                    return fail("导出队列已满", 429)
                plan = await asyncio.to_thread(_plan, data, library, output)
            binaries = tools()
            if index is not None:
                return await extract(request, project, plan, binaries, index)
        except web.HTTPRequestEntityTooLarge:
            return fail("导出参数过大", 413)
        except (ValueError, RecursionError) as exc:
            return fail(str(exc))
        except OSError:
            return fail("素材不存在或不可用", 404)
        if queue.full():
            return fail("导出队列已满", 429)
        if len(jobs) >= 100:
            jobs.pop(next(iter(jobs)))
        key = uuid.uuid4().hex
        job = dict(id=key, status="queued", progress=0, url=None, error=None)
        jobs[key] = job
        queue.put_nowait((job, plan, binaries, project, sequence if project else None))
        if project:
            active[key] = project
        return web.json_response(job, status=202)

    @projects._errors
    async def history(request):
        project = request.match_info["id"]
        # A job may finish while reading the sidecar in a worker thread. The
        # caller should poll once more if either side of the read was busy.
        before = sum(value == project for value in active.values())
        record = await asyncio.to_thread(projects._read, library, project, output)
        after = sum(value == project for value in active.values())
        return web.json_response({"exports": record["document"].get("exports", []),
                                  "active": max(before, after)})

    async def status(request):
        job = jobs.get(request.match_info["id"])
        return web.json_response(job) if job else fail("导出任务不存在", 404)

    async def download(request):
        key = request.match_info["id"]
        if re.fullmatch("[a-f0-9]{32}", key):
            path = folder / f"{key}.mp4"
            if path.is_file() and not path.is_symlink():
                return web.FileResponse(path)
        return fail("导出文件不存在", 404)

    app.cleanup_ctx.append(lifetime)
    app.add_routes([web.post("/api/frames", frame), web.post("/api/exports", submit), web.get("/api/exports/{id}", status),
                    web.get("/api/projects/{id}/exports", history),
                    web.get("/exports/{id}.mp4", download)])
