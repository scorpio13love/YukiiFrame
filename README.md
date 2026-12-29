# YukiiFrame

YukiiFrame 是本地运行的 AI 创作画布。当前原型用于验证从提示词、模型选择、GPU 出图到版本对比的流程。浏览器负责交互，Python 进程直接调用 PyTorch 和 Diffusers，推理不经过云端或 ComfyUI。

## 打开工作台

已配置环境的 Windows 用户可以双击 `YukiiFrame.cmd`。启动器依次尝试项目的 `.venv`、上级目录的便携版 Python、系统 Python。如果默认端口上的服务已启动，会直接打开网页。也可以运行下面的命令，访问 [本机工作台](http://127.0.0.1:7821/)。

```powershell
python server.py
```

1. 点击右上角显卡名称查看识别出的模型。缺少组件的模型显示具体原因。模型文件变更后点「重新扫描模型」。
2. 首次可选 LCM DreamShaper，保留默认英文提示词、512 × 512、4 步、种子 42，点「生成图片」。首次加载比后续生成耗时长。模型对中文的支持取决于文本编码器。
3. 从「生成历史」把一张图固定到画布，或直接拖入 PNG、JPEG、WebP 文件。用「用作输入」启用图生图，调整强度后再生成。强度越大，对原图的改动通常越多。取消输入即可恢复文生图。
4. 拖动节点标题栏重新排列，滚轮缩放，拖动背景平移。可同时固定多张结果对照。完成后可在设备面板「释放模型」回收显存。

## 从源码配置

本机验证环境为 Python 3.13、PyTorch 2.9.1 CUDA 13.0 和 Diffusers 0.36.0。新机器建议使用独立虚拟环境，并先安装适合本机 GPU 的 torch 和 torchvision。下面是 Windows PowerShell 示例。

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -c "import torch;print(torch.cuda.is_available())"
```

如果 CUDA 不可用，推理会回退到 CPU，可能需要较多内存和时间。显卡面板读取 nvidia-smi，实际计算设备由 PyTorch 决定。

### 选择本地模型

默认扫描 `models/` 下的完整 Diffusers 目录。支持的管线入口为 StableDiffusionPipeline、StableDiffusionXLPipeline 和 LatentConsistencyModelPipeline。请选择来源可信的标准 safetensors 组件。扫描器检查目录结构，实际兼容性在加载时验证。H3 专用权重、单文件 checkpoint、LoRA、量化组件和超分模型可列入清单，目前不能单独运行。

可用重复的 `--models` 参数指定外部目录，或建立私有文件 `.local/models.json`，内容为目录数组，例如 `["D:/AI/models", "E:/weights"]`。同一路径和硬链接只计一次，独立副本各计一次。服务只读取外部目录。

```powershell
python server.py --models "D:\AI\models" --models "E:\weights"
```

### 可选测试模型

阅读 [LCM DreamShaper v7 模型页](https://huggingface.co/SimianLuo/LCM_Dreamshaper_v7) 后，可单独执行下载脚本。约 5.5 GB，固定版本和文件清单，校验四个权重的 SHA-256，不下载仓库中的 Python 代码。已有模型可跳过下载。以下命令使用已配置的 Python 环境。

```powershell
python tools/get_lcm.py
python tools/get_lcm.py --check
```

## 本地数据与限制

- 布局、提示词和表单参数保存在当前浏览器的 localStorage，参考图和固定图片保存在 IndexedDB。清理站点数据会清空这些内容。当前是一个自动保存的工作区，修改名称不会创建新工程。
- 选择图片作为输入并提交后，前端将输入图缩至长边最多 1536 并转为 JPEG 发往本机。服务端居中裁切到目标比例。完成的任务在 `outputs/` 写入 PNG、参数 JSON 以及图生图的输入副本。PNG 内嵌提示词等生成参数，分享前注意隐私。
- 生成队列串行处理，最多等待 8 项，界面显示最近 100 项。完成记录可跨重启读取，排队中及运行中的任务不会恢复。工作站仅监听 127.0.0.1，不要直接开放给公网。
- 当前固定两个主连接，参考图可动态接入。任意节点编排、时间线剪辑、视频推理和多用户协作尚未实现。
- 模型、输出、本机配置和第三方运行环境不进入 Git。代码许可与模型使用条件应分别确认，发布前需选定项目许可证。

## 开发与验证

| 模块 | 职责 |
|---|---|
| web/ | 无构建步骤的 HTML、CSS、JavaScript 画布和 SVG 连线 |
| catalog.py | 模型发现、组件检查与静态分类 |
| server.py | aiohttp 本地接口、单工作线程推理队列、历史持久化 |
| engine.py | 管线加载、文生图及图生图、显存释放 |

```powershell
python -m unittest discover -s tests -v
```

单元测试使用临时目录和模拟推理，不下载模型。完整浏览器验证需要已启动的工作台、LCM DreamShaper、Chrome、Node.js 和 Playwright。可在本地安装 Playwright 后执行 `node tests/studio.cjs`。该测试会实际生成两张图、刷新页面检查历史状态，最后卸载模型。
