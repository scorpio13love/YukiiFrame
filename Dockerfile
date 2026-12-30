FROM python:3.12-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PIP_NO_CACHE_DIR=1

RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg libgomp1 \
    && rm -rf /var/lib/apt/lists/* \
    && ffmpeg -version >/dev/null \
    && ffprobe -version >/dev/null

WORKDIR /app
COPY requirements.txt ./
ENV PIP_DEFAULT_TIMEOUT=120 PIP_RETRIES=6 PIP_CACHE_DIR=/pip-cache
# Keep downloads outside the image and reusable after an interrupted build.
RUN --mount=type=cache,target=/pip-cache \
    unset PIP_NO_CACHE_DIR && python -m pip install -c requirements.txt aiohttp Pillow
ARG TORCH_VARIANT=cpu
# Use the PyTorch index only for its matching pair. Resolve dependencies on PyPI.
RUN --mount=type=cache,target=/pip-cache \
    case "$TORCH_VARIANT" in editor) exit 0 ;; cpu|cu130) ;; *) echo "Expected editor, cpu or cu130" >&2; exit 2 ;; esac \
    && unset PIP_NO_CACHE_DIR && python -m pip install --no-deps --index-url "https://download.pytorch.org/whl/${TORCH_VARIANT}" torch==2.9.1 torchvision==0.24.1
RUN --mount=type=cache,target=/pip-cache \
    if [ "$TORCH_VARIANT" = editor ]; then python -m pip check; exit $?; fi \
    && unset PIP_NO_CACHE_DIR && python -m pip install -r requirements.txt \
    && python -m pip check \
    && python -c "import torch, torchvision; assert torch.version.cuda == {'cpu': None, 'cu130': '13.0'}['${TORCH_VARIANT}']"

# Docker initializes fresh named volumes from these directories and their owners.
RUN groupadd --gid 10001 yukiiframe \
    && useradd --uid 10001 --gid 10001 --no-log-init --create-home --shell /usr/sbin/nologin yukiiframe \
    && install -d /app/models /app/.local \
    && install -d -o 10001 -g 10001 -m 0750 /app/outputs /app/.local/library

COPY LICENSE adapters.py catalog.py single_file.py h3_image.py h3_params.py h3_video.py h3_checkpoint.py engine.py inference_control.py media_audit.py media_verify.py project_bundle.py projects.py providers.py render.py run_spec.py runs.py server.py templates.py video_engine.py video_info.py waveform.py ./
COPY cast.py vault.py ./
COPY web/ ./web/
ENV HOME=/home/yukiiframe HF_HUB_OFFLINE=1 HF_HUB_DISABLE_TELEMETRY=1 YUKII_RUNTIME=${TORCH_VARIANT}
USER 10001:10001
EXPOSE 7821
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
    CMD ["python", "-c", "import http.client; c=http.client.HTTPConnection('127.0.0.1',7821,timeout=3); c.request('GET','/api/health'); raise SystemExit(c.getresponse().status != 200)"]
CMD ["python", "server.py", "--container"]
