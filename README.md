# YukiiFrame

YukiiFrame 是一个本地优先的 AI 视频工作台。把提示词、图片、生成器和镜头放在同一张自由画布上，试多个分支，再把选中的版本剪成 MP4。前端使用原生 JavaScript 和 SVG，Python 进程用 PyTorch + Diffusers 直接读取本机模型。正常创作无需 ComfyUI 服务、云端 API 或账号。

## 快速部署

安装 Docker 和 Compose，克隆仓库后在根目录启动。首次构建会联网下载依赖。无需模型就可以拖入图片或视频、剪辑、导出 MP4。

```sh
git clone https://github.com/scorpio13love/YukiiFrame.git
cd YukiiFrame
docker compose up -d --build
```

打开 [本机工作台](http://127.0.0.1:7821/)。可根据需要替换上面的启动命令，每次只启动一种版本。

| 版本 | 用途 | 启动命令 |
|---|---|---|
| 剪辑 | 画布、素材、对比、取帧、剪辑和 MP4 导出，无 PyTorch | `docker compose -f compose.yaml -f compose.editor.yaml up -d --build` |
| CPU（默认） | 加上本地文生图和图生图 | `docker compose up -d --build` |
| NVIDIA GPU | 图片推理加速和 SVD 图生视频 | `docker compose -f compose.yaml -f compose.gpu.yaml up -d --build` |

模型默认从 `./models` 只读挂载，项目和输出保存在两个持久卷中。服务没有登录鉴权，保持端口绑定本机。详见 [部署、备份恢复与 SSH 访问](docs/deployment.md)。

## 在本机直接运行

Windows 已有运行环境时，双击 `YukiiFrame.cmd` 即可。启动器依次查找项目的 `.venv`、上一级目录的便携 Python 和系统 Python。优先用 Edge 或 Chrome 独立窗口，单独的浏览器配置位于 `.local/browser/`。由启动器新建的服务需要保留终端，按 Ctrl+C 退出。已有服务则自动复用。

也可以运行 `python server.py`，访问 [本机工作台](http://127.0.0.1:7821/)。`python launch.py --browser` 使用默认浏览器，适合从旧版迁移浏览器里的草稿和参考图。项目列表由本地服务共享，旧版浏览器数据仅在相同站点和用户配置中可读。

### 从源码准备运行环境

本机测试组合为 Python 3.13、PyTorch 2.9.1 CUDA 13.0 和 Diffusers 0.36.0。使用 Python 3.11 或更新版本。建议在虚拟环境先安装与 GPU 匹配的 torch 及 torchvision，再安装其余依赖。请将含 libx264、AAC 编码器的 FFmpeg 和 ffprobe 放在同一 PATH 目录。缺少这两个工具仍能测试图片生成，视频生成和时间线导出需要它们。

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -c "import torch;print(torch.cuda.is_available())"
ffmpeg -version
ffprobe -version
.\.venv\Scripts\python.exe server.py
```

### 选择本地模型

模型默认从 `models/` 扫描。可以重复传入 `--models`，也可以在 `.local/models.json` 填写路径数组，例如 `["D:/AI/models", "E:/weights"]`。只读扫描外部目录，复用现有权重。打开右上角设备面板可以重新扫描、查看组件缺失原因和释放已加载模型。

```powershell
python server.py --models "D:\AI\models" --models "E:\weights"
```

| 能力 | 需要的组件 | 运行说明 |
|---|---|---|
| 文生图、图生图 | 完整的 StableDiffusionPipeline、StableDiffusionXLPipeline 或 LatentConsistencyModelPipeline 目录 | 优先使用 CUDA，CPU 可运行但较慢 |
| 图生视频 | 完整的 14 帧 StableVideoDiffusionPipeline，fp16 组件 | 需要 CUDA，启用 CPU 卸载，1024 × 576，4 至 14 fps，默认 7 fps / 2 秒 |

使用可信来源的 safetensors。单文件 checkpoint、LoRA、量化权重、超分模型和 H3 专用权重可列入清单，当前不能单独推理。结构检查通过后仍需依据模型实际兼容性和可用显存判断。

**可选下载**　已备好模型可跳过。先阅读 [LCM DreamShaper v7](https://huggingface.co/SimianLuo/LCM_Dreamshaper_v7) 和 [SVD img2vid](https://huggingface.co/stabilityai/stable-video-diffusion-img2vid) 的模型说明与使用条件。两个脚本分别下载约 5.5 GB 和 4.51 GB，按固定修订和文件清单获取，核验权重的 SHA-256。加 `--check` 只检查磁盘文件。服务启动时不会下载模型。

```powershell
python tools/get_lcm.py
python tools/get_lcm.py --check
python tools/get_svd.py
python tools/get_svd.py --check
```

## 从一张图到一段影片

想一次跑完两步生成时，选择「项目 → 短片模板」，检查图像和视频模型，填写提示词，再点视频生成器上的「运行到这里」。模板只负责连好节点，创建时不会自动占用 GPU。以下步骤也可以分别操作。

1. 在「项目」选择「文生图模板」。可先用 LCM、默认英文提示词、512 × 512、4 步、种子 42 生成图片。首次运行包含加载时间，提示词语言效果取决于模型。
2. 拖入本机图片，或把蓝色图片输入端口拖到空白处，选择导入并连接。图生图可以调节参考强度。右键结果可以新建图生图或图生视频分支，右键末端生成器选择「运行到这里」可从提示词一次运行到视频。
3. 选中图生视频生成器并运行。默认 25 步，按目标比例居中裁切输入。SVD 只生成画面。加载时若可用显存达到 10 GiB，将以 7 为分块大小进行前馈计算，否则采用 1。可设置环境变量 `YUKII_SVD_CHUNK` 为 `auto`、`1`、`2` 或 `7`，重启服务后生效。显存紧张时建议设为 1。
4. 在结果下方切换版本，点击版本文字可锁定或跟随最新。点「入轨」把当前版本加入剪辑。时间线保持当时的素材，即使来源节点后来有新版本或已从画布移除。选中片段可定位来源或主动换用新版。类型不一致或时长不足时保留旧片段。
5. 拖动片段调整顺序，拖动左右手柄修剪，按播放头位置分割，或给原声静音。修剪时按 Esc 可以取消。片段窄于 18 像素时手柄隐藏，可放大时间线或输入时长和入点。导入音频后可调节起点和音量，成片总长由画面决定。选择输出尺寸和帧率后点「导出 MP4」。浏览器预览依赖本机解码器，导出使用 FFmpeg。
6. 在「生成历史」复用参数、把历史结果固定到画布，或从「本项目成片记录」恢复最近 20 次成功导出的剪辑快照。导出请求被服务接受后，即使切换项目或关闭页面，保持本机服务运行即可。完成的记录归属提交时的项目，文件在 `outputs/exports/`。

选中画面片段后，「画面适配」可分别选择「完整画面」或「裁剪填充」。前者等比缩放并用黑边补齐，后者取画面中心并裁掉多余部分。比如方形图片接横屏 SVD 视频时，可将首图设为裁剪填充，使两段取景接近。原始素材不受影响。

### 调整视频运动

| 视频节点参数 | 范围与默认值 | 对画面的影响 |
|---|---|---|
| 帧率与时长 | 4 至 14 fps，默认 7 | SVD 输出固定 14 帧，时长为 14 ÷ 帧率。5 fps 对应 2.8 秒，14 fps 对应 1 秒。此参数同时用于模型和视频编码 |
| 运动强度 | 1 至 255，默认 127 | SVD 的运动分桶。试拍时可固定种子，先改变这一项，对比镜头运动和主体稳定性 |
| 首帧扰动 | 0 至 1，默认 0.02 | 调节输入图的噪声量。增大时，画面可能偏离原图 |

生成视频的帧率与时间线导出帧率独立。较高的导出帧率不会增加模型生成帧数。旧项目缺少这些参数时沿用默认值。复用历史任务或从原生成结果续拍时，工作台会恢复相应版本的运动参数。

### 一次加入多个镜头

- 在画布上按住 Shift，按想要的剪辑顺序依次点击图片和视频节点的标题。框选时按从左到右、同列从上到下排序。检查角标后点「入轨」。提示词、生成器、空结果和音频不计入画面片段。
- 在素材库点「多选」，可跨搜索和筛选选取素材。取消后重新选中可把该项排到最后。点「按顺序入轨」将所选镜头追加到画面轨。
- 每张图片默认 3 秒，视频采用源时长。任一素材无法解码、超过 64 个画面片段或合计超过 10 分钟时，整批取消。成功后可一次撤销或重做。

### 挑选版本和续拍

- 在结果节点点「对比版本」。当前为最新版本时，和上一版对比。选了旧版时，和最新版对比。也可以在素材库依次选择 A、B，或在画布上多选两张图片或两段视频进行对比。图片用滑杆查看差异，视频静音同步播放到较短一段的结尾，可交换左右位置。
- 在视频节点或时间线片段点「提取当前帧」，将原分辨率 PNG 放回画布。在时间线选择「用尾帧续拍」时，取帧范围以修剪后的片段为准。新分组包含首帧、图生视频生成器和结果节点，确认后再手动运行。一次撤销可移除整个分支。

### 运行一个节点或整个分支

直接点击「生成图片」或「生成视频」只运行当前生成器，使用当前可见的输入版本。选择「运行到这里」时，目标生成器必定运行。工作台会沿图片连线查找依赖，只重算缺少结果、参数已变更或上游需要更新的步骤。独立素材与已锁定版本会直接复用。其他分支不会一同执行。

每一步完成后保存结果。执行途中点「停止分支」会请求取消正在生成的任务，后续步骤不会启动。修改分支输入或连线后，当前步骤的已完成版本仍保留。刷新、关闭页面或切换项目会结束前端的连续调度，服务已经收到的任务仍会处理。重新打开原项目可恢复单个任务的跟踪，必要时点「恢复进度」。只要服务仍在运行，就不必为断线的任务再次提交推理。

### 画布操作

| 操作 | 方式 |
|---|---|
| 新增节点 | 双击空白、右键、按 A 或点击左侧加号 |
| 改接、分支、断线 | 拖动同色端口，输入端每次接一个来源。点选连线后按 Delete。禁止形成环路 |
| 选择、移动 | Shift 多选或框选，拖动节点标题或组标题 |
| 视图 | 滚轮缩放，拖动背景平移，F 适应画布，Shift+F 聚焦选择，V 选择，H 平移 |
| 小地图 | 点击定位，拖动或聚焦后按方向键平移，可收起 |
| 复制、编组、移除 | Ctrl+D、Ctrl+G、Delete。右键组标题可重命名或解组 |
| 撤销、重做 | Ctrl+Z、Ctrl+Shift+Z 或 Ctrl+Y，单次打开保留最近 60 次编辑 |
| 运行、保存 | Ctrl+Enter 运行当前生成器，Ctrl+S 立即保存 |

本机在 RTX 5070 Ti 16 GB 上使用同一张图片、种子 42、25 步，浏览器从提交到拿到视频用时分别为 281 秒（分块 1）与 97 秒（分块 7）。这两次测量跨越一次电脑重启，受显存占用和缓存影响。输出均为 14 帧，解码后全片 SSIM 约为 0.986，分块会影响像素细节。

### 项目与数据

- 工作台只监听本机回环地址。项目自动保存在 `.local/library/projects/`，也可手动在「项目 → 项目存档」命名保存到 `.local/library/snapshots/`。打开存档会另存副本，原项目不变。复制本机链接可在本机其他窗口打开。不同窗口同时修改同一项目时，冲突的一方自动保存为副本。
- 浏览器会临时保存尚未写入服务的草稿。退出前请确认「本机已保存」。导入原件按内容去重，位于 `.local/library/assets/`，单件上限 1 GiB。参考图提交前缩至长边不超过 1536 像素并转为 JPEG。生成输出、输入副本和任务参数在 `outputs/`，PNG 中可能包含提示词。全量备份请同时保留 `.local/library/` 和 `outputs/`，项目存档只保存引用。
- 左侧素材库支持名称与别名搜索、类型筛选、收藏和引用计数。同一份素材可以定位到多个画布节点。改名仅影响本项目，已加入时间线的片段保留原有名称与版本。
- 推理队列串行执行，最多 8 项等待。可从节点或生成历史取消，运行中的任务在下一次回调停止。界面显示最近 100 项。重启后可读取已完成任务，未完成的推理不会自动续跑。
- 时间线支持一条顺序画面轨和叠加音频。每次导出上限为 64 个画面片段、16 个音频片段、600 秒和 3840 × 2160 等量像素，输出 H.264 / AAC。当前没有多人协作和直接文生视频模型。
- 权重、项目目录、生成输出和本机配置默认由 Git 忽略。原始图片可能带有 EXIF，项目包中的媒体也可能包含生成参数。发布代码前请检查待提交的文件，避免一同公开私人内容。

### 迁移单个项目

在「项目」点「导出项目包」保存 ZIP。换一台电脑运行工作台，点「导入项目包」选择文件，会打开独立副本。没有模型也能继续剪辑和导出已有内容。重新推理时，如果模型目录有变化，请重新选择对应管线。

包中包含当前项目文档、提示词、版本引用的素材、剪辑快照和可用成片。导入时按内容校验文件，生成结果会转为本机素材。包内不包含模型权重、进行中的任务、整个生成历史或其他命名存档。请确认可分享内容后再转发。仅接受工作台导出的未压缩 ZIP，整包上限 4 GiB，单个媒体上限 1 GiB，最多 2048 个媒体文件，清单上限 8 MiB。

## 开发与验证

| 文件 | 职责 |
|---|---|
| `web/graph.js`、`web/studio.js`、`web/navigator.js` | 图文档、连线校验、分支和版本、画布交互、小地图及任务跟踪 |
| `web/workspace.js`、`web/library.js`、`projects.py` | 草稿恢复、并发保存、存档、素材索引与引用 |
| `web/transfer.js`、`project_bundle.py` | 项目包下载、媒体校验、导入时重映射 |
| `web/timeline.js`、`render.py` | 剪辑数据、音画预览、导出快照、FFmpeg 渲染 |
| `catalog.py`、`engine.py`、`video_engine.py` | 发现管线、加载本地权重、图像与视频推理 |
| `server.py`、`launch.py` | 本机 HTTP 服务、任务队列、桌面窗口 |

运行单元测试无需下载模型。部分 Python 测试需要 FFmpeg。前端测试使用 Node.js 24。无需构建前端。

```powershell
python -m unittest discover -s tests -v
node --test tests/graph.mjs tests/workspace.mjs
```

装完 Python 推理依赖后可运行 `python tools/smoke_inference.py`。脚本在临时目录生成约 169 KB 的随机权重，用 CPU 跑过模型扫描、文生图和图生图，不下载模型、不读取个人项目。16 × 16 的噪声图只用来检查推理流程。评估实际画质需要使用训练好的模型。[容器自检命令](docs/deployment.md#健康检查与排障)也可在部署完成后执行。

以下测试需要 Chrome 和 Playwright，可以用 `npm install --no-save --package-lock=false playwright` 安装后执行 `python tools/test_browser.py`。该命令使用临时资料库和空模型目录自动启动测试服务，包含真实 FFmpeg 导出，测试退出时释放临时数据。若希望单独调试，可在自己启动的服务上运行以下脚本，通过 `YUKII_URL` 指定地址。单独执行会向该服务写入测试项目和素材。

```powershell
node tests/timeline.cjs
node tests/library.cjs
node tests/canvas.cjs
node tests/navigator.cjs
node tests/control.cjs
node tests/jobs.cjs
node tests/archives.cjs
node tests/transfer.cjs
node tests/export-history.cjs
node tests/branch.cjs
```

取帧和续拍测试 `tests/shots.cjs` 使用临时生成的视频，请通过 `python tools/test_browser.py` 运行。

以下两项实际占用 GPU。先运行图像测试，再运行视频测试。后者读取最近一张生成图片，也可通过 `YUKII_SOURCE_ID` 指定生成历史中的图片任务编号，生成视频并导出剪辑。

```powershell
node tests/studio.cjs
node tests/video.cjs
```

要在独立资料库中验证完整短片流程，先准备好 LCM DreamShaper v7 和 14 帧 SVD 管线、Chrome、Playwright 与 FFmpeg。这项测试实际占用 NVIDIA GPU。默认从仓库的 `models/` 读取，可重复传入 `--models` 指定其他本地目录。

```powershell
python tools/test_browser.py --film --keep-film
```

测试从提示词生成图片，以 5 fps、运动强度 90、首帧扰动 0.04 生成视频，再批量入轨、修剪首图、导出 MP4、检查尾帧续拍参数，并用 ffprobe 核对 H.264 帧数和时长。`--keep-film` 在 `.local/film-*/` 保留成片和可导入的项目包。省略此选项时自动清理测试项目和产物。也可单独运行 `node tests/film.cjs`，在当前服务按默认参数生成并导出约三秒的剪辑。

## 公开发布与许可

维护者可在完整的 Git 仓库运行 `python tools/check_release.py`，离线检查本地 main、HEAD 的可达历史、暂存区和工作区候选文件。检查涵盖提交身份、常见密钥、私人路径和媒体文件。工具按本项目的匿名署名规则检查，可能提示外部贡献者的公开身份。发布前仍需人工复核。

YukiiFrame 源码按 [MIT 许可证](LICENSE) 开源，署名为 YukiiFrame contributors。模型权重、第三方依赖和创作素材各自适用其许可。
