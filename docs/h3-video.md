# MiniMax H3 FL2VA 画布文生视频与图生视频

**文生视频**　点击顶部或空白处双击菜单中的「文生视频」。画布会同时创建 H3 生成器和结果节点。也可从文字输出端口拖到空白处选择 H3。直接输入镜头和声音，例如「海岸灯塔，固定镜头，浪花拍上礁石，远处传来风声」。连接提示词节点后，以连线文字为准，断开后恢复节点内草稿。无需首帧，第一段直接从文字采样，后续段沿用上一段末帧。

**图生视频**　导入图片或选中生成结果，点击「图生视频」并选择 H3，或直接把图片连到 H3 节点。连接图片后可设置首尾取景。断开图片后回到文生视频，提交时忽略暂存的首尾帧参数。切换到 SVD 会断开不兼容的文字输入。

1. 先选画幅。横屏支持 384 × 224、640 × 384 和实验性 1280 × 720，方形支持 384 × 384 和 512 × 512，竖屏支持 224 × 384 和 384 × 640。首帧默认居中，打开取景工具可拖动、缩放并确认构图。
2. 可从项目选择尾帧或导入本机图片。用尾帧旁的取景按钮单独调整构图，例如把偏上的塔尖留在画面内。两端共用画幅，各自保存位置和缩放。换图或移除尾帧会清除旧尾帧取景。尾帧只引导最后一段，无法保证逐像素一致。
3. 每段选择 5、22、39 或 56 帧，固定 24 fps。建议先试一段，再增加到 2 至 4 段。每段使用上一段解码后的最后一帧作为首帧，种子逐段加一，超过 2147483647 后归零。接缝可能有光照、构图或声音变化。
4. 在结果卡整条入轨或「拆段入轨」。第一段保留全部帧，之后每段少一帧。空白时间线采用生成画幅，已有剪辑保留输出设置。项目包保留首尾素材、取景和版本参数，不携带权重或推理程序。

接续任务在磁盘暂存各段 AVI，用 PNG 传递接续帧。FFmpeg 合并时跳过后续各段的重叠首帧，立体声在 48 kHz 下交叉淡化 2000 个采样点，最后统一编码 H.264 和 AAC。

### 从断点继续

取消、推理失败或重启后，回到原节点，以相同素材、取景、模型、提示词、种子、段数和采样参数再次生成。工作台会检查连续有效的已完成段，从缺失或损坏的第一段重新计算。未完成段的采样步不会保留。更换模型文件或推理程序可能使断点失效。成功发布后自动清除该任务的断点。

每段经过 FFprobe 校验后才会写入本机资料库的 `h3-checkpoints/`。其中含未发布的画面和声音，不进入项目 ZIP。下一次多段生成时清理超过 7 天未更新的任务，最多保留 8 组。若需要手动清除，先停止推理服务再移除该目录。容器重建时需保留资料库卷。SVD 使用独立的续拍机制。

### 720p 与显存诊断

本机 sd-cli 要求宽高为 32 的倍数。工作台将 1280 × 720 的首尾参考图上下各延展 8 行边缘像素，原生推理 1280 × 736，接续时传递完整画面。最终编码逐帧裁掉上下各 8 行，输出 1280 × 720，全程没有对低分辨率视频做超分。

720p 使用最高 4 GiB 的权重预算，默认等待可用显存达到总量的 80%（最多 9216 MiB）。这只控制启动时机和部分缓冲区。模型与设备面板和本次会话的生成历史会显示采样到的整卡显存峰值，含其他程序，占用瞬时峰值可能更高。无法获取读数时不显示。

16 GiB 显卡、轻量 VAE、每段 22 帧、普通模式 2 步的实测中，第一段保存后取消，重载节点后恢复一段并生成第二段。两次任务采样峰值分别为 13301 和 13831 MiB。拆段入轨并导出 43 帧，视频和双声道音频均为 1.792 秒。更长单段和其他硬件仍需实测，建议先用短段试跑。

## 环境

