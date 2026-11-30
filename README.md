<div align="center">

# AssetViewer

**Live2D · Spine · UnityFS 多引擎模型预览与解包工作台**

[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.12-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Electron](https://img.shields.io/badge/Electron-45.5-47848F?logo=electron&logoColor=white)](https://www.electronjs.org/)
[![Live2D](https://img.shields.io/badge/Live2D-Cubism%202%20~%205-FF6F91)](#多引擎渲染与交互)
[![Spine](https://img.shields.io/badge/Spine-3.8%20~%204.2-FF9F1C)](#多引擎渲染与交互)
[![Platform](https://img.shields.io/badge/Platform-macOS%20%7C%20Windows%20%7C%20Web%20%7C%20Android-3B82F6)](#android-独立应用)

参考 [l2d.su](https://l2d.su/) 的三栏卡片工作台设计，基于 **Node.js (Express) + 原生 HTML/CSS/JS + PixiJS + Spine WebGL + Electron** 构建，一站式支持本地模型、远程直链、GitHub 私有库 / Git LFS 与 UnityFS Bundle 解包预览。

[核心能力](#核心能力) · [快速开始](#快速开始) · [快捷键](#快捷键速查) · [Android](#android-独立应用) · [桌面端打包](#桌面端打包) · [目录结构](#项目结构) · [自动化测试](#自动化测试)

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
| **Android 独立应用** | Android 8.0+ · 本机目录 / ZIP 导入 · Live2D / Spine 离线预览 · GitHub 公开 / 私有库与 Git LFS · 手机字体与触摸布局适配 |
| **批量下载与缓存管理** | 连接仓库后询问是否下载全部模型 · 下载进度与失败提示 · 完成当前模型后停止 · 设置内确认清除全部缓存 |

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

#### 一次性下载整个仓库的模型（桌面 / Android）

- 连接公开库或 Token 私有库并扫描成功后，弹窗显示仓库名称、模型数量以及流量和存储提示。
- 选择 **「按需下载」** 仅保存仓库索引；选择 **「下载全部模型」** 逐个下载模型资源，包含贴图、动作、表情和引用音频，并处理模型目录外、仓库范围内的共享引用。
- 设置页显示模型与文件进度、下载结果及失败原因；支持 **「完成当前模型后停止」**，已完成缓存会保留。
- 已连接仓库卡片也提供 **「下载全部模型」**，可重新开始或重试失败资源，已有缓存会复用。
- 桌面版保留原有首帧优先与后台预热流程；Android 版打开未缓存模型时先下载全部引用资源，完成后可断网使用。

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

#### 清除全部缓存（桌面 / Android）

在 **「设置 → 通用 → 缓存管理」** 点击 **「清除全部缓存」**，确认弹窗会明确说明清理范围；取消时不会执行清理。

确认后关闭当前预览，清除 GitHub 下载资源、全部模型缩略图与临时预览缓存；Android 还会清理遗留的临时导入文件和 WebView 网络缓存。**已导入模型、仓库配置、Token、收藏与界面设置会保留**，GitHub 模型再次打开时需联网下载。

导入、下载或批量缩略图任务进行中时需先等待任务完成。桌面端也会阻止清理前已开始的 GitHub 后台请求重新写入缓存。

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

## Android 独立应用

Android 版使用 **原生 Java + WebView**，随 APK 提供全部渲染运行时，不依赖电脑、Node.js 服务、Electron 或 Python。本机导入与已完整缓存的模型可离线使用；连接 GitHub、扫描和首次下载需要联网。

### 功能与手机适配

- **系统文件导入**：支持选择完整目录、ZIP 或多个文件，复制到应用内部存储，保留原始文件。带子目录的模型建议选择完整目录或保留目录结构的 ZIP。
- **离线模型库**：支持 Live2D Cubism 2 / 3 / 4 / 5、Spine 3.8 / 4.0 / 4.1 / 4.2；模型、收藏和缩略图在重启后保留，卸载应用会删除内部模型库。
- **GitHub 接入**：支持公开库、Token 私有库、默认 / 指定分支、子目录和 Git LFS。索引固定到扫描时的提交，完整下载后才标记为已缓存；重新扫描到新提交后需下载对应版本。
- **息屏下载**：单模型和整仓下载交由 Android 原生前台服务执行，下载期间持有 CPU 唤醒锁，通知栏显示进度并可在当前模型完成后停止。回到应用会恢复进度显示；请允许下载通知。系统强制停止或后台时限中断后，可重新发起下载，已完整缓存的模型会复用。
- **凭据保护**：Android Token 使用 Android Keystore 的 AES-GCM 密钥加密，前端仅显示掩码；LFS 文件验证长度与 SHA-256，跨域重定向不会自动转发仓库认证头。
- **手机交互**：底部切换预览、资源库 / 导入和动作 / 参数；支持单指拖动、双指缩放、双击复位及通过系统保存对话框导出 PNG。
- **可读性调整**：主文字 16px、说明文字 14px，主要按钮与输入框触摸高度至少 44px；设置页使用横向标签，适配窄屏与横竖屏。
- **导入限制**：单次最多 5000 个文件，单文件 250 MB，复制 / 解压后合计 512 MB；流式导入会校验越界路径、重复文件和容量，成功识别模型后才加入模型库。

Android 当前不提供任意远程 URL 扫描、UnityFS 解包、Python 批量整理及动作文件重命名，也不包含示例模型；可导入自己的模型或连接 GitHub 仓库获取资源。

### 构建与安装

需要 Android 8.0+ 设备、可用的 Android System WebView 与 OpenGL ES 2.0。构建环境需要 **JDK 17+、Android SDK Platform 36、Build Tools 36.0.0+ 和 Node.js**。

```powershell
$env:JAVA_HOME = 'D:\Program Files\Android\Android Studio\jbr'
$env:ANDROID_SDK_ROOT = 'D:\Android\Sdk'
npm run build:apk
```

输出为 `dist/AssetViewer-1.0.0-android-offline-debug.apk`，使用本地自动生成的开发密钥签名，可直接安装测试。保留 `android/debug.keystore` 可覆盖升级同一开发版并保留数据；APK、密钥、用户数据和构建缓存均不提交到 Git。

正式签名可设置 `APK_KEYSTORE`、`APK_KEY_ALIAS`、`APK_STORE_PASSWORD` 和可选的 `APK_KEY_PASSWORD`，再运行 `npm run build:apk:release`。此渠道生成 APK，当前不生成 AAB；`npm run build:all` 仍只构建 macOS 与 Windows。

### 共用代码与更新方式

Android 与桌面共用 `public/` 中的页面、主要交互、翻译和渲染引擎。修改这些文件后，执行 `npm run build:apk` 会自动将最新资源复制进 APK；手机上已安装的版本需要重新安装更新，不会自动同步。

Android 的文件访问、GitHub、凭据与缓存由 Java 层实现，手机布局由 `public/css/android.css` 单独适配。修改桌面 `server.js` 或 Electron 功能时，需要按功能另行适配 Android 原生层。完整说明见 [Android 文档](android/README.md)。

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
├── android/
│   ├── AndroidManifest.xml        # Android 权限、最低版本与应用版本号
│   ├── src/com/assetviewer/android/ # WebView 容器、本机模型库、GitHub/LFS 与 Keystore
│   ├── res/                      # Android 图标资源
│   ├── tests/                    # JVM 业务检查与 Android 接口测试替身
│   └── README.md                 # APK 构建、签名、使用与验证说明
├── lib/
│   ├── scanner.js                 # 本地 Live2D / Spine 递归扫描器
│   ├── github.js                  # GitHub API 扫描、Git LFS 解析与精准缓存管理
│   ├── github-model-references.js # 完整下载所需的模型与共享资源引用解析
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
│   ├── css/android.css            # Android 字号、触摸控件与横竖屏布局
│   ├── js/                        # app.js / live2d-engine.js / spine-engine.js / i18n.js
│   ├── js/native-offline.js       # Android 异步 API 桥接、文件选择与双指缩放
│   └── vendor/                    # 随仓库内置的 Live2D / Spine 3.8–4.2 / Pixi / JSZip 运行时
└── scripts/
    ├── export-bundle-assets.py    # UnityPy 批量解包整理脚本
    ├── export-cubism-motions.js   # Cubism 动作导出与运行时校验辅助脚本
    ├── verify-spine-exports.js    # Spine 导出结果自动化校验脚本
    ├── fetch-samples.js           # 内置示例模型下载脚本
    ├── test-unityfs.js            # UnityFS 引擎与接口集成测试
    ├── test-github.js             # GitHub 私有库与缓存集成测试
    ├── test-github-download-all.js # 完整下载、全缓存清理与数据保留检查
    ├── build-apk.js               # Android 资源同步、编译、签名与包校验
    ├── test-android.js            # JVM 本机模型库与 GitHub 逻辑检查
    └── test-android-ui.js         # 手机布局、下载确认与缓存清理界面验证
```

</details>

---

## 自动化测试

```bash
# 测试 UnityFS 解析（LZ4 / DXT5 / RGBA32 / ASTC / 原生 Cubism 动作）与 /api/unityfs/* 接口
node scripts/test-unityfs.js

# 测试 GitHub 仓库扫描、Token 脱敏、本地磁盘缓存与清理接口
node scripts/test-github.js

# 使用模拟下载响应，验证完整资源、共享引用、清缓存与用户数据保留
npm run test:github-download-all

# Android 本机模型库、路径与容量限制、GitHub/LFS 和离线缓存逻辑
npm run test:android

# 桌面 Chromium 中验证手机横竖屏、仓库下载弹窗、停止/失败与清缓存流程
npm run test:android:ui

# 可选联网检查：读取官方公开 Spine 仓库，下载模型并验证断网重开
npm run test:android:github-live
```

Android 的 JVM 检查使用 Android 接口测试替身；首次运行需要下载带固定 SHA-256 校验的 JSON 测试依赖。界面检查需先执行 `npm run build:apk`，可通过 `CHROME_PATH` 指定 Chrome；截图及测试依赖位于已忽略的 `android/build/`。

当前已验证 APK 编译、签名和对齐、本机模型库与 GitHub 逻辑、真实公开仓库下载及断网重开，并检查手机横竖屏、批量下载与缓存清理界面。私有库和 LFS 使用模拟响应验证；尚未连接 Android 真机，Keystore、系统文件选择、设备渲染与截图保存等仍需真机验收。
