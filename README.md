<div align="center">

# AssetViewer

**Live2D · Spine · UnityFS 多引擎模型预览与解包工作台**

[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.12-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Electron](https://img.shields.io/badge/Electron-45.5-47848F?logo=electron&logoColor=white)](https://www.electronjs.org/)
[![Live2D](https://img.shields.io/badge/Live2D-Cubism%202%20~%205-FF6F91)](#多引擎渲染与交互)
[![Spine](https://img.shields.io/badge/Spine-3.8%20~%204.2-FF9F1C)](#多引擎渲染与交互)
[![Platform](https://img.shields.io/badge/Platform-macOS%20%7C%20Windows%20%7C%20Web-3B82F6)](#桌面端打包)

参考 [l2d.su](https://l2d.su/) 的三栏卡片工作台设计，基于 **Node.js (Express) + 原生 HTML/CSS/JS + PixiJS + Spine WebGL + Electron** 构建，一站式支持本地模型、远程直链、GitHub 私有库 / Git LFS 与 UnityFS Bundle 解包预览。

[核心能力](#核心能力) · [快速开始](#快速开始) · [快捷键](#快捷键速查) · [桌面端打包](#桌面端打包) · [目录结构](#项目结构) · [自动化测试](#自动化测试)

</div>

---

## 核心能力

| 模块 | 能力摘要 |
| :--- | :--- |
| **Live2D 渲染** | Cubism 2.1 / 3 / 4 / 5 · 智能画布裁切自适应 · 旋转多边形触摸框 · 动作循环与后台预热 · 动作文件名一键整理 |
| **Spine 渲染** | Spine 3.8 / 4.0 / 4.1 / 4.2 自动版本隔离 · 降采样贴图与 `rotate:270` UV 校正 · PMA 自动探测与自定义着色器 |
| **资产来源** | 拖拽上传（目录 / 多文件 / ZIP）· 本地磁盘挂载 · 远程 CORS 代理扫描 · GitHub 私有库 + Git LFS + 系统代理 |
| **UnityFS 解包** | 纯 JS `AssetsStudio` 即时预览（含 ASTC & 原生 Cubism 动作曲线）· Python `UnityPy` 递归批量整理与断点续跑 |
| **工作台管理** | 左中右三栏分区 · 列表 / 文件夹目录树 · `160×160` WebP 真实头像 · 精准清缓存与安全移除（带二次确认） |

---

### 多引擎渲染与交互

#### Live2D（Cubism 2.1 / 3 / 4 / 5）
- **智能自适应取景**：自动排除画布外的 `Touch*` / `HitArea*` 触发区与游离特效，并按作者画布边界裁切，兼顾立绘紧致居中与带视差背景的动态 CG 满幅展示。
- **交互触摸框与动作循环**：点击画布右侧 **手指图标**（或按 `H`）叠加显示全部可点击区域（兼容标准 `HitAreas` 与 `.moc3` 内置 `TouchHead` / `TouchBody` / `TouchSpecial` / `TouchDrag*` / `TouchIdle*` 网格），按真实顶点凸包绘制随动画旋转的彩色边框，悬停预告动作、点击直接触发；动作列表选中项支持持续循环，触摸动作播完自动回到选中动作。
- **精细控制与命名整理**：支持波形进度条、表情切换、全参数滑块/数值/单项与全部重置、部件透明度显隐、眼神跟随、呼吸/眨眼开关；本地 Cubism 3+ 模型支持一键清理 Unity 解包残留的动作文件名 ObjectID 后缀（原子写回并自动回滚保护）。

#### Spine（3.8 / 4.0 / 4.1 / 4.2）
- **多版本自动嗅探与隔离**：读取 `.skel` / `.json` 头部精确识别版本并隔离加载对应本地 WebGL 运行时（内置 `Spineboy 4.2` 与 `Raptor38 3.8` 示例）。
- **手游 / Unity 资产兼容**：自动校正降采样贴图（如 `.atlas` 声明 `4096×2048` 而实际 PNG 为 `2048×1024`）及 `rotate:270` 旋转区域 UV 偏移。
- **PMA 预乘自动探测**：读取 `.atlas` 中的 `pma` 标记，未声明时采样贴图透明边缘像素自动判断，并通过自定义 `u_straightAlpha` 片段着色器保障非预乘贴图在 Multiply / Screen 混合模式下准确显示，支持随时手动切换。
- **完整动画检视**：播放/暂停、循环、`0.2x–2.0x` 倍速调节、实时进度条、皮肤切换、插槽显隐与透明度、骨骼与网格调试渲染。

---

### 资产来源与 GitHub 私有库

- **本地拖拽与持久化导入**：支持拖入或选择 **模型目录 / 多个文件 / ZIP 压缩包**（磁盘暂存原子导入，保留目录结构并显示上传进度；单目录可超过 500 个文件，单文件上限 250 MB），也支持浏览器内存临时直载。
- **本地磁盘目录挂载**：在「设置 → 本地目录」中添加任意本机绝对路径，递归扫描并统一索引。
- **远程 URL 代理扫描**：内置 `/proxy/...` 跨域代理，支持远程模型入口直链与目录页索引扫描。
- **GitHub 私有 / 公开仓库接入**（「设置 → GitHub 私有库」）：
  - 支持 `owner/repo`、仓库链接或带分支/子目录的 URL；Token 仅保存于本机 `data/state.json`（已忽略提交，前端仅展示掩码），推荐使用单仓库 `Contents: Read-only` 权限的 **Fine-grained PAT**。
  - **系统代理与 Git LFS 透明支持**：自动识别环境变量及 macOS（`scutil --proxy`）/ Windows 注册表系统代理建立 HTTPS `CONNECT` 隧道，具备 45 秒卡死保护与 `Content-Length` 完整性校验；遇到 **Git LFS** 指针文件（如 `bungaku-moe/AzurLaneLive2D`）自动通过 Git LFS Batch API / `media.githubusercontent.com` 拉取真实二进制文件。
  - **首帧快开 + 动作后台预热**：首帧仅 4 路并发拉取核心文件（带字节级进度条与网速显示），模型出图后自动以 6 路并发 + `gzip/br` 压缩（JSON 体积缩小 8–14 倍）按触摸/常用优先顺序后台静默预热全部 `.motion3.json` 动作包，切换模型自动中止。

---

### UnityFS 解包与批量整理（AssetsStudio 模式）

| 模式 | 适用场景 | 核心能力 |
| :--- | :--- | :--- |
| **即时预览解包**（纯 JS） | 拖入单个或多个 `.bundle` / `.ab` / `.unity3d` / 无扩展名未加密 `UnityFS`（单次 ≤ 500 文件，单文件 ≤ 250 MB） | 零原生依赖；支持 `None / LZ4 / LZ4HC / LZMA` 解压、`CAB-*` TypeTree、`.resS` 流式贴图、纯 JS + `tex-decoder` 贴图解码、原生 `AnimationClip` 转 `.motion3.json`；提供 **识别模型 / 目录 / 层级** 三视图，支持一键导入本地库或导出 ZIP |
| **批量整理目录**（Python） | 递归整理整个游戏资产文件夹 | 分类导出 Live2D、Spine、立绘（网格 + UV 还原）、贴图、音频、字体等至源目录 `Output/` 并保留来源层级与 `_reports` 清单；内置 Cubism / Spine 运行时校验、实时进度、随时停止与同目录续跑 |

<details>
<summary>查看内置支持的 Unity <code>Texture2D</code> 像素与压缩格式</summary>

`RGBA32` · `ARGB32` · `BGRA32` · `RGB24` · `Alpha8` · `R8` · `RGB565` · `RGBA4444` · `ARGB4444` · `DXT1` · `DXT5` · `ETC_RGB4` · `ETC2_RGB` · `ETC2_RGBA8` · `ASTC 4×4 / 5×5 / 6×6 / 8×8 / 10×10 / 12×12`（解码为 PNG 时自动 Y 轴翻转）

</details>

---

### 三栏工作台与资源管理

- **卡片分区布局**：左侧四模式切换（入口 / 资源库 / AssetsStudio / 文件清单）、中间 WebGL 舞台 + 右侧悬浮工具条 + 可拖拽调高的毛玻璃 **`快捷面板`**、右侧可折叠全高模型检视面板。
- **高效资源库**：顶部搜索与类型筛选（`全部 / Live2D / Spine / GitHub / 已缓存 / 收藏`）固定置顶；支持 **`列表`** 分批加载与 **`文件夹`** 目录树（自动折叠单层空目录、仓库短名展示、一键展开/折叠）。
- **真实角色缩略图**：首次渲染自动裁剪角色主体生成 `160×160` WebP 微型头像持久化到 `data/thumbnails/`；支持工具条手动「将当前视角设为缩略图」与一键批量生成。
- **精准清缓存与安全移除**：支持按**单个模型**或**整个文件夹**一键清除 GitHub 缓存、清理导入副本或移除本地资源（同目录多模型时精准隔离不误删，带符号链接安全校验与统一二次确认弹窗；隐藏的本地模型可在「设置 → 本地目录」一键恢复）。
- **个性化配置**：滚轮以指针为中心平滑缩放（默认最大 `1000%`，可调 `200%–2000%`；步进速度默认 `4%`，可调 `1%–20%`），内置 6 种背景样式、浅色/深色主题与 `CN / EN / JP` 三语界面。

---

## 快捷键速查

| 快捷键 | 功能 |
| :---: | :--- |
| `R` / 双击画布 | 还原模型缩放与居中位置 |
| `H` | 切换 Live2D 触摸区域框 / Spine 骨骼调试渲染 |
| `S` | 导出当前舞台画面为 PNG 截图 |
| `F` | 进入 / 退出网页全屏 |
| `Space` | 暂停 / 恢复 Spine 动画播放 |
| `Esc` | 关闭当前弹窗或退出网页全屏 |

---

## 快速开始

### 环境要求
- **基础运行**：Node.js `>= 22.12.0`（macOS 桌面版需 macOS `13+`）
- **批量整理目录（可选）**：Python `>= 3.11`，并安装 `UnityPy` 与 `Pillow`

### 启动步骤

```bash
# 1. 安装 Node.js 依赖
npm install

# 2. （可选）下载内置示例模型：Haru / Hiyori / Spineboy 4.2 / Raptor38 3.8
node scripts/fetch-samples.js

# 3. 启动本地 Web 服务（默认 http://localhost:3000）
npm start

# 或直接以 Electron 桌面窗口启动
npm run electron
```

> [!TIP]
> `public/vendor/` 已随仓库内置全部离线运行时（Live2D Cubism Core 2/4/5、`pixi.min.js`、`pixi-live2d-display`、`jszip` 及 Spine `3.8 / 4.0 / 4.1 / 4.2` WebGL 运行时），切换设备拉取后无需额外下载，直接 `npm install && npm start` 即可运行。

> [!NOTE]
> 如需使用 AssetsStudio 中的 **「批量整理目录」** 功能（含桌面打包版），请在系统 Python 环境中安装依赖：
> ```bash
> python3 -m pip install UnityPy Pillow
> ```

---

## 桌面端打包

```bash
npm run build:mac   # 打包 macOS Apple Silicon (.dmg)
npm run build:win   # 打包 Windows 64 位便携版 (.exe)
npm run build:all   # 同时构建 macOS + Windows
```

产物输出在 `dist/` 目录，内置所有离线运行时与示例模型，启动时自动绑定本机空闲端口。

### 数据持久化目录

Windows 便携版 `.exe` 关闭时仅清理临时解压程序文件，所有用户数据与缓存均**永久保存**在 `.exe` 同级目录（只读时自动回退至 `%APPDATA%\AssetViewer\`）；macOS 桌面版保存于 `~/Library/Application Support/AssetViewer/`：

```text
AssetViewerData/
├── data/
│   ├── state.json          # GitHub 仓库配置与 Token、收藏、挂载目录、隐藏项
│   ├── github-cache/       # GitHub 模型与动作本地磁盘缓存
│   └── thumbnails/         # 160x160 WebP 角色缩略图
└── models/
    └── uploads/            # 导入或 UnityFS 解包生成的模型
```

---

## 项目结构

<details>
<summary>展开查看核心目录与模块说明</summary>

```text
AssetViewer/
├── server.js                      # Express 后端（本地扫描、上传、代理、GitHub/LFS 缓存、UnityFS API）
├── electron/
│   ├── main.js                    # Electron 主进程、端口托管、IPC 批量整理桥接
│   └── preload.js                 # 安全预加载脚本（contextIsolation）
├── lib/
│   ├── scanner.js                 # 本地 Live2D / Spine 递归扫描器
│   ├── github.js                  # GitHub API 扫描、Git LFS 解析与精准缓存管理
│   ├── net.js                     # 系统代理探测、HTTPS CONNECT 隧道、gzip/br 解压与超时保护
│   ├── remote.js                  # 远程 URL 安全校验与目录扫描
│   ├── live2d-motion-names.js     # 本地 Cubism 动作文件名后缀清理（带原子回滚）
│   └── unityfs/
│       ├── parser.js              # UnityFS / SerializedFile / TypeTree 解析器
│       ├── compress.js            # LZ4 / LZMA 解压、Texture2D（含 ASTC）解码与 PNG 编码
│       ├── cubism.js              # Unity AnimationClip → Cubism .motion3.json 还原
│       ├── assembler.js           # Live2D / Spine 模型自动组装与 ZIP 导出
│       └── batch-export.js        # Python 批量整理进程调度与状态机
├── public/
│   ├── index.html                 # 三栏工作台主界面
│   ├── css/style.css              # 卡片分区、主题、动效与响应式样式
│   ├── js/                        # app.js / live2d-engine.js / spine-engine.js / i18n.js
│   └── vendor/                    # 随仓库内置的 Live2D / Spine 3.8–4.2 / Pixi / JSZip 运行时
└── scripts/
    ├── export-bundle-assets.py    # UnityPy 批量解包整理脚本
    ├── export-cubism-motions.js   # Cubism 动作导出与运行时校验辅助脚本
    ├── verify-spine-exports.js    # Spine 导出结果自动化校验脚本
    ├── fetch-samples.js           # 内置示例模型下载脚本
    ├── test-unityfs.js            # UnityFS 引擎与接口集成测试
    └── test-github.js             # GitHub 私有库与缓存集成测试
```

</details>

---

## 自动化测试

```bash
# 测试 UnityFS 解析（LZ4 / DXT5 / RGBA32 / ASTC / 原生 Cubism 动作）与 /api/unityfs/* 接口
node scripts/test-unityfs.js

# 测试 GitHub 仓库扫描、Token 脱敏、本地磁盘缓存与清理接口
node scripts/test-github.js
```
