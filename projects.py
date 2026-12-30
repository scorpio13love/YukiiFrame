"""Versioned projects, named snapshots and content-addressed input files."""
import asyncio
import hashlib
import json
import os
import re
import stat
import tempfile
import threading
import time
import uuid
from functools import wraps
from pathlib import Path
from urllib.parse import unquote

from aiohttp import web
from PIL import Image

from video_engine import generation_options
import h3_params

MAX_ASSET = 1024 ** 3
MIME = {
    "jpg": "image/jpeg", "png": "image/png", "webp": "image/webp", "gif": "image/gif",
    "mp4": "video/mp4", "mov": "video/quicktime", "webm": "video/webm", "mkv": "video/x-matroska",
    "wav": "audio/wav", "mp3": "audio/mpeg", "m4a": "audio/mp4", "flac": "audio/flac",
    "ogg": "audio/ogg", "aac": "audio/aac", "weba": "audio/webm",
}
_WRITE_LOCK = threading.Lock()
OUTPUT = web.AppKey("yukii.project_output", Path)
MAX_HISTORY = 20
# Allow 64 fully keyframed shots plus long media names and editable captions.
MAX_SEQUENCE = 256 * 1024
MAX_PROJECT = 8 * 1024 ** 2
_EXPORT_URL = re.compile(r"/exports/([a-f0-9]{32}\.mp4)")
_MEDIA_URL = re.compile(r"/(?:api/assets/[a-f0-9]{64}|outputs/[a-f0-9]{32}\.(?:png|mp4))")


def _directory(root, name):
    base = root.resolve()
    directory = base / name
    if directory.resolve().parent != base or directory.resolve() != directory:
        raise FileNotFoundError
    return directory


def asset_path(root: Path, asset_id: str) -> Path:
    if not isinstance(asset_id, str) or not re.fullmatch("[0-9a-f]{64}", asset_id):
        raise FileNotFoundError
    directory = _directory(root, "assets")
    for suffix in MIME:
        candidate = directory / f"{asset_id}.{suffix}"
        if candidate.is_file() and not candidate.is_symlink():
            return candidate
    raise FileNotFoundError


def _project_path(root, key):
    if not re.fullmatch("[0-9a-f]{32}", key):
        raise FileNotFoundError
    path = _directory(root, "projects") / f"{key}.json"
    if path.is_symlink():
        raise FileNotFoundError
    return path


def _read_raw(root, key):
    record = json.loads(_project_path(root, key).read_text(encoding="utf-8"))
    if (not isinstance(record, dict) or record.get("id") != key
            or not isinstance(record.get("document"), dict)):
        raise ValueError
    return record


