# AssetViewer — Live2D / Spine / UnityFS 模型预览工作台 (Node.js + HTML + Electron)

参考 [l2d.su](https://l2d.su/) 的交互与卡片分区工作台设计，基于 **Node.js (Express) + 原生 HTML/CSS/JS + PixiJS + pixi-live2d-display + Spine WebGL + Electron** 构建的本地/远程/GitHub 私有库多引擎模型预览与解包应用。

---

## 核心功能

### 1. 多引擎渲染与自动适配
- **Live2D Cubism 3 / 4 / 5**（`.model3.json`）与 **Live2D Cubism 2.1**（`.model.json`）：
  - 智能自适应取景：自动排除画布外的 `Touch*` / `HitArea*` / 游离特效网格，并按作者声明画布裁切边界，既保留常规立绘的居中紧致适配，也让带大视差背景的动态 CG 皮肤开屏即满幅呈现。
  - 按需懒加载动作（`MotionPreloadStrategy.NONE`），首帧无需等待数十个动作包下载即可快速出图。
- **Spine 3.8 / 4.0 / 4.1 / 4.2**（`.json` / 二进制 `.skel` + `.atlas`）：
  - 自动嗅探骨架精确版本并按需隔离加载对应的本地 WebGL 运行时（内置 `Spineboy` 4.2 与 `Raptor38` 3.8 示例）。
  - 自动校正手游/Unity 降采样贴图（如 `.atlas` 声明 `4096×2048` 而实际 PNG 为 `2048×1024`）及 `rotate:270` 旋转区域 UV 偏移，避免模型拼接错乱。

### 2. 模型入口与资产来源
- **本地拖拽与导入**：支持拖拽或选择 **模型目录**、**多个文件** 或 **ZIP 压缩包**（服务端自动解压并建立索引，也支持浏览器内存直载）。
  - Live2D Viewer 将上传的文件写入磁盘并保留目录结构，界面显示上传进度。整个目录可超过 500 个文件，单个文件最多 250 MB。
- **本地磁盘目录挂载**：在「设置 → 本地目录」中挂载磁盘任意绝对路径，递归扫描并管理本地模型库。
- **远程模型与目录扫描**：Node.js 内置 CORS 代理 `/proxy/...`，支持远程 `.model3.json` / `.model.json` / Spine 直链与远程目录索引扫描。
- **GitHub 私有 / 公开仓库接入**（「设置 → GitHub 私有库」）：
  - 支持 `owner/repo`、仓库 URL 或带分支/子目录的网页链接，凭据 Token 仅保存在本机 `data/state.json`（已加入 `.gitignore`，前端仅显示掩码）。
  - 推荐使用只授权单仓库 `Contents: Read-only` 权限的 **Fine-grained Personal Access Token**。
  - **自动适配系统代理与 Git LFS**（`lib/net.js`、`lib/github.js`）：支持环境变量代理与 macOS（`scutil --proxy`）/ Windows 注册表系统代理的 HTTPS `CONNECT` 隧道自动转发，并带 45 秒无数据流超时保护与 `Content-Length` 完整性校验；遇到 **Git LFS** 指针文件（如 `bungaku-moe/AzurLaneLive2D` 等大体积仓库）时自动通过 Git LFS Batch API / `media.githubusercontent.com` 透明解析并下载真实二进制资源（同时支持公开库与私有库）。
  - **核心资源并发预取、实时进度条与动作后台预热**：首帧仅预拉取核心文件（4 路并发 + 字节级进度条与网速），模型出图后自动在后台以 6 路并发 + `gzip/br` 压缩（JSON 体积缩小约 8–14 倍）按触摸/常用优先顺序静默预热全部 `.motion3.json` 动作包，切换模型自动中止，点击任意动作几乎瞬时响应。
  - **精准缓存管理**：支持通过 `/gh-raw/` 本地磁盘缓存（`data/github-cache/`）实现二次打开秒开；既可在设置中清空全部缓存，也可在左侧资源库列表/文件夹行或右侧当前模型卡片上**一键清除指定单个模型的缓存**（同目录多模型时精准隔离不误删，且均带二次确认弹窗防误触）。
- **本地 UnityFS 解析器（AssetsStudio 模式）**：
  - 纯 Node.js 实现、零原生 C++ 依赖，支持拖入 `.bundle`、`.ab`、`.unity3d`、无扩展名未加密 `UnityFS` 及独立 `SerializedFile`。
  - 支持 `None` / `LZ4` / `LZ4HC` / `LZMA` 块解压、`CAB-*` TypeTree 解析与 `.resS` 流式贴图关联。
  - 内置纯 JS `Texture2D` 解码与 PNG 编码（自动 Y 轴翻转），支持 `RGBA32`、`ARGB32`、`BGRA32`、`RGB24`、`Alpha8`、`R8`、`RGB565`、`RGBA4444`、`ARGB4444`、`DXT1`、`DXT5`、`ETC_RGB4`、`ETC2_RGB`、`ETC2_RGBA8`。
  - 提供 **`识别模型`**（自动组装 Live2D/Spine，支持一键导入本地库并预览或导出标准 ZIP）、**`目录`**（筛选、PNG/JSON 预览与单项下载）、**`层级`**（可折叠 `GameObject / Transform` 树）三个视图。
  - **批量整理**递归扫描本机目录，从 Bundle 分类导出 Live2D、Spine、立绘、贴图等资源，在源目录的 `Output` 中保留来源层级及 `_reports` 清单。桌面版可直接选目录，本机浏览器版可输入绝对路径。界面显示进度并支持停止，再选同一目录会续跑。
  - AssetsStudio 的「批量整理目录」从磁盘扫描目录。「预览目录」将包上传到预览会话，单次最多 500 个文件，每个文件最多 250 MB。
  - 批量整理使用 Python 3.11 或更新版本，以及 `UnityPy`、`Pillow`。可用 `python -m pip install UnityPy Pillow` 安装这两个库。桌面打包版也使用系统 Python。

### 3. 三栏工作台、目录树与角色缩略图
- **左—中—右三栏卡片分区布局**（可在设置中切换「页面分区布局」）：
  - **左侧栏**：模型入口、本地资源库、AssetsStudio、模型文件结构四种模式自由切换。
  - **中间预览区**：顶部工具栏 + WebGL 舞台 + 画布右侧浮动工具条 + 可拖拽/调高的浮动毛玻璃 **`快捷面板`**。
  - **右侧独立检视面板**：全高展示当前模型信息及控制面板，支持一键横向折叠为窄条。
- **本地资源库增强**：
  - 顶部搜索、类型筛选（`全部 / Live2D / Spine / GitHub / 已缓存 / 收藏`）与工具条固定置顶，支持实时缓存数量角标、GitHub 单模型缓存一键清理与**本地资源文件一键移除**（弹窗内可自由勾选「同时从磁盘永久删除本地文件」或仅从列表隐藏，支持在「设置 → 本地目录」一键恢复已隐藏项）。
  - 支持 **`列表`**（分批加载）与 **`文件夹`** 两种视图切换；目录树支持自动合并单层空目录、GitHub 仓库短名展示、一键 `展开` / `折叠`、搜索自动展开，以及**按整个文件夹一键移除本地资源 / 清除子目录缓存 / 移除仓库**（均带二次确认弹窗）。
- **真实角色缩略图系统**：
  - 首次加载渲染出模型画面后，自动智能裁剪角色主体（全身角色自动偏向上半身/脸部）生成 `160×160` WebP 微型头像（约 5~10 KB）持久化保存至 `data/thumbnails/`。
  - 画布右侧工具条提供 **「将当前视角设为模型缩略图」** 按钮，可滚轮放大对准脸部后手动更新封面。
  - 资源库提供 **「生成缩略图」** 按钮，可一键为所有本地与已缓存模型批量生成真实角色头像。

### 4. 交互与界面定制
- **Live2D 控制与交互触发区**：
  - 动作列表（含波形与实时进度条）、表情切换、全部参数滑块/数值/单项与全部重置、部件透明度与显隐、鼠标眼神跟随、呼吸/眨眼开关。
  - 在动作列表选中一项后会持续循环。触摸触发的动作结束后会继续播放选中的动作。
  - 点击画布右侧工具条的 **手指图标**（或按 `H`）即可叠加显示所有可点击触发区：同时支持标准 `HitAreas` 与 `.moc3` 内置的 `TouchHead` / `TouchBody` / `TouchSpecial` / `TouchDrag*` / `TouchIdle*` 网格，按真实网格顶点凸包绘制随动画旋转的彩色区域框，悬停高亮并预告对应动作，点击框内即可直接触发并播放对应动作。
- **Spine 控制**：动画播放/暂停、循环、`0.2x–2.0x` 倍速调节、进度条、皮肤切换、插槽透明度/显隐、PMA 预乘切换、骨骼与网格调试渲染。
- **缩放与通用工具**：
  - 滚轮以指针为中心平滑缩放，默认最大放大系数 **`1000%`**（可在「设置 → 显示与交互」中自定义 `200%–2000%`）、默认细腻缩放步进 **`4%`**（可调 `1%–20%`）。
  - 支持拖拽平移、双击/快捷键 `R` 还原视图、`H` 触摸区/骨骼调试、`S` 导出 PNG 截图、`F` 网页全屏、`Space` 暂停/恢复 Spine；支持雾蓝/透明棋盘/深色/浅色/绿幕/自定义背景、浅色/深色主题与 `CN / EN / JP` 多语言切换。

---

## 快速启动

安装依赖需要 Node.js 22.12.0 或更高版本。macOS 桌面版需要 macOS 13 或更高版本。

```bash
npm install

# 准备前端离线运行时（将 node_modules 中的 Pixi/Live2D/Spine/JSZip 复制到 public/vendor/）
npm run prepare:vendor

# 可选：下载内置 Live2D (Hiyori, Haru) 与 Spine (Spineboy 4.2, Raptor38 3.8) 示例模型
node scripts/fetch-samples.js

npm start
```

启动后访问 `http://localhost:3000`。

> 注：`public/vendor/` 中已随仓库内置全版本离线运行时（Live2D Cubism Core 2/4/5、`pixi.min.js`、`pixi-live2d-display`、`jszip` 以及 Spine `3.8 / 4.0 / 4.1 / 4.2` WebGL 运行时），在其他设备拉取代码后无需重新下载，直接 `npm install && npm start` 即可运行。

---

## 桌面端打包（macOS `.dmg` & Windows 便携版 `.exe`）

```bash
# 仅打包 macOS Apple Silicon (.dmg)
npm run build:mac

# 仅打包 Windows 64 位便携版 (.exe)
npm run build:win

# 同时打包 macOS + Windows
npm run build:all
```

打包产物输出在 `dist/` 目录，内置所有前端离线运行时与示例模型，启动时自动绑定本机空闲端口。

### 便携版数据持久化目录
Windows 便携版 `.exe` 关闭时仅清理自解压临时程序文件，所有用户数据与缓存均**永久保存在 `.exe` 同级的 `AssetViewerData/` 目录**中（若所在目录只读，则自动回退到 `%APPDATA%\AssetViewer\`）；macOS 桌面版保存在 `~/Library/Application Support/AssetViewer/`：

```text
AssetViewerData/
├── data/
│   ├── state.json          # GitHub 凭据配置、收藏、挂载的本地目录
│   ├── github-cache/       # 已缓存的 GitHub 模型文件
│   └── thumbnails/         # 自动/手动生成的 160x160 角色缩略图
└── models/
    └── uploads/            # 导入或 UnityFS 解包生成的模型
```

---

## 自动化测试

```bash
# 测试纯 JS UnityFS 解析引擎与 /api/unityfs/* 接口
node scripts/test-unityfs.js

# 测试 GitHub 仓库扫描、Token 脱敏与本地磁盘缓存代理
node scripts/test-github.js
```
