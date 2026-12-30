"""Single-worker H3 recovery. Only fully verified AVI parts leave the job stage."""
from contextlib import suppress
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time


_PART = re.compile(r"([0-9a-f]{40})-([0-3])-([0-9a-f]{64})\.avi")
_MAX_AGE = 7 * 86400
_MAX_JOBS = 8
_MAX_PART = 384 * 1024**2


def _identity(model, job, work):
    # CLI and weight files total tens of GiB. Fingerprint local installations
    # by file identity, size and mtime; hash the *actual* cropped inputs.
    files = dict(model["parts"], cli=model["cli"])
    if job.get("turbo"):
        files["turbo"] = model["turbo_path"]
    stamps = {}
    for key, path in files.items():
        p = Path(path).resolve(strict=True)
        s = p.stat()
        stamps[key] = (str(p), s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns)
    inputs = [hashlib.sha256(p.read_bytes()).hexdigest()
              for p in (work / "first.png", work / "last.png") if p.exists()]
    settings = {k: job.get(k) for k in ("width", "height", "fps", "segment_frames",
                "segments", "prompt", "steps", "seed", "turbo", "image_crop", "end_image_crop")}
    # Exclude volatile job IDs, GPU budget and source URLs, which may all
    # change on retry. Bump this version if the sampler or carry policy changes.
    recipe = ["h3-avi-v1", model["id"], stamps, settings, inputs]
    return hashlib.sha256(json.dumps(recipe, sort_keys=True).encode()).hexdigest()[:40]


def _verify(path, ffprobe, frames, size):
    try:
        output = subprocess.check_output([
            ffprobe, "-v", "error", "-protocol_whitelist", "file", "-f", "avi",
            "-count_frames", "-show_streams", "-of", "json", str(path)],
            timeout=45, stderr=subprocess.DEVNULL)
        video, audio = json.loads(output)["streams"]
        if (video["codec_name"] == "mjpeg" and video["avg_frame_rate"] == "24/1"
                and (video["width"], video["height"]) == size
                and int(video["nb_read_frames"]) == frames
                and audio["codec_name"] == "pcm_s16le" and audio["channels"] == 2
                and int(audio["nb_read_frames"]) > 0):
            return
    except (OSError, subprocess.SubprocessError, ValueError, TypeError, KeyError):
        pass
    raise RuntimeError("H3 视频分段校验失败，已保留之前的有效断点")


def _copy(source, stream, previous):
    if source.is_symlink() or not source.is_file() or not 0 < source.stat().st_size <= _MAX_PART:
        raise OSError("Invalid H3 part")
    digest = hashlib.sha256(previous.encode())
    with source.open("rb") as data:
        while chunk := data.read(1024**2):
            digest.update(chunk)
            stream.write(chunk)
    return digest.hexdigest()


class Checkpoints:
    """Flat, private cache. Each filename binds its entire preceding chain."""
    def __init__(self, model, job, work):
        try:
            self.key = self.previous = _identity(model, job, work)
            self.root = Path(model["h3_checkpoint_dir"])
            self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
            if self.root.is_symlink() or getattr(self.root, "is_junction", lambda: False)():
                raise OSError("Unsafe cache directory")
            self.parts = {}
            self._prune()
        except OSError:
            raise RuntimeError("无法初始化 H3 断点，请检查模型文件和资料库权限") from None

    def _prune(self):
        recent = {}
        files = []
        cutoff = time.time() - _MAX_AGE
        for path in self.root.iterdir():
            if path.is_symlink() or not path.is_file():
                continue
            if re.fullmatch(r"h3-[a-z0-9_]{8}\.tmp", path.name):
                path.unlink(missing_ok=True)
            match = _PART.fullmatch(path.name)
            if match:
                key, index, _ = match.groups()
                files.append((path, key, int(index)))
                recent[key] = max(recent.get(key, 0), path.stat().st_mtime)
        keep = sorted((k for k in recent if k != self.key), key=recent.get, reverse=True)
        expired = set(keep[_MAX_JOBS - 1:])
        for path, key, index in files:
            if key in expired or recent[key] < cutoff:
                path.unlink(missing_ok=True)
            elif key == self.key:
                self.parts.setdefault(index, []).append(path)

    def clear(self, start=0):
        # Never fail an already published job if old files are locked.
        for index in list(self.parts):
            if index >= start:
                for path in self.parts.pop(index):
                    with suppress(OSError):
                        path.unlink(missing_ok=True)

    def restore(self, work, count):
        for i in range(count):
            paths = self.parts.get(i, [])
            dest = work / f"part{i}.avi"
            if len(paths) == 1:
                try:
                    with dest.open("wb") as stream:
                        digest = _copy(paths[0], stream, self.previous)
                    if digest == _PART.fullmatch(paths[0].name)[3]:
                        self.previous = digest
                        continue
                except OSError:
                    if paths[0].exists() and 0 < paths[0].stat().st_size <= _MAX_PART:
                        raise RuntimeError("无法恢复 H3 断点，请检查本机磁盘空间与权限") from None
                dest.unlink(missing_ok=True)
            # A gap or a checksum mismatch invalidates every later carry.
            self.clear(i)
            return i
        return count

    def save(self, source, i, ffprobe, frames, size):
        _verify(source, ffprobe, frames, size)
        temp = None
        try:
            with tempfile.NamedTemporaryFile(dir=self.root, prefix="h3-", suffix=".tmp",
                                             delete=False) as stream:
                temp = Path(stream.name)
                digest = _copy(source, stream, self.previous)
                stream.flush()
                os.fsync(stream.fileno())
            target = self.root / f"{self.key}-{i}-{digest}.avi"
            temp.replace(target)
            self.parts[i] = [target]
            self.previous = digest
        except OSError:
            raise RuntimeError("无法保存 H3 断点，请检查资料库可用空间与权限") from None
        finally:
            if temp is not None:
                with suppress(OSError):
                    temp.unlink(missing_ok=True)
