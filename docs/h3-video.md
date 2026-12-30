# MiniMax H3 FL2VA 本地推理实验

`tools/smoke_h3_video.py` 用独立的 sd-cli 验证 H3 生成视频和立体声。输入可选首帧，默认为文生视频。脚本只在本机运行，输出到 Git 忽略的 `.local/`，不写入项目库。可把生成的 MP4 作为素材导入工作台。画布暂未提供 H3 视频节点。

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

图像版和视频版的 VAE 不可互换。四份权重合计约 30 GiB，本脚本采用磁盘调入和内存映射。建议使用本地 SSD。7 GiB 的权重和运行缓冲预算不能保证总显存占用低于该值。

## 运行与验收

首帧场景建议用自制海岸风景图，脚本会居中裁剪到 384 × 224，方图可加 `--square` 保留 384 × 384 构图。默认提示词描述灯塔、海浪和风声。以下命令在仓库根目录执行，假设已设置 `YUKII_SD_CLI`。

```sh
python tools/smoke_h3_video.py --models ./models --models ./other-models --reference ./outputs/coast.png --frames 5 --steps 4
```

可加 `--seed 2352` 指定随机种子，默认 2352，范围为 0 至 2147483647。使用 `--prompt-file .local/scene.txt` 传入 UTF-8 纯文本提示词，允许 1 至 2000 字符，不接受尖括号、外部权重标签和空字符。

移除 `--reference` 可测试文生视频。默认 20 步，4 步仅用于快速检验完整链路，画面可能有明显噪点。模型帧率固定为 24 fps，帧数按 17k + 5 递增，脚本接受 5、22、39 和 56 帧。详情见 [sd-cli 的 MiniMax H3 说明](https://github.com/andangel/stable-diffusion-cpp/blob/532d2c1/docs/models/minimax_h3.md)。

脚本在隔离临时目录运行推理，使用 FFmpeg 转为 MP4，并通过 FFprobe 解码计数，核对分辨率、帧率、帧数及双声道音轨。只保留通过校验的 MP4。推理超时为 30 分钟。终端诊断日志可能包含本机路径，请勿原样上传。
