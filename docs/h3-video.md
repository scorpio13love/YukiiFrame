# MiniMax H3 FL2VA 画布图生视频

在画布上导入图片或选中生成结果，点击「图生视频」，选择 MiniMax H3 FL2VA。输入想看到的动作和想听到的声音，例如「固定镜头，浪花拍上礁石，远处传来风声」。首帧按所选画幅居中裁剪。横屏、方形和竖屏分别为 384 × 224、384 × 384、224 × 384。支持 5、22、39、56 帧，固定 24 fps，最长约 2.33 秒。

结果卡可以直接入轨，空白时间线采用生成画幅，已有剪辑保留输出设置。H3 参数会随项目保存。切换到 SVD 后才显示运动分桶、首帧扰动、手动裁剪、多段接续及运动试拍。已有结果保留当次参数。项目包不携带权重或推理程序。

## 环境

- 按项目 README 安装 Python 依赖，确保 FFmpeg 和 FFprobe 可用，FFmpeg 需要支持 libx264 和 AAC。
- 从可信来源安装支持 MiniMax H3 的 stable-diffusion.cpp。本实验使用 [532d2c1 版本](https://github.com/andangel/stable-diffusion-cpp/releases/tag/master-1106-532d2c1)，Windows CUDA 版需要配套的运行库。安装前核对发布页的 SHA-256。可将 `YUKII_SD_CLI` 设为可执行文件的绝对路径，或使用 `--cli`。
- 自行准备以下本地文件，遵守各自权重许可。脚本不会下载模型。模型根目录可重复指定，将按顺序逐项查找并检查张量头。

| 相对模型根目录的路径 | 用途 |
| --- | --- |
| `diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors` | FL2VA 主模型 |
| `text_encoders/p-h3-image_text_encoder_int8_convrot.safetensors` | 含连接器的 4B 文本编码器 |
| `vae/minimax_h3_video_vae_fp16.safetensors` | 视频 VAE |
| `vae/minimax_h3_audio_vae_fp32.safetensors` | 音频 VAE |

图像版和视频版的 VAE 不可互换。四份权重合计约 30 GiB，建议使用本地 SSD。工作台按文件名和张量头识别组件。保留表中的文件名，在启动工作台的终端设置 `YUKII_SD_CLI` 后运行 `python server.py --models ./models`。更改环境变量需重启服务。默认容器没有内置 sd-cli 或权重。

### 可选的 8 步 Turbo

在模型目录的 `loras/` 中放入 `minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors`，重新扫描。工作台检查 208 组投影与底模的维度。在兼容的节点上，Turbo 固定 8 步、强度 1，关闭后可设 1 至 40 步。没有该文件也能使用普通模式。已保存的 Turbo 节点若缺少权重，需要补齐文件或主动关闭开关。

推理进程运行时加载 LoRA。只有读取到 624 个张量全部应用的确认才会发布 Turbo 结果。不同的 sd-cli 版本如更改日志格式，可能无法完成确认。请使用上面的实测版本。H3 的 LoRA 不参与 SD 系列的叠加组合。

在一台 16 GiB 显卡上以相同的方形首帧、提示词、种子和 22 帧设置测试，两次都使用 8 步。普通模式耗时约 98 秒，Turbo 耗时约 166 秒。Turbo 的目标是用更少的步数生成，运行时加载额外权重也有开销。请按实际画质和用时选择。

### 显存与取消

工作台按队列逐条推理，启动 H3 前先释放驻留的 Diffusers 模型。显卡繁忙时等待策略同时适用于图片版和视频版 H3。通过检查后，按可用显存扣除 1536 MiB，再向下取整到 GiB。自动、省显存、均衡三档的预算上限为 7、4、6 GiB，缺少读数时使用 4 GiB。sd-cli 配合磁盘调入和内存映射执行，驱动和解码缓存可能让显卡总占用超过预算。模型面板显示运行时预算。取消采样会终止本次子进程，未完成的结果不会发布。

## 真实画布验收

准备好 Chrome、Playwright 和本机权重后，在仓库根目录运行以下命令。测试通过独立的临时端口启动工作台，在真实浏览器里使用首帧生成视频、加入时间线、重载、播放、导出并打包项目。测试输出保存在 Git 忽略的 `.local/` 下。

```sh
python tools/smoke_h3_canvas.py --models ./models --reference ./first.png --frames 22 --size 384x384
```

前台和后台使用相同的模型绑定。向 `POST /api/jobs` 提交 `model_id`、本地图片 URL `image`、`h3=true`、纯文本 `prompt`、`video_size`、`frames`、`fps=24`、`seed`、`steps` 和布尔值 `turbo`。仅使用模型清单中的编号，提示词不可含尖括号或空字符。工作台不接受提示词中指定的权重标签。

## 独立命令行测试

`tools/smoke_h3_video.py` 可单独运行普通模式，不带首帧时测试文生视频。画布中的 H3 视频节点需要首帧。

首帧场景建议用自制海岸风景图，脚本会居中裁剪到 384 × 224，方图可加 `--square` 保留 384 × 384 构图。默认提示词描述灯塔、海浪和风声。以下命令在仓库根目录执行，假设已设置 `YUKII_SD_CLI`。

```sh
python tools/smoke_h3_video.py --models ./models --models ./other-models --reference ./outputs/coast.png --frames 5 --steps 4
```

可加 `--seed 2352` 指定随机种子，默认 2352，范围为 0 至 2147483647。使用 `--prompt-file .local/scene.txt` 传入 UTF-8 纯文本提示词，允许 1 至 2000 字符，不接受尖括号、外部权重标签和空字符。

移除 `--reference` 可测试文生视频。默认 20 步，4 步仅用于快速检验完整链路，画面可能有明显噪点。模型帧率固定为 24 fps，帧数按 17k + 5 递增，脚本接受 5、22、39 和 56 帧。详情见 [sd-cli 的 MiniMax H3 说明](https://github.com/andangel/stable-diffusion-cpp/blob/532d2c1/docs/models/minimax_h3.md)。

脚本在隔离临时目录运行推理，使用 FFmpeg 转为 MP4，并通过 FFprobe 解码计数，核对分辨率、帧率、帧数及双声道音轨。只保留通过校验的 MP4。推理超时为 30 分钟。终端诊断日志可能包含本机路径，请勿原样上传。
