# 本地模型接口

YukiiFrame 在服务进程内调用 Diffusers，P-H3 使用独立的本机子进程。前台任务和后台分支共用模型清单、参数校验和排队执行逻辑。剪辑版可以查看清单，不加载推理依赖。

## 选择能力

`GET /api/models` 返回的每个模型都有本机编号 `id`、类型 `kind`、能力分类 `capability`、后端 `provider` 和可执行模式 `modes`。先检查 `ready` 和 `modes`。设备检查中或缺少组件时，模式列表为空。单独的 LoRA 只用于创建组合。

| 后端 | 模式 | 输入 | 输出 |
|---|---|---|---|
| `diffusers-image` | `txt2img` | 提示词、图片参数 | PNG |
| `diffusers-image` | `img2img` | 提示词、图片参数、本机图片 URL、重绘强度 | PNG |
| `sd.cpp-p-h3` | `txt2img`、`img2img` | 提示词、固定 8 步、可选参考图 | PNG |
| `sd.cpp-h3-video` | `txt2vid`、`img2vid` | 镜头与声音提示词、画幅、每段帧数、段数、Turbo 开关，图生模式可分别调整首尾帧取景 | [带立体声的连续 MP4](h3-video.md) |
| `diffusers-svd` | `img2vid` | 本机图片 URL、运动及画幅参数 | MP4 |

提交 `POST /api/jobs` 时提供 `model_id`。服务按清单和输入类型选择后端。请求不能指定加载器、权重路径或 Python 代码。完成后从 `GET /api/jobs/{id}` 读取 `image_url` 或 `video_url`。

## 创建组合

在本机执行以下 PowerShell 示例。先在模型面板检查底模和适配器，确认二者来自匹配的模型系列。示例选择首个 LCM 和首个标为 SD 的适配器。

```powershell
$api = 'http://127.0.0.1:7821/api'
$models = (Invoke-RestMethod "$api/models").models
$base = $models | Where-Object { $_.kind -eq 'LCM' -and $_.ready -and !$_.base_id } | Select-Object -First 1
$style = $models | Where-Object { $_.adapter_family -eq 'SD' } | Select-Object -First 1
if (!$base -or !$style) { throw '需要完整的 LCM 和兼容的 LoRA' }
$recipe = @{base_id=$base.id; adapter_id=$style.id; adapter_scale=0.75}
$combo = Invoke-RestMethod "$api/models/adapters" -Method Post -ContentType 'application/json' -Body ($recipe | ConvertTo-Json)
$job = @{model_id=$combo.id; prompt='A coastal lighthouse at dawn'; seed=42; steps=4}
$receipt = Invoke-RestMethod "$api/jobs" -Method Post -ContentType 'application/json' -Body ($job | ConvertTo-Json)
Invoke-RestMethod "$api/jobs/$($receipt.id)"
```

相同的底模、适配器和强度会返回同一个编号。移除时向同一路由提交仅含 `remove_id` 的对象，值为组合编号。生成队列忙时请等待空闲。文件暂时离线时组合会从可选列表中消失，在原路径恢复并重新扫描后可继续使用。

### 叠加多个 LoRA

在「模型与设备 → 组合 LoRA」中选择底模和第一份权重，再点「添加 LoRA」。每组支持 1 到 4 个不同的 LoRA，每个强度单独设为 0.05 到 1.50，步长 0.05。LCM 和 SD 1.x 使用 SD 系列权重，SDXL 使用 SDXL 系列权重。仅支持 UNet 注意力线性层的配对投影。含文本编码器、卷积层或 H3 专用权重的文件不适用。

用 API 创建多权重组合时，沿用上例的 `$api`、`$models` 和 `$base`。每次切换组合时，引擎重新加载底模并按给定顺序将各权重合入内存。顺序与每个强度都参与组合编号计算。单项数组与旧的单权重请求共享编号。

```powershell
$styles = @($models | Where-Object { $_.adapter_family -eq 'SD' } | Select-Object -First 2)
if ($styles.Count -ne 2) { throw '需要两个不同的 SD 系列 LoRA' }
$recipe = @{
    base_id = $base.id
    adapters = @(
        @{ adapter_id = $styles[0].id; adapter_scale = 0.75 }
        @{ adapter_id = $styles[1].id; adapter_scale = 0.35 }
    )
}
$combo = Invoke-RestMethod "$api/models/adapters" -Method Post -ContentType 'application/json' -Body ($recipe | ConvertTo-Json -Depth 4)
```

通过 `GET /api/models` 返回的 `base_id` 和 `adapters` 可查看已保存的组合。若任意一份权重缺失或不兼容，整个组合将不可用。组合无法再作为底模嵌套。

## 离线验证

准备本机完整的图片管线和兼容的非零 LoRA。测试使用临时资料库，以固定种子比较底模、强度 0.5 和 1.0、图生图及恢复底模后的像素。结果变化只验证权重生效，不能评定画面质量。默认要求后端可重复生成完全相同的底模图。

