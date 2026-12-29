# 单机部署 YukiiFrame

只需要导入、剪辑和导出时可先启动剪辑版。CPU 版支持本地图片推理，SVD 图生视频需要 NVIDIA GPU 版。在同一目录使用相同 Compose 项目名时，三种版本共享项目卷。切换前请等待生成与导出结束，并确认页面显示「本机已保存」。

**服务没有登录鉴权。** Compose 只将端口发布到宿主机的 `127.0.0.1`。请在可信的单机环境中运行，避免将容器连接到不受信任的共享网络。不要将端口直接暴露给公网或局域网。远程使用请看下方的 [SSH 隧道](#ssh-隧道)。

## 准备环境

- Windows 或 macOS 可安装 [Docker Desktop](https://docs.docker.com/desktop/)，使用 Linux 容器。Linux 可安装 [Docker Engine](https://docs.docker.com/engine/install/) 和 [Compose 插件](https://docs.docker.com/compose/install/linux/)。建议使用 Engine 28.0.0 或更新版本，早期版本在同一二层网络中可能无法隔离回环端口，详见 [Docker 端口发布说明](https://docs.docker.com/engine/network/port-publishing/)。
- 在含有 `compose.yaml` 的仓库根目录运行命令。使用支持 BuildKit 的 Docker 构建。首次构建需联网获取 Python 3.12 基础镜像、Debian 软件包和 Python 依赖。CPU 和 GPU 版还会从 PyTorch 官网获取对应版本的推理库。镜像已包含 FFmpeg 和 ffprobe，宿主机无需另装 Python、Node.js 或 FFmpeg。
- 未配置模型也可剪辑。LCM DreamShaper v7 和 SVD img2vid 的示例权重分别约 5.5 GB、4.51 GB，准备方法见 [README](../README.md)。这些文件放在宿主机上，镜像与项目包均不包含权重。还要给 Docker 镜像、构建缓存、素材、生成结果和备份留出空间，GPU 构建包含额外的 CUDA 依赖。Docker Desktop 用户请同时检查虚拟机磁盘与内存配额。

```sh
docker version
docker compose version
docker system df
```

`docker version` 应显示客户端和服务端版本。若只有客户端，请先启动 Docker Desktop 或检查 Linux 上的 Docker 服务及当前用户权限。

## 启动剪辑版

```sh
docker compose -f compose.yaml -f compose.editor.yaml up -d --build
```

打开 [本机工作台](http://127.0.0.1:7821/)。此版本跳过 PyTorch、Diffusers 和 Transformers，支持画布、取帧、素材对比、项目包迁移与剪辑导出。即使挂载了完整模型，也不会执行推理。需要生成时在相同目录改用下方 CPU 或 GPU 的启动命令。

## 启动 CPU 版

默认从仓库的 `./models` 读取模型，宿主机端口为 `7821`。若采用默认值，直接运行以下命令。需要自定义时请先设置下一节的变量。

```sh
docker compose config
docker compose up -d --build
docker compose ps
```

打开 [http://127.0.0.1:7821/](http://127.0.0.1:7821/)。初次可导入一张图片，加入时间线，导出 MP4 并下载，刷新页面确认项目还在。CPU 可运行受支持的图片模型，速度和内存需求取决于模型。

## 自定义模型目录和端口

在仓库根目录新建仅本机使用的 `.env` 文件，已有文件则只更新对应两项。下例将宿主机端口改为 `17821`。

```dotenv
YUKII_MODELS_DIR=./models
YUKII_PORT=17821
```

也可填写宿主机绝对路径，Windows 上可用正斜杠并给带空格的路径加双引号。变量指向 **Docker 宿主机** 上有权读取的目录，可包含多个完整 Diffusers 管线。建议采用以下结构。

```text
models/
  LCM_Dreamshaper_v7/
    model_index.json
    ...
  stable-video-diffusion-img2vid/
    model_index.json
    ...
```

运行 `docker compose config` 核对 `source` 指向预期目录、`host_ip` 为 `127.0.0.1`。路径不存在时 Compose 可能会创建空目录。宿主机模型目录只读挂载到 `/app/models`，容器中运行的用户为 UID/GID `10001:10001`。Linux 上需要文件读取和目录遍历权限，Docker Desktop 需要允许相应目录的文件共享。服务不会自动下载权重。

更改变量后再次执行所选版本的 `up -d --build` 命令以应用挂载和端口。示例访问地址变为 `http://127.0.0.1:17821/`，容器内端口仍为 `7821`。仅在原目录添加模型时，可到工作台右上角设备面板点「重新扫描模型」。

### 桌面启动器选择资料库

同机并行运行多套库时，给每套服务分配不同的宿主机端口，并用不同的 Compose 项目名（`docker compose -p 名称`）隔离资料库和输出卷。仅改端口仍会使用原卷。先列出目标库的项目，再按需导入或打开指定帧。请把示例编号换成该库的项目编号。

```powershell
python launch.py --port 17821 --list-projects
python launch.py --port 17821 "示例.yukii.zip"
python launch.py --port 17821 --project 0123456789abcdef0123456789abcdef --frame 49
```

启动器优先用 `--port`，其次用进程环境变量 `YUKII_PORT`。Compose 的 `.env` 不会自动传给宿主机启动器。端口只接受 1 到 65535 的 ASCII 十进制数字，不带前导零。任一方式指定端口后，仅连接 `127.0.0.1` 上该端口的已有服务，失败时不会启动服务或回退。两者均未设置时，双击启动器会在 `7821` 复用或启动服务。`--list-projects` 始终只查询。

## 启动 NVIDIA GPU 版

GPU 版使用 [PyTorch 2.9.1 与 torchvision 0.24.1 的 CUDA 13.0 构建](https://pytorch.org/get-started/previous-versions/#v291)，为服务请求一张 NVIDIA GPU。宿主机驱动必须支持该 CUDA 版本，并且 Docker 要能够访问显卡。

- Windows 使用 [Docker Desktop 的 WSL 2 后端](https://docs.docker.com/desktop/features/gpu/)，更新 WSL 和支持 WSL 的 NVIDIA 驱动。
- Linux 按 [NVIDIA Container Toolkit 安装说明](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html) 配置 Docker 运行时。
- macOS 上请使用 CPU 版。

在宿主机先用 `nvidia-smi` 检查驱动，再执行以下命令。若已启动 CPU 版，先等生成与导出任务结束，并确认页面显示「本机已保存」。

```sh
docker compose -f compose.yaml -f compose.gpu.yaml config
docker compose -f compose.yaml -f compose.gpu.yaml up -d --build
docker compose exec yukiiframe python -c "import torch; print(torch.version.cuda, torch.cuda.is_available())"
```

预期输出为 `13.0 True`。若返回 `False`，检查驱动、运行时及 [GPU 设备预约配置](https://docs.docker.com/compose/how-tos/gpu-support/)。CUDA 可用仍需足够的空闲显存和系统内存。切回 CPU 版时在同一目录重新执行 `docker compose up -d --build`。

视频任务默认在加载模型前检查显卡负载。可用以下命令在 GPU 容器中检查同一组指标。

```sh
docker compose -f compose.yaml -f compose.gpu.yaml exec yukiiframe nvidia-smi --query-gpu=name,memory.total,memory.free,utilization.gpu --format=csv
```

工作台使用首张显卡的汇总读数。设置了 `CUDA_VISIBLE_DEVICES` 时，优先按列表中第一个数字编号或 GPU UUID 查询。多卡机器建议只向容器提供用于推理的显卡，避免 CUDA 和驱动的编号顺序差异。未提供 `nvidia-smi` 时仍可使用 CUDA 推理，但不能据此避开高负载。等待条件和取消方式见[推理监控](../README.md#监控推理和释放模型)。

## 健康检查与排障

使用浏览器打开 [健康检查地址](http://127.0.0.1:7821/api/health)，自定义端口时替换地址中的 `7821`。服务就绪时应返回 HTTP 200 和 `{"status":"ok","service":"YukiiFrame"}`。此探针仅确认 HTTP 服务可以响应，模型识别和推理需在工作台另行检查。

```sh
docker compose ps
docker compose logs --tail 100 yukiiframe
docker compose exec yukiiframe python -c "import shutil; print(shutil.which('ffmpeg'), shutil.which('ffprobe'))"
```

进一步验证可在仓库根目录运行以下命令。脚本检查运行用户、只读模型目录、两个卷的读写、H.264/AAC 编码、静态文件和 API。它还会导出 5 段各含 8 个关键帧的运镜，核对总帧数、各段首尾颜色和每帧字幕显隐，确保容器里的 FFmpeg 能读取长滤镜文件。测试使用临时文件，不创建项目或运行推理。

在 PowerShell 中执行

```powershell
Get-Content -Raw tools/smoke_container.py | docker compose exec -T yukiiframe python -
```

在 Linux 或 macOS 终端执行

```sh
docker compose exec -T yukiiframe python - < tools/smoke_container.py
```

CPU 和 GPU 版还可运行下面的离线推理自检。脚本在独立进程禁用 GPU，用临时的随机权重测试模型扫描、文生图、图生图。输出为 16 × 16 噪声图，仅验证调用链。不会读取用户模型或写入现有项目。剪辑版不含所需的推理库，跳过此项。

需要验证后台队列时，把下面命令中的 `python -` 换成 `python - --background`。这会在容器内启动隔离的临时服务，执行两步 256 × 256 CPU 推理，再重建服务核对回执去重，并通过普通任务接口改稿一次，逐像素比对前后台使用的参考图。无需额外开放端口。

```powershell
Get-Content -Raw tools/smoke_inference.py | docker compose exec -T yukiiframe python -
```

```sh
docker compose exec -T yukiiframe python - < tools/smoke_inference.py
```

下面的命令用于离线检查图生视频。它在临时目录创建随机权重的微型 SVD，使用 CPU 跑两段推理、尾帧传递和 H.264 编码，核对 7 fps 的 14 帧及 27 帧文件。再用相同种子运行，在第二段采样时暂停并恢复，确认保留第一段版本，两次生成的 RGB 尾帧一致。它不会加载个人模型，也无法验证训练模型的画质、显存占用或 GPU 性能。剪辑版可通过「取出点图」和「接已有视频」测试接点与导出。

```powershell
Get-Content -Raw tools/smoke_video.py | docker compose exec -T yukiiframe python -
```

```sh
docker compose exec -T yukiiframe python - < tools/smoke_video.py
```

如果同时预览两路视频时，第三路拖动进度条后一直没有画面，可在运行服务的环境里检查并发读取。在 Windows 本机的项目根目录运行 `python tools/smoke_media.py --rounds 3`。在容器中用下面的命令，按启动时的方式指定相同的 Compose 项目和配置文件。

```powershell
Get-Content -Raw tools/smoke_media.py | docker compose exec -T yukiiframe python - --rounds 3
```

```sh
docker compose exec -T yukiiframe python - --rounds 3 < tools/smoke_media.py
```

脚本在临时目录合成测试素材并启动两套独立服务，无需 GPU 或模型，也不会读写现有项目。看 `2 paused` 一行，`completed before release=True` 表示两路慢速连接仍在等待时，第三路已经读完了指定字节。脚本还会模拟取消、跳转和重读，并核对响应内容。它测试当前环境里的文件服务，未覆盖浏览器到反向代理之间的网络。

| 现象 | 建议检查 |
|---|---|
| 构建时下载超时 | 检查 Docker 的网络设置后重试原命令。已构建的软件层和成功下载的依赖可以复用。暂时无法访问 PyTorch 下载站时可先使用剪辑版 |
| 无法绑定端口 | 检查同机桌面版或另一容器是否正在使用该端口，修改 `YUKII_PORT` 后重建服务 |
| 状态一直为 `starting` 或 `unhealthy` | 查看日志中的启动异常，检查挂载目录可读性及模型扫描耗时 |
| 模型列表为空 | 检查 `docker compose exec yukiiframe ls -la /app/models`，确认所选目录下有管线和组件 |
| 看不到旧项目 | 检查 `docker compose config` 中的项目名和卷名。原生桌面版与容器版各自保存项目，可用项目包迁移 |
| 保存或导出失败 | 检查 Docker 存储空间、命名卷权限，以及输入媒体的编码和时长 |

## 备份、升级与迁移

默认使用两个命名卷。它们的实际名称带有 Compose 项目前缀。升级时保持目录名和 Compose 项目名一致，或沿用原来的 `-p` 参数。

| 卷 | 容器路径 | 内容 |
|---|---|---|
| `library` | `/app/.local/library` | 项目、命名存档、画布模板、导入的素材、修复前备份、后台任务与未完成续拍的 RGB 帧 |
| `outputs` | `/app/outputs` | 生成文件、输入副本、任务元数据和导出的成片 |

后台任务依赖两个卷中的记录。一个资料库应由一个工作台服务写入。切换镜像或重启容器后，先在「后台任务」检查暂停的计划，确认所需模型已就绪，再点「恢复运行」。生成中断的那一段会重新计算，已保存的段沿用未压缩帧。连续生成四段横屏或竖屏视频时，前三段合计 40 帧，临时帧占用约 68 MiB，另需预留编码、成片和模型空间。失败的计划保留断点供恢复，收取或取消后会释放临时帧。

### 只找回丢失或损坏的原件

在工作台打开「项目素材」→「检查素材」→「深度检查」。勾选「缺失」或「摘要不符」的原件，用「从项目包找回」选择较早的备份。可以在剪辑版、CPU 版和 GPU 版中使用。服务会先校验项目包的结构和清单，再读取并核验选中的媒体，无需加载模型。检查过程中若另一窗口保存了新版本，请重新打开项目后再检查。

请为临时项目包、选中的原件和修复前备份预留空间。单个原件上限 1 GiB，项目包上限 4 GiB。在原生安装中备份位于 `.local/library/recovery/`，容器内位于 `/app/.local/library/recovery/`。备份文件名包含原件的摘要、扩展名和随机后缀，以 `.bak` 结尾。备份可能包含私人内容，随项目库一起做全量备份，不会写进单项目 ZIP。恢复后核对时间线并重新导出项目包，再决定是否需要保留这些备份。

### 单项目迁移

在「项目」中选择「导出项目包」。在目标工作台选择「导入项目包」，将打开独立副本。包内含当前项目、提示词、所引用的素材、剪辑快照和可用成片。导入生成结果会转成本机素材。请保留原始 ZIP，不要重新压缩。整包上限 4 GiB，单个媒体上限 1 GiB。

项目包不含模型、运行中任务、其他命名存档或完整生成历史。重新推理前请在目标设备配置并选择相应模型。分享前请检查包内素材和提示词是否适合公开。

### 停写后全量备份

等任务完成并确认「本机已保存」，关闭工作台页面。下面使用一次性容器将两个卷打进同一个归档，再从已停止的容器[复制到宿主机](https://docs.docker.com/reference/cli/docker/container/cp/)。请为每次备份使用新的编号，检查上级目录没有同名文件，并在 Docker 存储和备份磁盘上各预留两个卷总和的可用空间。

```sh
docker compose stop yukiiframe
docker compose run --no-deps -T --name yukiiframe-backup-001 yukiiframe tar -C /app -cf /tmp/data.tar .local/library outputs
docker cp yukiiframe-backup-001:/tmp/data.tar ../yukiiframe-backup-001.tar
tar -tf ../yukiiframe-backup-001.tar
docker compose start yukiiframe
```

逐行执行，遇到错误先保留原卷和临时容器。必要时用 `docker compose start yukiiframe` 恢复原服务。核对归档内同时有 `.local/library/` 和 `outputs/`，将备份复制到独立介质。验证无误后可用 `docker rm yukiiframe-backup-001` 移除本次已停止的临时容器。模型目录与本机 `.env` 需另行保留。不要对仍有数据的部署使用 `docker compose down -v` 或清理其数据卷。

### 用新卷验证恢复

只恢复自己创建且可信的归档。使用从未用过的 Compose 项目名，并选一个空闲端口。下例从上级目录读取归档，在新的空卷中验证恢复，不写入原服务的卷。

```sh
docker compose -p yukii-restore-001 run --rm --no-deps --build -T -v "${PWD}/../yukiiframe-backup-001.tar:/tmp/data.tar:ro" yukiiframe tar -C /app --keep-old-files -xf /tmp/data.tar
```

在 Linux 或 macOS 终端中，可以仅对启动命令设置临时端口。

```sh
YUKII_PORT=17822 docker compose -p yukii-restore-001 up -d
```

在 PowerShell 中，建议打开新终端设置临时端口。

```powershell
$env:YUKII_PORT = '17822'
docker compose -p yukii-restore-001 up -d
```

打开 `http://127.0.0.1:17822/`，抽查项目、素材、历史与成片，再使用 `docker compose -p yukii-restore-001 stop` 停止验证服务。PowerShell 可关闭该终端以免临时端口影响原部署。

### 升级

完成备份后，在原目录更新到选定的代码版本。执行对应 CPU 或 GPU 的 `up -d --build` 命令，重新检查健康地址、项目和成片。若需回退，保留现有卷，使用升级前的代码与备份在独立项目名下验证恢复。

## SSH 隧道

若服务运行在可信远程主机，请保持远端 Docker 端口绑定回环地址。假设 `studio-host` 是已配置的 SSH 主机别名，远程服务使用默认宿主端口 `7821`。在浏览器所在电脑运行 [SSH 本地端口转发](https://man.openbsd.org/ssh.1#L)。

```sh
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:17821:127.0.0.1:7821 studio-host
```

打开 `http://127.0.0.1:17821/`。第一个端口 `17821` 是本地入口，第二个端口 `7821` 应与远端的 `YUKII_PORT` 对应。关闭 SSH 会话即可停止转发。