def _size(obj):
    return len(json.dumps(obj, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode())


def clip_fit(item):
    """Validate one editor-facing framing option across rendering and persistence."""
    if item.get("kind") == "audio":
        if "fit" in item:
            raise ValueError("音频片段不支持画面适配")
        return None
    fit = item.get("fit", "contain")
    if fit not in ("contain", "cover", "blur"):
        raise ValueError("画面适配仅支持 contain、cover 或 blur")
    if fit == "blur" and (item.get("kind") not in ("image", "video") or "camera" in item):
        raise ValueError("模糊补边只支持未设置镜头构图的图片和视频")
    return fit


def clip_camera(item) -> list[dict] | None:
    """Return normalized keyframes exactly as edited, without resampling or rounding."""
    if not isinstance(item, dict):
        raise ValueError("片段格式无效")
    if "camera" not in item:
        return None
    if item.get("kind") not in ("image", "video") or item.get("fit") != "cover":
        raise ValueError("镜头构图只支持填充画面的图片和视频")
    frames = item["camera"]
    if not isinstance(frames, list) or not 1 <= len(frames) <= 8:
        raise ValueError("镜头构图需要 1 至 8 个关键帧")
    previous = -1
    for frame in frames:
        if not isinstance(frame, dict) or frame.keys() - {"ease"} != {"t", "x", "y", "zoom"}:
            raise ValueError("构图关键帧字段缺失或包含未知字段")
        if "ease" in frame:
            ease = frame["ease"]
            if (frame is frames[-1] or not isinstance(ease, list) or len(ease) != 2
                    or any(type(v) not in (float, int) for v in ease) or not 0 <= ease[0] <= ease[1] <= 1):
                raise ValueError("运镜曲线需要两个从小到大排列的 0 至 1 控制点，末帧不能设置曲线")
        for key, low, high in (("t", 0, 1), ("x", 0, 1), ("y", 0, 1), ("zoom", 1, 4)):
            value = frame[key]
            if type(value) not in (int, float) or not low <= value <= high:
                raise ValueError(f"构图关键帧 {key} 须为 {low} 至 {high} 的有限数值")
        if frame["t"] <= previous:
            raise ValueError("构图关键帧时间须严格递增")
        previous = frame["t"]
    if frames[0]["t"] != 0 or (len(frames) > 1 and frames[-1]["t"] != 1):
        raise ValueError("首个构图关键帧时间须为 0，多帧时末帧时间须为 1")
    return frames


def clip_speed(item):
    """Source seconds consumed per second of edited video or audio."""
    if item.get("kind") not in ("video", "audio") and "speed" in item:
        raise ValueError("仅视频和音频片段支持变速")
    speed = item.get("speed", 1)
    if type(speed) not in (int, float) or not .25 <= speed <= 4:
        raise ValueError("播放速度须为 0.25 到 4 之间的数字")
    return float(speed)


def clip_fades(item):
    """Fade lengths use edited seconds, independent of source playback speed."""
    if item.get("kind") == "video":
        gain = item.get("volume", 1)
        if type(gain) not in (int, float) or not 0 <= gain <= 1:
            raise ValueError("视频原声音量须在 0 至 1 之间")
    start, end = item.get("fadeIn", 0), item.get("fadeOut", 0)
    if any(type(v) not in (int, float) or not 0 <= v <= 600 for v in (start, end)):
        raise ValueError("淡入和淡出须为非负秒数")
    duration = item.get("duration")
    if (type(duration) not in (int, float) or not .05 <= duration <= 600
            or start + end > duration + 1e-9):
        raise ValueError("淡入与淡出的总时长不能超过片段时长")
    return float(start), float(end)


def transition_offsets(clips, audio, fps) -> list[float]:
    """Validate incoming overlaps on the same cumulative frame grid as the renderer."""
    def has_transition(track):
        return isinstance(track, list) and any(isinstance(c, dict) and "transition" in c for c in track)

    if has_transition(audio):
        raise ValueError("音频轨不支持画面转场")
    if not has_transition(clips):
        # Legacy drafts may have no frame rate or only partial clip data.
        return [0.0] * len(clips) if isinstance(clips, list) else []
    if type(fps) is not int or not 1 <= fps <= 60:
        raise ValueError("转场需要 1–60 的整数帧率")
    if len(clips) > 64 or not isinstance(audio, list) or len(audio) > 16:
        raise ValueError("转场时间线轨道无效")

    offsets = [0.0] * len(clips)
    for i, clip in enumerate(clips):
        if not isinstance(clip, dict) or clip.get("kind", "image") not in ("image", "video"):
            raise ValueError("转场只支持图片或视频片段")
        if "transition" not in clip:
            continue
        if not i:
            raise ValueError("首个片段不能设置入场转场")
        transition = clip["transition"]
        if (not isinstance(transition, dict) or transition.keys() != {"type", "duration"}
                or transition["type"] not in ("dissolve", "wipeleft", "wiperight")):
            raise ValueError("转场类型或字段无效")
        overlap = transition["duration"]
        if (type(overlap) not in (int, float) or not .1 <= overlap <= 5
                or overlap != round(overlap, 6)):
            raise ValueError("转场时长须在 0.1 至 5 秒之间，最多 6 位小数")
        offsets[i] = float(overlap)

    total = 0.0
    for i, clip in enumerate(clips):
        duration = clip.get("duration")
        if type(duration) not in (int, float) or not .05 <= duration <= 600:
            raise ValueError("转场时间线的画面片段时长无效")
        incoming = offsets[i]
        outgoing = offsets[i + 1] if i + 1 < len(offsets) else 0.0
        if incoming + outgoing + .05 > duration + 1e-9:
            raise ValueError("相邻转场之间须保留至少 0.05 秒独立画面")
        start = total - incoming
        end = start + round(duration, 6)
        # The unblended interval starts at the previous clip's end and
        # ends at the next clip's start. Round endpoints, never lengths.
        previous_end = round(total * fps)
        if incoming and previous_end - round(start * fps) < 2:
            raise ValueError("转场至少需要两帧，请增加时长或提高帧率")
        if (incoming or outgoing) and round((end - outgoing) * fps) <= previous_end:
            raise ValueError("每个转场片段须保留至少一帧独立画面")
        total = end
    if round(total, 6) > 600:
        raise ValueError("时间线不能超过 10 分钟")
    return offsets


def work_area(seq) -> dict | None:
    """A half-open frame range in the untrimmed, transition-aware visual track."""
    if not isinstance(seq, dict):
        raise ValueError("时间线格式无效")
    if "workArea" not in seq:
        return None
    area = seq["workArea"]
    if (not isinstance(area, dict) or area.keys() != {"first", "end"}
            or type(area["first"]) is not int or type(area["end"]) is not int
            or not 0 <= area["first"] < area["end"]):
        raise ValueError("工作区间需要从 0 开始计数的整数帧，结束帧须大于起始帧")
    fps, clips, audio = seq.get("fps"), seq.get("clips"), seq.get("audio", [])
    if (type(fps) is not int or not 1 <= fps <= 60
            or not isinstance(clips, list) or not 1 <= len(clips) <= 64
            or not isinstance(audio, list) or len(audio) > 16):
        raise ValueError("工作区间需要有效的画面轨道和帧率")
    # Match render._plan: round each duration to microseconds, then snap
    # cumulative boundaries. Rounding individual clip frame counts can drift.
    total = 0.0
    for clip, overlap in zip(clips, transition_offsets(clips, audio, fps)):
        if not isinstance(clip, dict) or clip.get("kind", "image") not in ("image", "video"):
            raise ValueError("工作区间的画面片段无效")
        duration = clip.get("duration")
        if type(duration) not in (int, float) or not .05 <= duration <= 600:
            raise ValueError("工作区间的画面时长无效")
        start = total - overlap
        total = start + round(duration, 6)
        if round(total * fps) <= round(start * fps):
            raise ValueError("视觉片段不足一帧，请增加时长或提高帧率")
    if round(total, 6) > 600:
        raise ValueError("时间线不能超过 10 分钟")
    if area["end"] > round(total * fps):
        raise ValueError("工作区间超出画面总帧数")
    return area


def captions(seq):
    """A single timed text track. A cut may shorten the movie past the last cue."""
    if type(seq.get("captionsHidden", False)) is not bool:
        raise ValueError("字幕显示状态无效")
    cues = seq.get("captions", [])
    if not isinstance(cues, list) or len(cues) > 64:
        raise ValueError("字幕轨最多支持 64 条字幕")
    fields = {"id", "start", "end", "text", "style", "position"}
    ids = set()
    previous = 0
    for cue in cues:
        if not isinstance(cue, dict) or cue.keys() != fields:
            raise ValueError("字幕字段不完整或包含未知字段")
        key = cue["id"]
        if (not isinstance(key, str) or not key.strip() or len(key) > 64 or key in ids
                or re.search(r"[\x00-\x1f\x7f-\x9f\ud800-\udfff]", key)):
            raise ValueError("字幕编号无效或重复")
        ids.add(key)
        text = cue["text"]
        if (not isinstance(text, str) or len(text) > 100 or text.count("\n") > 1
                or any(not line.strip() for line in text.split("\n"))
                or re.search(r"[\x00-\x09\x0b-\x1f\x7f-\x9f\ud800-\udfff]", text)):
            raise ValueError("字幕最多 100 个字符、两行，每行不能为空")
        if cue["style"] not in ("plain", "box", "gold") or cue["position"] not in ("top", "middle", "bottom"):
            raise ValueError("字幕样式或位置无效")
        for seconds in (cue["start"], cue["end"]):
            if (type(seconds) not in (int, float) or not 0 <= seconds <= 600
                    or abs(seconds * 1000 - round(seconds * 1000)) > 1e-6):
                raise ValueError("字幕时间应在 0 至 600 秒之间，精确到毫秒")
        start, end = round(cue["start"] * 1000), round(cue["end"] * 1000)
        if start < previous or end - start < 50:
            raise ValueError("字幕须按时间排序且不重叠，时长至少 0.05 秒")
        previous = end
    return cues


_LAYER_FIELDS = {"id", "assetId", "originNodeId", "name", "kind", "url", "at", "start",
                 "duration", "sourceDuration", "fadeIn", "fadeOut"}


def _track_ids(seq, *names):
    return {item["id"] for name in names if isinstance(seq.get(name), list)
            for item in seq[name] if isinstance(item, dict) and isinstance(item.get("id"), str)}


def _layer_media(layer, ids, label):
    key = layer.get("id")
    if not isinstance(key, str) or not key.strip() or key in ids:
        raise ValueError(f"{label}编号无效或重复")
    ids.add(key)
    kind, url = layer.get("kind"), layer.get("url")
    if (kind not in ("image", "video") or not isinstance(url, str) or not _MEDIA_URL.fullmatch(url)
            or (url.startswith("/outputs/") and not url.endswith(".png" if kind == "image" else ".mp4"))
            or not isinstance(layer.get("name", ""), str)
            or any(layer.get(k) is not None and not isinstance(layer[k], str)
                   for k in ("assetId", "originNodeId"))):
        raise ValueError(f"{label}素材无效，请使用本地图片或视频")


def cutaways(seq) -> list[dict]:
    """Non-overlapping visual replacements on the original timeline clock."""
    if not isinstance(seq, dict):
        raise ValueError("替换镜头轨道无效")
    items = seq.get("cutaways", [])
    if not isinstance(items, list) or len(items) > 16:
        raise ValueError("替换镜头最多支持 16 个片段")
    if not items:
        return items
    fields = _LAYER_FIELDS | {"speed", "fit", "disabled"}
    ids = _track_ids(seq, "clips", "audio", "overlays", "captions")
    spans = []
    for item in items:
        if not isinstance(item, dict) or item.keys() - fields:
            raise ValueError("替换镜头包含未知字段")
        _layer_media(item, ids, "替换镜头")
        if item.get("fit", "cover") not in ("cover", "contain") or type(item.get("disabled", False)) is not bool:
            raise ValueError("替换镜头的画面适配或启用状态无效")
        at, start, duration = item.get("at"), item.get("start", 0), item.get("duration")
        # Subtracting two absolute frame times can lose a few low bits.
        if (type(at) not in (int, float) or not 0 <= at <= 600
                or type(start) not in (int, float) or not 0 <= start <= 86400
                or type(duration) not in (int, float) or not 1 / 60 - 1e-9 <= duration <= 600
                or at + duration > 600 + 1e-6):
            raise ValueError("替换镜头的时间无效，时长至少 1/60 秒且结束时间不能超过 10 分钟")
        speed = clip_speed(item)
        if item["kind"] == "image":
            if start or "sourceDuration" in item:
                raise ValueError("图片替换镜头必须从零开始且不支持源时长")
        else:
            source = item.get("sourceDuration")
            if (type(source) not in (int, float) or not 0 < source <= 1e9
                    or start + duration * speed > source + 1e-6):
                raise ValueError("替换镜头缺少有效源时长或截取范围超出视频")
        for fade in (item.get("fadeIn", 0), item.get("fadeOut", 0)):
            if type(fade) not in (int, float) or not 0 <= fade <= duration:
                raise ValueError("替换镜头的淡入、淡出须在片段时长之内")
        spans.append((at, at + duration))

    # Disabled shots still occupy their slots. Sort only a private view so
    # toggling a shot never changes the stored order or creates an overlap.
    previous = 0
    for at, end in sorted(spans):
        if at + 1e-6 < previous:
            raise ValueError("替换镜头之间不能重叠")
        previous = end
    return items


def overlays(seq) -> list[dict]:
    """Validate picture-in-picture layers in paint order, independent of the main cut."""
    if not isinstance(seq, dict):
        raise ValueError("画中画轨道无效")
    if type(seq.get("mainMuted", False)) is not bool:
        raise ValueError("主轨静音状态无效")
    tracks = seq.get("videoTracks", [])
    if not isinstance(tracks, list) or len(tracks) > 12:
        raise ValueError("最多支持 12 条叠加视频轨")
    for track in tracks:
        if (not isinstance(track, dict) or track.keys() - {"locked", "hidden", "muted", "name"}
                or not isinstance(track.get("name", ""), str) or len(track.get("name", "")) > 32
                or any(type(track.get(key, False)) is not bool for key in ("locked", "hidden", "muted"))):
            raise ValueError("视频轨信息无效")
    layers = seq.get("overlays", [])
    limit = 48 if tracks else 12
    if not isinstance(layers, list) or len(layers) > limit:
        raise ValueError(f"画中画最多支持 {limit} 个片段")
    if not layers:
        return layers
    fields = _LAYER_FIELDS | {"x", "y", "scale", "opacity"}
    if tracks:
        fields.add("track")
    last_track = -1
    spans = [[] for _ in tracks]
    ids = _track_ids(seq, "clips", "audio", "cutaways")
    for layer in layers:
        if not isinstance(layer, dict) or layer.keys() - fields:
            raise ValueError("画中画片段包含未知字段")
        _layer_media(layer, ids, "画中画")
        if tracks:
            track = layer.get("track")
            if type(track) is not int or not 0 <= track < len(tracks) or track < last_track:
                raise ValueError("画中画片段轨道或层级无效")
            last_track = track
        for field, low, high in (("x", 0, 1), ("y", 0, 1), ("scale", .08, 1), ("opacity", 0, 1),
                                 ("at", 0, 600), ("start", 0, 86400), ("duration", .05, 600)):
            value = layer.get(field, 0 if field == "start" else None)
            if type(value) not in (int, float) or not low <= value <= high:
                raise ValueError(f"画中画 {field} 须为 {low} 至 {high} 的有限数值")
        clip_fades(layer)
        start, duration = layer.get("start", 0), layer["duration"]
        if layer["at"] + duration > 600 + 1e-6:
            raise ValueError("画中画结束时间不能超过 10 分钟")
        if tracks:
            spans[last_track].append((layer["at"], layer["at"] + duration))
        if layer["kind"] == "image" and (start or "sourceDuration" in layer):
            raise ValueError("图片画中画必须从零开始且不支持源时长")
        if "sourceDuration" in layer:
            source = layer["sourceDuration"]
            if (type(source) not in (int, float) or not .05 <= source <= 1e9
                    or start + duration > source + 1e-6):
                raise ValueError("画中画视频的源时长无效或截取范围超出素材")
    for row in spans:
        end = 0
        for start, stop in sorted(row):
            if start + 1e-6 < end:
                raise ValueError("同一视频轨上的片段不能重叠")
            end = stop
    return layers


def _check_edit_group(item, track):
    if "editGroup" not in item:
        return
    key = item["editGroup"]
    if (track != "clips" or not isinstance(key, str)
            or not re.fullmatch(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", key)):
        raise ValueError("主轨片段组合编号无效")


def check_sequence(seq):
    """Additional checks for data that will be reopened by the editor."""
    if (not isinstance(seq, dict) or seq.keys() - {"width", "height", "fps", "clips", "audio",
                                                 "captions", "captionsHidden", "overlays", "workArea", "cutaways",
                                                 "videoTracks", "mainMuted"}
            or _size(seq) > MAX_SEQUENCE):
        raise ValueError(f"剪辑快照格式无效或超过 {MAX_SEQUENCE // 1024} KiB")
    captions(seq)
    overlays(seq)
    cutaways(seq)
    w, h, fps = (seq.get(k) for k in ("width", "height", "fps"))
    if (any(type(v) is not int or not 64 <= v <= 3840 or v % 2 for v in (w, h))
            or w * h > 3840 * 2160 or type(fps) is not int or not 1 <= fps <= 60):
        raise ValueError("剪辑快照尺寸或帧率无效")
    for track, limit, kinds in (("clips", 64, ("image", "video")), ("audio", 16, ("audio",))):
        items = seq.get(track, [])
        if not isinstance(items, list) or len(items) > limit or (track == "clips" and not items):
            raise ValueError("剪辑快照轨道无效")
        for item in items:
            if (not isinstance(item, dict) or not isinstance(item.get("url"), str)
                    or not _MEDIA_URL.fullmatch(item["url"]) or item.get("kind") not in kinds
                    or item.keys() - {"id", "assetId", "url", "name", "kind", "originNodeId",
                                      "start", "duration", "sourceDuration", "muted", "at", "volume", "fit",
                                      "speed", "fadeIn", "fadeOut", "transition", "camera", "editGroup"}
                    or type(item.get("muted", False)) is not bool
                    or any(not isinstance(item.get(k, ""), str) for k in ("id", "name"))
                    or any(item.get(k) is not None and not isinstance(item[k], str)
                           for k in ("assetId", "originNodeId"))):
                raise ValueError("剪辑快照素材无效")
            _check_edit_group(item, track)
            clip_fit(item)
            clip_camera(item)
            clip_speed(item)
            clip_fades(item)
            for key, low, high in (("start", 0, 86400), ("at", 0, 600), ("volume", 0, 2),
                                   ("duration", .05, 600), ("sourceDuration", .05, 1e9)):
                v = item.get(key, None if key == "duration" else low)
                if type(v) not in (float, int) or not low <= v <= high:
                    raise ValueError("剪辑快照片段参数无效")
    if work_area(seq) is None:
        transition_offsets(seq["clips"], seq.get("audio", []), fps)


def _history_path(root, key):
    if not _project_path(root, key).is_file():
        raise FileNotFoundError
    path = _directory(root, "export_history") / f"{key}.json"
    if path.is_symlink():
        raise FileNotFoundError
    return path


def _history(root, key, *, writing=False):
    try:
        path = _history_path(root, key)
        if path.stat().st_size > 8 * 1024 ** 2:
            return []
        body = json.loads(path.read_text(encoding="utf-8"))
        if (isinstance(body, dict) and body.get("project_id") == key
                and isinstance(body.get("exports"), list)):
            return _read_export_rows(body["exports"])
    except (FileNotFoundError, ValueError, RecursionError):
        # An absent or damaged sidecar must never make the project unreadable.
        pass
    except OSError:
        # Do not overwrite older records after a transient read failure.
        if writing:
            raise
    return []


def _read_export_rows(rows):
    """Older exports accepted video levels up to 2 but played them at unity."""
    rows = rows[:MAX_HISTORY]
    for row in rows:
        seq = row.get("sequence") if isinstance(row, dict) else None
        if not isinstance(seq, dict) or not isinstance(seq.get("clips"), list):
            continue
        for clip in seq["clips"]:
            if isinstance(clip, dict) and clip.get("kind") == "video":
                gain = clip.get("volume")
                if type(gain) in (int, float) and 1 < gain <= 2:
                    clip["volume"] = 1
    return rows


def _merge_exports(rows, output):
    by_url = {}
    for row in rows:
        if not isinstance(row, dict):
            continue
        url, created, sequence = (row.get(k) for k in ("url", "created", "sequence"))
        if (not isinstance(url, str) or not (match := _EXPORT_URL.fullmatch(url))
                or url in by_url or type(created) is not int or not 0 <= created < 2 ** 53):
            continue
        try:
            if output is not None:
                movie = _directory(output, "exports") / match[1]
                if movie.is_symlink() or not movie.is_file() or not movie.stat().st_size:
                    continue
            check_sequence(sequence)
        except (ValueError, OSError, RecursionError):
            continue
        by_url[url] = dict(url=url, sequence=sequence, created=created)
    return sorted(by_url.values(), key=lambda row: row["created"], reverse=True)[:MAX_HISTORY]


def _read(root, key, output=None):
    record = _read_raw(root, key)
    sidecar = _history(root, key)
    doc = record["document"]
    if not sidecar and "exports" not in doc:
        return record
    existing = doc.get("exports", [])
    doc["exports"] = []
    if isinstance(existing, list):
        sidecar.extend(_read_export_rows(existing))
    # Keep the merged document small enough for the next automatic save.
    available = MAX_PROJECT - 2048 - _size(record)
    for row in _merge_exports(sidecar, output):
        available -= _size(row) + 1
        if available < 0:
            break
        doc["exports"].append(row)
    return record


def record_export(root, key, output, url, sequence):
    """Atomically append without touching optimistic project versions or user edits."""
    with _WRITE_LOCK:
        path = _history_path(root, key)
        row = dict(url=url, sequence=sequence, created=time.time_ns() // 1_000_000)
        rows = _merge_exports([row, *_history(root, key, writing=True)], output)
        if not any(item["url"] == url for item in rows):
            raise ValueError("无法保存成片记录")
        path.parent.mkdir(exist_ok=True)
        _write_json(path, dict(project_id=key, exports=rows))


def _list(root):
    result = []
    for file in _directory(root, "projects").glob("*.json"):
        try:
            data = _read_raw(root, file.stem)
            result.append({key: data[key] for key in ("id", "title", "updated_at", "version")})
        except (OSError, ValueError, KeyError, RecursionError):
            continue
    return sorted(result, key=lambda item: item["updated_at"], reverse=True)


def _write_json(path, record):
    raw = json.dumps(record, ensure_ascii=False, allow_nan=False).encode("utf-8")
    stream = tempfile.NamedTemporaryFile(dir=path.parent, suffix=".tmp", delete=False)
    temp = Path(stream.name)
    try:
        with stream:
            stream.write(raw)
            stream.flush()
            os.fsync(stream.fileno())
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)


def _check_draft_tracks(seq):
    """Validate edited tracks without requiring a fully renderable legacy draft."""
    overlays(seq)
    cutaways(seq)
    clips, audio = seq.get("clips", []), seq.get("audio", [])
    if work_area(seq) is None:
        transition_offsets(clips, audio, seq.get("fps"))
    if isinstance(clips, list):
        for item in clips:
            if not isinstance(item, dict):
                continue
            _check_edit_group(item, "clips")
            if item.get("fit") == "blur":
                clip_fit(item)
            if "camera" in item:
                clip_camera(item)
    if isinstance(audio, list):
        for item in audio:
            if not isinstance(item, dict):
                continue
            _check_edit_group(item, "audio")
            if "camera" in item or item.get("fit") == "blur":
                raise ValueError("音频轨不支持镜头构图或模糊补边")


def check_video_settings(settings, *, draft=False):
    """A draft can be saved while the prompt and steps are being edited."""
    if "segment_frames" in settings or (settings.get("h3") is not True and
                                        not {"end_image", "end_image_crop"}.isdisjoint(settings)):
        raise ValueError("请检查视频段数与尾帧设置")
    if "h3" not in settings and "turbo" not in settings:
        generation_options(settings)
        return
    if draft:
        prompt = settings.get("prompt")
        if not isinstance(prompt, str) or len(prompt) > 2000:
            raise ValueError("H3 提示词最多 2000 个字符")
        settings = dict(settings, prompt="draft", steps=8)
    h3_params.options(settings)


def edit_mask(settings):
    url = settings.get("edit_mask")
    if not isinstance(url, str) or not re.fullmatch(r"/api/assets/[0-9a-f]{64}", url):
        raise ValueError("重绘蒙版必须是本机图片素材")
    return url


def extra_images(settings):
    """Additional P-H3 references, in sd-cli picture order after the main wire."""
    urls = settings.get("extra_images")
    if (not isinstance(urls, list) or not 1 <= len(urls) <= 3
            or any(not isinstance(url, str) or not re.fullmatch(
                r"/(?:api/assets/[0-9a-f]{64}|outputs/[0-9a-f]{32}(?:\.input)?\.png)", url)
                for url in urls) or len(set(urls)) != len(urls)):
        raise ValueError("请使用 1 至 3 张不同的本机补充参考图")
    return urls.copy()


def _check_draft_framing(document):
    """Check explicit video framing, leaving partial and older drafts alone."""
    def check(settings, video, *, draft=False):
        if not isinstance(settings, dict):
            return
        if "edit_mask" in settings:
            edit_mask(settings)
            if video:
                raise ValueError("视频节点不支持重绘蒙版")
        if "extra_images" in settings:
            extra_images(settings)
            if video and draft:
                raise ValueError("视频节点不支持补充参考图")
        if settings.get("image_fit") == "blur" or settings.get("fit") == "blur":
            raise ValueError("模糊补边仅用于时间线，生成首帧请使用 contain 或 cover")
        if not {"video_size", "image_crop", "h3", "turbo", "end_image", "end_image_crop", "segment_frames"}.isdisjoint(settings):
            if not video:
                raise ValueError("视频尺寸和首帧构图仅用于图生视频")
            check_video_settings(settings, draft=draft)

    generators = {}
    nodes = document.get("nodes")
    for node in nodes if isinstance(nodes, list) else ():
        if not isinstance(node, dict) or node.get("type") != "gen":
            continue
        video = node.get("video") is True
        if isinstance(node.get("id"), str):
            generators[node["id"]] = video
        check(node, video, draft=True)
        versions = node.get("versions")
        if isinstance(versions, list):
            for version in versions:
                if isinstance(version, dict):
                    check(version.get("params"), video and version.get("kind", "video") == "video")
    pending = document.get("pending")
    if isinstance(pending, dict):
        for key, task in pending.items():
            if isinstance(task, dict):
                # A running job outlives removal or undo of its node. Its
                # pending receipt must remain saveable for history recovery.
                check(task.get("params"), generators.get(key, True))


def _sequences(document):
    """Visit the editable cut and the full cuts stored with previous exports."""
    timeline = document.get("timeline")
    if isinstance(timeline, dict):
        yield timeline
    exports = document.get("exports")
    if isinstance(exports, list):
        for row in exports:
            seq = row.get("sequence") if isinstance(row, dict) else None
            if isinstance(seq, dict):
                yield seq


def _save(root, key, data):
    title = data.get("title")
    if not isinstance(title, str) or not 1 <= len(title.strip()) <= 150:
        raise ValueError
    if not isinstance(data.get("document"), dict):
        raise ValueError
    _check_draft_framing(data["document"])
    timeline = data["document"].get("timeline")
    if isinstance(timeline, dict):
        if "captionImages" in timeline:
            raise ValueError("项目只保存字幕文本和样式")
        captions(timeline)
    for seq in _sequences(data["document"]):
        _check_draft_tracks(seq)
    with _WRITE_LOCK:
        version = 1
        if key is not None:
            old = _read_raw(root, key)
            if type(data.get("version")) is not int or data["version"] != old["version"]:
                raise Conflict
            version = old["version"] + 1
        else:
            key = uuid.uuid4().hex
        path = _project_path(root, key)
        record = dict(id=key, title=title.strip(), version=version, updated_at=time.time(),
                      document=data["document"])
        _write_json(path, record)
        return record


class Conflict(Exception):
    pass


def _snapshot_folder(root, key):
    if not _project_path(root, key).is_file():
        raise FileNotFoundError
    return _directory(_directory(root, "snapshots"), key)


def _create_snapshot(root, key, data, output=None):
    title, version = data.get("title"), data.get("version")
    if (not isinstance(title, str) or not 1 <= len(title.strip()) <= 150
            or type(version) is not int or version < 1):
        raise ValueError
    # Read and validate under the same lock as PUT, never trust a client copy.
    with _WRITE_LOCK:
        project = _read(root, key, output)
        if project.get("version") != version:
            raise Conflict
        document = project.get("document")
        if not isinstance(document, dict):
            raise ValueError
        document.pop("pending", None)
        _check_draft_framing(document)
        for seq in _sequences(document):
            work_area(seq)
            cutaways(seq)
        info = dict(id=uuid.uuid4().hex, title=title.strip(), created_at=time.time(), version=version)
        folder = _snapshot_folder(root, key)
        folder.mkdir(exist_ok=True)
        path = folder / (info["id"] + ".json")
        if path.is_symlink() or path.exists():
            raise FileExistsError
        _write_json(path, dict(info, project_id=key, document=document))
        return info


def _read_snapshot(folder, key, sid):
    if not re.fullmatch("[0-9a-f]{32}", sid):
        raise FileNotFoundError
    path = folder / f"{sid}.json"
    if path.is_symlink() or not path.is_file():
        raise FileNotFoundError
    record = json.loads(path.read_text(encoding="utf-8"))
    if (not isinstance(record, dict) or record.get("project_id") != key
            or record.get("id") != sid):
        raise FileNotFoundError
    if (not isinstance(record.get("title"), str) or type(record.get("version")) is not int
            or type(record.get("created_at")) not in (int, float)
            or not isinstance(record.get("document"), dict)):
        raise ValueError
    for seq in _sequences(record["document"]):
        work_area(seq)
        cutaways(seq)
    return {field: record[field] for field in ("id", "title", "created_at", "version", "document")}


def _snapshots(root, key, sid):
    folder = _snapshot_folder(root, key)
    if sid is not None:
        return _read_snapshot(folder, key, sid)
    items = []
    for path in folder.glob("*.json"):
        try:
            info = _read_snapshot(folder, key, path.stem)
            del info["document"]
            items.append(info)
        except (OSError, ValueError, RecursionError):
            continue
    return {"snapshots": sorted(items, key=lambda item: item["created_at"], reverse=True)}


def _detect(path, audio):
    """Select an inert media MIME by signature, never by a supplied file extension."""
    with path.open("rb") as stream:
        head = stream.read(4096)
    if len(head) < 12:
        raise ValueError
    if head[4:8] == b"ftyp":
        if head[8:12] == b"qt  ":
            return "mov"
        if head[8:12] in (b"avif", b"heic", b"mif1"):
            raise ValueError
        return "m4a" if audio or head[8:12] == b"M4A " else "mp4"
    if head.startswith(b"\x1aE\xdf\xa3"):
        if b"matroska" in head:
            return "mkv"
        if b"webm" in head:
            return "weba" if audio else "webm"
    if head.startswith(b"RIFF") and head[8:12] == b"WAVE":
        return "wav"
    if head.startswith(b"fLaC"):
        return "flac"
    if head.startswith(b"OggS"):
        return "ogg"
    if head.startswith(b"ID3") or (head[0] == 255 and head[1] & 0xe0 == 0xe0):
        return "aac" if head[:2] in (b"\xff\xf1", b"\xff\xf9") else "mp3"
    try:
        with Image.open(path, formats=("JPEG", "PNG", "GIF", "WEBP")) as image:
            suffix = "jpg" if image.format == "JPEG" else image.format.lower()
            image.verify()
        return suffix
    except (OSError, SyntaxError, Image.DecompressionBombError) as exc:
        raise ValueError from exc


def _store(root, temp, key, audio, *, expected=None):
    suffix = _detect(temp, audio)
    if expected is not None and suffix != expected:
        raise ValueError
    with _WRITE_LOCK:
        try:
            return asset_path(root, key)
        except FileNotFoundError:
            target = _directory(root, "assets") / f"{key}.{suffix}"
            temp.replace(target)
            return target


class _AssetTooLarge(Exception):
    pass


def _export_asset(root, output, project, movie):
    if output is None or not re.fullmatch("[a-f0-9]{32}", movie):
        raise FileNotFoundError
    # A durable entry may live in the export sidecar or in an imported project.
    rows = _read(root, project, output)["document"].get("exports", [])
    if not any(row["url"] == f"/exports/{movie}.mp4" for row in rows):
        raise FileNotFoundError
    path = _directory(output, "exports") / f"{movie}.mp4"
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or not info.st_size:
        raise FileNotFoundError
    if info.st_size > MAX_ASSET:
        raise _AssetTooLarge

    # Stream a private copy: later changes to the export cannot invalidate
    # the digest or alter the asset. _store publishes it atomically by hash.
    digest = hashlib.sha256()
    with tempfile.TemporaryDirectory(dir=_directory(root, "assets")) as folder:
        temp = Path(folder) / "movie.part"
        with path.open("rb") as source, temp.open("xb") as target:
            if not os.path.samestat(info, os.fstat(source.fileno())):
                raise FileNotFoundError
            while chunk := source.read(1024 * 1024):
                if target.tell() + len(chunk) > MAX_ASSET:
                    raise _AssetTooLarge
                digest.update(chunk)
                target.write(chunk)
            if target.tell() != info.st_size:
                raise ValueError
        key = digest.hexdigest()
        saved = _store(root, temp, key, False, expected="mp4")
        if temp.exists():  # Reuse only an intact content-addressed copy.
            if saved.suffix != ".mp4" or saved.stat().st_size != info.st_size:
                raise ValueError
            with saved.open("rb") as existing:
                if hashlib.file_digest(existing, "sha256").hexdigest() != key:
                    raise ValueError
    return dict(id=key, url=f"/api/assets/{key}", kind="video", name=f"成片 · {movie[:6]}.mp4",
                size_bytes=info.st_size)


def _fail(message, status=400):
    return web.json_response({"error": message}, status=status)


def _errors(handler):
    @wraps(handler)
    async def checked(request):
        try:
            return await handler(request)
        except Conflict:
            return _fail("项目已由其他窗口更新，请重新读取后再保存", 409)
        except FileNotFoundError:
            return _fail("未找到项目、快照或素材", 404)
        except web.HTTPRequestEntityTooLarge:
            return _fail("项目文件过大，请将素材单独上传", 413)
        except (RecursionError, ValueError, TypeError):
            return _fail("项目内容无效，请检查标题和文档格式")
        except OSError:
            return _fail("本地文件读写失败", 500)
    return checked


def install(app: web.Application, root: Path):
    for subdir in ("projects", "assets", "snapshots"):
        _directory(root, subdir).mkdir(parents=True, exist_ok=True)

    @_errors
    async def projects(request):
        key = request.match_info.get("id")
        if request.method in ("GET", "HEAD"):
            if key is None:
                return web.json_response({"projects": await asyncio.to_thread(_list, root)})
            return web.json_response(await asyncio.to_thread(_read, root, key, request.app.get(OUTPUT)))
        if request.content_type != "application/json":
            return _fail("请发送 JSON", 415)
        data = await request.json()
        if not isinstance(data, dict):
            return _fail("需要项目对象")
        record = await asyncio.to_thread(_save, root, key, data)
        return web.json_response(record, status=201 if key is None else 200)

    @_errors
    async def snapshots(request):
        key = request.match_info["id"]
        if request.method in ("GET", "HEAD"):
            sid = request.match_info.get("snapshot")
            return web.json_response(await asyncio.to_thread(_snapshots, root, key, sid))
        if request.content_type != "application/json":
            return _fail("请发送 JSON", 415)
        data = await request.json()
        if not isinstance(data, dict):
            return _fail("需要快照标题和项目版本")
        info = await asyncio.to_thread(_create_snapshot, root, key, data, request.app.get(OUTPUT))
        return web.json_response(info, status=201)

    @_errors
    async def export_asset(request):
        if request.content_type != "application/json":
            return _fail("请发送 JSON", 415)
        if await request.json() != {}:
            return _fail("成片转为素材只接受空对象")
        try:
            asset = await asyncio.to_thread(_export_asset, root, request.app.get(OUTPUT),
                                            request.match_info["id"], request.match_info["movie"])
        except _AssetTooLarge:
            return _fail("单个素材不能超过 1 GiB", 413)
        except ValueError:
            return _fail("成片已损坏或不是 MP4 视频", 415)
        return web.json_response(asset)

    @_errors
    async def upload(request):
        if (request.content_length or 0) > MAX_ASSET:
            return _fail("单个素材不能超过 1 GiB", 413)
        name = unquote(request.headers.get("X-File-Name", "")).replace("\\", "/").split("/")[-1]
        name = "".join(ch for ch in name if ch.isprintable()).strip()[:255]
        digest = hashlib.sha256()
        size = 0
        directory = _directory(root, "assets")
        stream = tempfile.NamedTemporaryFile(dir=directory, suffix=".part", delete=False)
        temp = Path(stream.name)
        try:
            with stream:
                async for part in request.content.iter_chunked(1024 * 1024):
                    size += len(part)
                    if size > MAX_ASSET:
                        return _fail("单个素材不能超过 1 GiB", 413)
                    digest.update(part)
                    await asyncio.to_thread(stream.write, part)
            key = digest.hexdigest()
            try:
                path = await asyncio.to_thread(_store, root, temp, key, request.content_type.startswith("audio/"))
            except ValueError:
                return _fail("素材损坏或格式暂不支持", 415)
            return web.json_response(dict(id=key, url=f"/api/assets/{key}", name=name or path.name,
                                          kind=MIME[path.suffix[1:]].split("/")[0], size_bytes=size))
        finally:
            temp.unlink(missing_ok=True)

    @_errors
    async def media(request):
        # Looking up a missing object can stat every supported extension.
        # A slow volume must not block other requests on the event loop.
        path = await asyncio.to_thread(asset_path, root, request.match_info["id"])
        return web.FileResponse(path, headers={"Content-Type": MIME[path.suffix[1:]],
                                               "X-Content-Type-Options": "nosniff"})

    app.add_routes([
        web.get("/api/projects", projects), web.post("/api/projects", projects),
        web.get("/api/projects/{id}", projects), web.put("/api/projects/{id}", projects),
        web.get("/api/projects/{id}/snapshots", snapshots),
        web.post("/api/projects/{id}/snapshots", snapshots),
        web.get("/api/projects/{id}/snapshots/{snapshot}", snapshots),
        web.post("/api/projects/{id}/exports/{movie}/asset", export_asset),
        web.post("/api/assets", upload), web.get("/api/assets/{id}", media),
    ])
