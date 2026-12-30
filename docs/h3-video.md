# MiniMax H3 FL2VA 画布图生视频

在画布上导入图片或选中生成结果，点击「图生视频」，选择 MiniMax H3 FL2VA。输入想看到的动作和想听到的声音，例如「固定镜头，浪花拍上礁石，远处传来风声」。

1. 先选画幅。横屏支持 384 × 224 和 640 × 384，方形支持 384 × 384 和 512 × 512，竖屏支持 224 × 384 和 384 × 640。首帧默认居中，打开取景工具可拖动、缩放并确认构图。
2. 可从项目选择尾帧或导入本机图片。尾帧仅引导最后一段，无法保证逐像素一致。它按画幅独立居中裁剪，请先预览主体是否完整。宽画幅可能裁掉塔尖等靠边细节。
3. 每段选择 5、22、39 或 56 帧，固定 24 fps。建议先试一段，再增加到 2 至 4 段。每段使用上一段解码后的最后一帧作为首帧，种子逐段加一，超过 2147483647 后归零。接缝可能有光照、构图或声音变化。
4. 在结果卡整条入轨或「拆段入轨」。第一段保留全部帧，之后每段少一帧。空白时间线采用生成画幅，已有剪辑保留输出设置。项目包保留首尾素材、取景和版本参数，不携带权重或推理程序。

接续任务在磁盘暂存各段 AVI，用 PNG 传递接续帧。FFmpeg 合并时跳过后续各段的重叠首帧，立体声在 48 kHz 下交叉淡化 2000 个采样点，最后统一编码 H.264 和 AAC。取消或失败会清理临时文件，重试从第一段开始。SVD 的分段检查点、运动分桶和首帧扰动仅用于 SVD。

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

准备好 Chrome、Playwright 和本机权重后，在仓库根目录运行以下命令。测试通过独立的临时端口启动工作台，在真实浏览器里使用首帧生成视频、加入时间线、重载、播放、导出并打包项目。测试输出保存在 Git 忽略的 `.local/` 下。

```sh
python tools/smoke_h3_canvas.py --models ./models --reference ./first.png --frames 22 --size 384x384
python tools/smoke_h3_canvas.py --models ./models --reference ./first.png --end ./last.png --crop --segments 2 --size 640x384 --frames 56 --steps 4 --split
python tools/smoke_h3_canvas.py --models ./models --reference ./first.png --end ./last.png --crop --segments 4 --size 512x512 --frames 56 --steps 2 --light
```

实测 512 × 512、每段 56 帧、轻量 VAE 时，普通 3 步出现过一次 Windows 子进程异常退出，原因尚未确认。2 步复测完成四段，水面有失真，中段偏亮。遇到资源紧张建议先关闭其他高负载程序，降低每段帧数或画幅，必要时试用 FP16 版本。

前台和后台使用相同的模型绑定。向 `POST /api/jobs` 提交 `model_id`、本地图片 URL `image`、`h3=true`、纯文本 `prompt`、`video_size`、`frames`、`fps=24`、`seed`、`steps` 和布尔值 `turbo`。仅使用模型清单中的编号，提示词不可含尖括号或空字符。工作台不接受提示词中指定的权重标签。

可选参数有 `image_crop`（如 `{"x":0.5,"y":0.12,"zoom":1.05}`，横纵位置是可移动范围内的 0 至 1，缩放 1 至 4 倍）、`end_image`（项目内图片 URL）和 `segments`（默认 1，最大 4）。整组作为一个普通任务提交。请求的 `frames` 指每段帧数，响应的 `segment_frames` 保存该值，响应的 `frames` 为总帧数 `1 + segments × (segment_frames - 1)`。四段各 56 帧合计 221 帧，约 9.21 秒。

## 独立命令行测试

`tools/smoke_h3_video.py` 可单独运行普通模式，不带首帧时测试文生视频。画布中的 H3 视频节点需要首帧。

首帧场景建议用自制海岸风景图，脚本会居中裁剪到 384 × 224，方图可加 `--square` 保留 384 × 384 构图。默认提示词描述灯塔、海浪和风声。以下命令在仓库根目录执行，假设已设置 `YUKII_SD_CLI`。

```sh
python tools/smoke_h3_video.py --models ./models --models ./other-models --reference ./outputs/coast.png --frames 5 --steps 4
```

可加 `--seed 2352` 指定随机种子，默认 2352，范围为 0 至 2147483647。使用 `--prompt-file .local/scene.txt` 传入 UTF-8 纯文本提示词，允许 1 至 2000 字符，不接受尖括号、外部权重标签和空字符。

移除 `--reference` 可测试文生视频。默认 20 步，4 步仅用于快速检验完整链路，画面可能有明显噪点。模型帧率固定为 24 fps，帧数按 17k + 5 递增，脚本接受 5、22、39 和 56 帧。详情见 [sd-cli 的 MiniMax H3 说明](https://github.com/andangel/stable-diffusion-cpp/blob/532d2c1/docs/models/minimax_h3.md)。

脚本在隔离临时目录运行推理，使用 FFmpeg 转为 MP4，并通过 FFprobe 解码计数，核对分辨率、帧率、帧数及双声道音轨。只保留通过校验的 MP4。推理超时为 30 分钟。终端诊断日志可能包含本机路径，请勿原样上传。