- 按项目 README 安装 Python 依赖，确保 FFmpeg 和 FFprobe 可用，FFmpeg 需要支持 libx264 和 AAC。
- 从可信来源安装支持 MiniMax H3 的 stable-diffusion.cpp。本实验使用 [532d2c1 版本](https://github.com/andangel/stable-diffusion-cpp/releases/tag/master-1106-532d2c1)，Windows CUDA 版需要配套的运行库。安装前核对发布页的 SHA-256。可将 `YUKII_SD_CLI` 设为可执行文件的绝对路径，或使用 `--cli`。
- 自行准备以下本地文件，遵守各自权重许可。脚本不会下载模型。模型根目录可重复指定，将按顺序逐项查找并检查张量头。

| 相对模型根目录的路径 | 用途 |
| --- | --- |
| `diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors` | FL2VA 主模型 |
| `text_encoders/p-h3-image_text_encoder_int8_convrot.safetensors` | 含连接器的 4B 文本编码器 |
| `vae/minimax_h3_video_vae_fp16.safetensors` | 视频 VAE |
| `vae/minimax_h3_video_vae_int8_convrot.safetensors` | 可替代上一行，单独显示为「轻量 VAE」 |
| `vae/minimax_h3_audio_vae_fp32.safetensors` | 音频 VAE |

图像版和视频版的 VAE 不可互换。四份权重合计约 30 GiB，建议使用本地 SSD。工作台按文件名和张量头识别组件。保留表中的文件名，在启动工作台的终端设置 `YUKII_SD_CLI` 后运行 `python server.py --models ./models`。更改环境变量需重启服务。默认容器没有内置 sd-cli 或权重。

### 可选的 8 步 Turbo

在模型目录的 `loras/` 中放入 `minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors`，重新扫描。工作台检查 208 组投影与底模的维度。在兼容的节点上，Turbo 固定 8 步、强度 1，关闭后可设 1 至 40 步。没有该文件也能使用普通模式。已保存的 Turbo 节点若缺少权重，需要补齐文件或主动关闭开关。

推理进程运行时加载 LoRA。只有读取到 624 个张量全部应用的确认才会发布 Turbo 结果。不同的 sd-cli 版本如更改日志格式，可能无法完成确认。请使用上面的实测版本。H3 的 LoRA 不参与 SD 系列的叠加组合。

在一台 16 GiB 显卡上以相同的方形首帧、提示词、种子和 22 帧设置测试，两次都使用 8 步。普通模式耗时约 98 秒，Turbo 耗时约 166 秒。Turbo 的目标是用更少的步数生成，运行时加载额外权重也有开销。请按实际画质和用时选择。

### 显存与取消

工作台按队列逐条推理，启动 H3 前先释放驻留的 Diffusers 模型。显卡繁忙时等待策略同时适用于图片版和视频版 H3。通过检查后，按可用显存扣除 1536 MiB，再向下取整到 GiB。自动、省显存、均衡三档的预算上限为 7、4、6 GiB，缺少读数时使用 4 GiB。sd-cli 配合磁盘调入和内存映射执行，驱动和解码缓存可能让显卡总占用超过预算。模型面板显示运行时预算。取消采样会终止本次子进程，未完成的结果不会发布。

轻量 VAE 的预算上限进一步限制为 5 GiB。两种视频 VAE 分别绑定模型编号，安装轻量版不会替换既有节点。下表来自一张 16 GiB 显卡，同一首帧、提示词和种子，384 × 384、22 帧、普通模式 3 步，顺序测试两轮，仅计 sd-cli 阶段。

| 视频 VAE 和预算 | 整卡起始 → 峰值 | 峰值增量 | 用时 |
| --- | --- | --- | --- |
| FP16，7 GiB | 6109 → 14936 MiB | 8827 MiB | 53.77 秒 |
| INT8，5 GiB | 6313 → 12701 MiB | 6388 MiB | 52.83 秒 |
| FP16，7 GiB | 4876 → 12824 MiB | 7948 MiB | 55.83 秒 |
| INT8，5 GiB | 4030 → 10368 MiB | 6338 MiB | 53.04 秒 |

约每半秒用 nvidia-smi 采样整卡，包含其他进程，也可能错过瞬时峰值。两轮峰值增量分别下降约 28% 和 20%，用时接近。预算与 VAE 同时改变，无法单独归因。低步数用于验证链路，正式输出请另行评估画质。

如需复测，请确保第一张 NVIDIA GPU 空闲。以下脚本直接运行两次 sd-cli，绕过工作台队列，输出 JSON 读数并清理临时视频。

```sh
python tools/benchmark_h3_vae.py --models ./models --reference ./first.png --prompt-file ./scene.txt
```

## 真实画布验收

准备好 Chrome、Playwright 和本机权重后，在仓库根目录运行以下命令。测试通过独立的临时端口启动工作台，在真实浏览器里生成视频、加入时间线、重载、播放、导出并打包项目。测试输出保存在 Git 忽略的 `.local/` 下。

手头没有参考图时，可以运行第二条命令。`--remake` 会导入指定视频，点击「首尾帧重拍」，再提交一次真实的 H3 推理。该命令默认使用 8 步 Turbo，未安装 Turbo LoRA 时可追加 `--steps 4` 试跑普通采样。

```sh
python tools/smoke_h3_canvas.py --models ./models --reference ./first.png --frames 22 --size 384x384
python tools/smoke_h3_canvas.py --models ./models --remake ./web/lighthouse.mp4 --frames 22 --size 384x224
python tools/smoke_h3_canvas.py --models ./models --text-only --segments 2 --size 640x384 --frames 22 --steps 4 --light --split
python tools/smoke_h3_canvas.py --models ./models --reference ./first.png --end ./last.png --crop --segments 2 --size 640x384 --frames 56 --steps 4 --split
python tools/smoke_h3_canvas.py --models ./models --reference ./first.png --end ./last.png --crop --segments 4 --size 512x512 --frames 56 --steps 2 --light
python tools/smoke_h3_canvas.py --models ./models --reference ./first.png --end ./last.png --crop --segments 2 --size 1280x720 --frames 22 --steps 2 --light --resume --split
```

512 × 512、每段 56 帧、轻量 VAE、普通 3 步出现过一次 Windows 退出码 `0xC0000409`。该码表示进程快速终止，缺少当时的内存分配错误记录，原因未确认。使用相同规格单段复测成功，5 GiB 预算下整卡峰值 13142 MiB，发生在采样阶段。失败提示会列出段号、最近阶段、退出码，依据日志区分显存分配、系统内存、运行库和其他异常。避免公开原始运行日志。

下表为同一张 16 GiB 显卡、同一首帧与提示词、512 × 512、56 帧、3 步、轻量 VAE 的单段诊断。每组仅测一次，整卡读数包含桌面与其他应用，用时包含子进程启动和写入 AVI。

| 权重预算与预取 | 整卡起始 → 峰值 | 峰值增量 | 用时 |
| --- | --- | --- | --- |
| 5 GiB，默认预取 | 5139 → 13142 MiB | 8003 MiB | 63.97 秒 |
| 5 GiB，关闭预取 | 5568 → 13423 MiB | 7855 MiB | 62.51 秒 |
| 4 GiB，默认预取 | 5381 → 13089 MiB | 7708 MiB | 72.08 秒 |

三次均完成，无法据此判定此前异常已解决。没有足够证据支持全局关闭预取。单段和多段输出均按每帧 2000 个采样点对齐 48 kHz 双声道音频。

尾帧独立取景参数 `end_image_crop` 与 `image_crop` 格式相同，仅在提供 `end_image` 时可用。

前台和后台使用相同的模型绑定。向 `POST /api/jobs` 提交 `model_id`、`h3=true`、纯文本 `prompt`、`video_size`、`frames`、`fps=24`、`seed`、`steps` 和布尔值 `turbo`。默认进入 `txt2vid`，此时不要传取景或尾帧。附加本地图片 URL `image` 则进入 `img2vid`。仅使用模型清单中的编号，提示词不可含尖括号或空字符。工作台不接受提示词中指定的权重标签。

可选参数有 `image_crop`（如 `{"x":0.5,"y":0.12,"zoom":1.05}`，横纵位置是可移动范围内的 0 至 1，缩放 1 至 4 倍）、`end_image`（项目内图片 URL）和 `segments`（默认 1，最大 4）。整组作为一个普通任务提交。请求的 `frames` 指每段帧数，响应的 `segment_frames` 保存该值，响应的 `frames` 为总帧数 `1 + segments × (segment_frames - 1)`。四段各 56 帧合计 221 帧，约 9.21 秒。

## 独立命令行测试

`tools/smoke_h3_video.py` 可单独运行普通模式，不带首帧时测试文生视频。

首帧场景建议用自制海岸风景图，脚本会居中裁剪到 384 × 224，方图可加 `--square` 保留 384 × 384 构图。默认提示词描述灯塔、海浪和风声。以下命令在仓库根目录执行，假设已设置 `YUKII_SD_CLI`。

```sh
python tools/smoke_h3_video.py --models ./models --models ./other-models --reference ./outputs/coast.png --frames 5 --steps 4
```

可加 `--seed 2352` 指定随机种子，默认 2352，范围为 0 至 2147483647。使用 `--prompt-file .local/scene.txt` 传入 UTF-8 纯文本提示词，允许 1 至 2000 字符，不接受尖括号、外部权重标签和空字符。

移除 `--reference` 可测试文生视频。默认 20 步，4 步仅用于快速检验完整链路，画面可能有明显噪点。模型帧率固定为 24 fps，帧数按 17k + 5 递增，脚本接受 5、22、39 和 56 帧。详情见 [sd-cli 的 MiniMax H3 说明](https://github.com/andangel/stable-diffusion-cpp/blob/532d2c1/docs/models/minimax_h3.md)。

脚本在隔离临时目录运行推理，使用 FFmpeg 转为 MP4，并通过 FFprobe 解码计数，核对分辨率、帧率、帧数及双声道音轨。只保留通过校验的 MP4。推理超时为 30 分钟。终端诊断日志可能包含本机路径，请勿原样上传。