```sh
python tools/smoke_adapter.py --base models/base --adapter models/loras/example.safetensors --keep
```

追加 `--second models/loras/other.safetensors` 可分别测试两份独立权重和它们的叠加结果，并核对将第二份强度降低到 0.50 后的变化。如果两份权重按投影层拆分自同一份 LoRA、层名互不重叠，还可以追加 `--reference models/loras/original.safetensors`，要求叠加结果与完整权重的输出逐像素一致。

有 CUDA、FFmpeg 和本机 14 帧 SVD 时，追加 `--video models/svd`。测试将强度 1.0 的输出作为视频输入，核对参考图和模型驻留状态，再切回图片底模。`--keep` 只将测试结果保存在忽略目录 `.local/` 下。

## 扩展推理后端

在 `catalog.py` 中按本地配置与文件头识别模型，在 `providers.py` 中声明模式并实现 `generate(model, job, source, progress)`。图片返回 PIL 图像，SVD 返回有序帧列表。H3 视频额外接收临时输出路径，在独立进程中渲染音视频并校验 MP4。后端只向引擎传递已校验的参数。单个工作线程负责释放其他引擎和调用生成，服务层负责检查尺寸、保存参考图、编码、发布和续拍检查点。引擎通过 `loaded_id` 或 `loaded_path` 报告驻留模型，并实现 `unload()`。变体共享同一目录时必须提供独立编号。

新的视频模型还需要适配帧数、尺寸、设备检测、续拍和预览逻辑。H3 的普通任务和后台分支均通过 `h3_params.options` 校验，SVD 另有多段续拍检查点。添加新的运行模块时同步更新 Docker 构建清单，并覆盖普通任务、后台恢复、取消、卸载和路径隐私测试。

## P-H3 Image

1. 本地安装支持 [P-H3 的 stable-diffusion.cpp](https://github.com/andangel/stable-diffusion-cpp/blob/532d2c1/docs/models/p_h3_image.md)。实测使用 [532d2c1 发行版](https://github.com/andangel/stable-diffusion-cpp/releases/tag/master-1106-532d2c1) 的 Windows CUDA 12 程序和配套运行库。核对发布者、文件摘要和许可证。程序、运行库和权重均需在本机准备，默认 Docker 镜像不包含它们。
2. 在已配置的模型目录放入下表文件，保留原文件名。不要混用 FL2VA、MiniMax H3 Image 和 P-H3 Image 的 VAE。
3. 在启动服务的终端设置环境变量。已有服务需要重启以读取新的环境变量。不要从项目包、模型文件夹或网络请求指定可执行文件。

| 文件 | 组件 |
|---|---|
| `p-h3-image_int8_convrot.safetensors` | 图像主模型 |
| `p-h3-image_text_encoder_int8_convrot.safetensors` | 自带连接器的 4B 编码器 |
| `p-h3-image_vae_int8_convrot.safetensors` | 图像 VAE |

```powershell
$env:YUKII_SD_CLI = (Resolve-Path ./runtime/sd-cli.exe).Path
python tools/smoke_h3.py ./models --edit
python server.py
```

脚本使用隔离的资料库，在 `.local/` 保留灯塔原图和夜景编辑结果。模型在多个目录时，依次传入各个根目录。正式使用时，给图片生成节点连接图片和文字即可做参考图编辑。编辑提示词直接描述希望改变的内容，后端会补上首图标记。模型不使用重绘强度，不支持通过提示词或组合面板加载 H3 LoRA。

为了在显存有限的机器上运行，每个任务单独启动 sd-cli，使用磁盘调入、内存映射和最高 7 GiB 的动态计算预算。实际占用包含额外缓存，推荐使用 SSD。取消会终止当前子进程，完成或失败后均清理临时目录。模型清单检查文件头和程序路径，首次生成时才能确认驱动和运行库兼容。

## 单文件 checkpoint

`format=single-file` 代表本地 LDM 格式的 SD 1.x ε 预测模型或包含时间条件投影的 LCM。只加载未量化的 safetensors，最大 8 GiB。模型文件提供 UNet、VAE 和 CLIP 的权重，兼容的本机 Diffusers 目录提供组件配置、分词器及其声明的安全检查器。优先选同系列目录，其次按本机模型编号排序。建议只配置一套匹配的目录。仅按张量结构无法判断训练时的所有设定。

```powershell
python tools/smoke_single.py --config ./models/base --checkpoint ./models/checkpoints/example.safetensors --keep
```

仅在两者来自完全相同的权重时增加 `--compare-config` 进行逐像素对照。切换到单文件模型之后可以继续使用上面的 LoRA 组合接口。要交叉验证单文件和多 LoRA，可在 `tools/smoke_adapter.py` 命令中使用 `--base ./models/checkpoints/example.safetensors --config ./models/base`，并提供 `--adapter` 和 `--second`。
