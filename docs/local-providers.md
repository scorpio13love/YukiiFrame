# 本地模型接口

YukiiFrame 在服务进程内调用本地模型。前台任务和后台分支共用模型清单、参数校验和排队执行逻辑。剪辑版可以查看清单，不加载推理依赖。

## 选择能力

`GET /api/models` 返回的每个模型都有本机编号 `id`、类型 `kind`、能力分类 `capability`、后端 `provider` 和可执行模式 `modes`。先检查 `ready` 和 `modes`。设备检查中或缺少组件时，模式列表为空。单独的 LoRA 只用于创建组合。

| 后端 | 模式 | 输入 | 输出 |
|---|---|---|---|
| `diffusers-image` | `txt2img` | 提示词、图片参数 | PNG |
| `diffusers-image` | `img2img` | 提示词、图片参数、本机图片 URL、重绘强度 | PNG |
| `diffusers-svd` | `img2vid` | 本机图片 URL、运动及画幅参数 | MP4 |

提交 `POST /api/jobs` 时提供 `model_id`。服务按清单和输入类型选择后端。请求不能指定加载器、权重路径或 Python 代码。完成后从 `GET /api/jobs/{id}` 读取 `image_url` 或 `video_url`。

## 创建组合

在本机执行以下 PowerShell 示例。先在模型面板检查底模和适配器，确认二者来自匹配的模型系列。示例选择首个 LCM 和首个标为 SD 的适配器。

```powershell
$api = 'http://127.0.0.1:7821/api'
$models = (Invoke-RestMethod "$api/models").models
$base = $models | Where-Object { $_.kind -eq 'LCM' -and $_.ready -and !$_.adapter_id } | Select-Object -First 1
$style = $models | Where-Object { $_.adapter_family -eq 'SD' } | Select-Object -First 1
if (!$base -or !$style) { throw '需要完整的 LCM 和兼容的 LoRA' }
$recipe = @{base_id=$base.id; adapter_id=$style.id; adapter_scale=0.75}
$combo = Invoke-RestMethod "$api/models/adapters" -Method Post -ContentType 'application/json' -Body ($recipe | ConvertTo-Json)
$job = @{model_id=$combo.id; prompt='A coastal lighthouse at dawn'; seed=42; steps=4}
$receipt = Invoke-RestMethod "$api/jobs" -Method Post -ContentType 'application/json' -Body ($job | ConvertTo-Json)
Invoke-RestMethod "$api/jobs/$($receipt.id)"
```

相同的底模、适配器和强度会返回同一个编号。移除时向同一路由提交仅含 `remove_id` 的对象，值为组合编号。生成队列忙时请等待空闲。文件暂时离线时组合会从可选列表中消失，在原路径恢复并重新扫描后可继续使用。

## 离线验证

准备本机完整的图片管线和兼容的非零 LoRA。测试使用临时资料库，以固定种子比较底模、强度 0.5 和 1.0、图生图及恢复底模后的像素。结果变化只验证权重生效，不能评定画面质量。默认要求后端可重复生成完全相同的底模图。

```sh
python tools/smoke_adapter.py --base models/base --adapter models/loras/example.safetensors --keep
```

有 CUDA、FFmpeg 和本机 14 帧 SVD 时，追加 `--video models/svd`。测试将强度 1.0 的输出作为视频输入，核对参考图和模型驻留状态，再切回图片底模。`--keep` 只将测试结果保存在忽略目录 `.local/` 下。

## 扩展推理后端

在 `catalog.py` 中按本地配置与文件头识别模型，在 `providers.py` 中声明模式并实现 `generate(model, job, source, progress)`。图片返回 PIL 图像，视频返回有序帧列表。后端只向引擎传递已校验的参数。单个工作线程负责释放其他引擎和调用生成，服务层负责检查尺寸、保存参考图、编码、发布和续拍检查点。引擎通过 `loaded_id` 或 `loaded_path` 报告驻留模型，并实现 `unload()`。变体共享同一目录时必须提供独立编号。

新的视频模型还需要适配帧数、尺寸、设备检测、续拍和预览逻辑。当前视频契约针对 SVD。添加新的运行模块时同步更新 Docker 构建清单，并覆盖普通任务、后台恢复、取消、卸载和路径隐私测试。
