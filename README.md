<div align="center">

# AssetViewer

**Live2D · Spine · UnityFS 多引擎模型预览与解包工作台**

[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.12-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Electron](https://img.shields.io/badge/Electron-45.5-47848F?logo=electron&logoColor=white)](https://www.electronjs.org/)
[![Live2D](https://img.shields.io/badge/Live2D-Cubism%202%20~%205-FF6F91)](#多引擎渲染与交互)
[![Spine](https://img.shields.io/badge/Spine-3.8%20~%204.2-FF9F1C)](#多引擎渲染与交互)
[![Platform](https://img.shields.io/badge/Platform-macOS%20%7C%20Windows%20%7C%20Web%20%7C%20Android-3B82F6)](#android-独立应用)

参考 [l2d.su](https://l2d.su/) 的三栏卡片工作台设计，基于 **Node.js (Express) + 原生 HTML/CSS/JS + PixiJS + Spine WebGL + Electron** 构建，一站式支持本地模型、远程直链、GitHub / Codeup / Gitee 仓库、Git LFS 与 UnityFS Bundle 解包预览。

[桌面设计](#桌面端界面设计) · [核心能力](#核心能力) · [快速开始](#快速开始) · [快捷键](#快捷键速查) · [Android](#android-独立应用) · [桌面端打包](#桌面端打包) · [目录结构](#项目结构) · [自动化测试](#自动化测试)

</div>

---

## 桌面端界面设计

桌面端采用三栏卡片工作台：左侧管理模型来源，中间实时预览，右侧检视动作与参数。下图为界面结构与交互入口的设计示意，角色轮廓仅作占位。

<p align="center">
  <img src="docs/desktop-ui-design.png" alt="AssetViewer 桌面三栏工作台设计示意：左侧资源库、中间实时预览舞台、右侧动作与参数面板" width="100%" />
</p>

- **左侧资源区**：切换模型入口、本地资源库、AssetsStudio 与模型文件结构；支持目录 / ZIP 导入、搜索筛选及 GitHub / Codeup / Gitee 仓库接入。
- **中间预览舞台**：Live2D / Spine 实时渲染，支持拖动、缩放、背景切换、播放控制、全屏与 PNG 截图。
- **右侧检视区**：切换动作、表情 / 皮肤、参数 / 插槽等面板；Live2D 动作高亮原地更新，持续循环时也可直接切换。

设计图源文件见 [desktop-ui-design.svg](docs/desktop-ui-design.svg)。Android 的画廊与触摸交互设计见 [Android 独立应用](#android-独立应用)。

---

## 核心能力

| 模块 | 能力摘要 |
| :--- | :--- |
| **Live2D 渲染** | Cubism 2.1 / 3 / 4 / 5 · 智能画布裁切自适应 · 旋转多边形触摸框 · 动作循环与后台预热 · 动作文件名一键整理 |
| **Spine 渲染** | Spine 3.8 / 4.0 / 4.1 / 4.2 自动版本隔离 · 降采样贴图与 `rotate:270` UV 校正 · PMA 自动探测与自定义着色器 |
| **资产来源** | 拖拽上传（目录 / 多文件 / ZIP）· 本地磁盘挂载 · 远程 CORS 代理扫描 · GitHub / Codeup / Gitee 私有与公开仓库 · Git LFS · 系统代理 |
| **UnityFS 解包** | 纯 JS `AssetsStudio` 即时预览（含 ASTC & 原生 Cubism 动作曲线）· Python `UnityPy` 递归批量整理与断点续跑 |
| **工作台管理** | 左中右三栏分区 · 列表 / 文件夹目录树 · `160×160` WebP 真实头像 · 精准清缓存与安全移除（带二次确认） |
| **Android 独立应用** | Android 8.0+ · 画廊封面流与悬浮快捷动作条 · 原生沉浸全屏预览 · 实时导入进度（单次 8 GB / 5 万文件）· 后台息屏下载与批量缩略图 |
| **批量下载与缓存管理** | 连接仓库后询问是否下载全部模型 · 下载进度与失败提示 · 完成当前模型后停止 · 设置内确认清除全部缓存 |

---

### 多引擎渲染与交互

#### Live2D（Cubism 2.1 / 3 / 4 / 5）
- **智能自适应取景**：自动排除画布外的 `Touch*` / `HitArea*` 触发区与游离特效，并按作者画布边界裁切，兼顾立绘紧致居中与带视差背景的动态 CG 满幅展示。
- **交互触摸框与动作循环**：点击画布右侧 **手指图标**（或按 `H`）叠加显示全部可点击区域（兼容标准 `HitAreas` 与 `.moc3` 内置 `TouchHead` / `TouchBody` / `TouchSpecial` / `TouchDrag*` / `TouchIdle*` 网格），按真实顶点凸包绘制随动画旋转的彩色边框，悬停预告动作、点击直接触发；动作列表选中项支持持续循环，触摸动作播完自动回到选中动作。
- **长动作求值与高频切换优化**：通过 `scripts/copy-vendor.js` 自动为内置 `pixi-live2d-display` 的 Cubism 4 曲线求值打补丁（改为 `O(log N)` 二分查找并消除无结束下标的 `points.slice()` 全数组拷贝），显著提升数十秒 60 FPS 烘焙长动作的播放帧率；桌面与 Android 端动作切换改为原地更新按钮高亮，同一动作循环重播不重建 DOM，避免极短静态姿势动作（如 `0.02s`）吞掉点击事件导致无法切换动画。
- **精细控制与命名整理**：支持波形进度条、表情切换、全参数滑块/数值/单项与全部重置、部件透明度显隐、眼神跟随、呼吸/眨眼开关；本地 Cubism 3+ 模型支持一键清理 Unity 解包残留的动作文件名 ObjectID 后缀（原子写回并自动回滚保护）。

#### Spine（3.8 / 4.0 / 4.1 / 4.2）
- **多版本自动嗅探与隔离**：读取 `.skel` / `.json` 头部精确识别版本并隔离加载对应本地 WebGL 运行时（内置 `Spineboy 4.2` 与 `Raptor38 3.8` 示例）。
- **Spine 3.8.75 兼容预览**：WebGL 预览可直接读取该版本的原始骨骼文件，按 UTF-8 匹配图集中的附件名称。
- **手游 / Unity 资产兼容**：自动校正降采样贴图（如 `.atlas` 声明 `4096×2048` 而实际 PNG 为 `2048×1024`）及 `rotate:270` 旋转区域 UV 偏移。
- **PMA 预乘自动探测**：读取 `.atlas` 中的 `pma` 标记，未声明时采样贴图透明边缘像素自动判断，并通过自定义 `u_straightAlpha` 片段着色器保障非预乘贴图在 Multiply / Screen 混合模式下准确显示，支持随时手动切换。
- **完整动画检视**：播放/暂停、循环、`0.2x–2.0x` 倍速调节、实时进度条、皮肤切换、插槽显隐与透明度、骨骼与网格调试渲染。

---

### 资产来源与远程仓库

- **本地拖拽与持久化导入**：支持拖入或选择 **模型目录 / 多个文件 / ZIP 压缩包**（磁盘暂存原子导入，保留目录结构并显示上传进度；单目录可超过 500 个文件，单文件上限 250 MB），也支持浏览器内存临时直载。
- **本地磁盘目录挂载**：在「设置 → 本地目录」中添加任意本机绝对路径，递归扫描并统一索引。
- **远程 URL 代理扫描**：内置 `/proxy/...` 跨域代理，支持远程模型入口直链与目录页索引扫描。
- **GitHub 私有 / 公开仓库接入**（「设置 → 远程仓库 → GitHub」）：
  - 支持 `owner/repo`、仓库链接或带分支/子目录的 URL；Token 仅保存于本机 `data/state.json`（已忽略提交，前端仅展示掩码），推荐使用单仓库 `Contents: Read-only` 权限的 **Fine-grained PAT**。
  - **系统代理与 Git LFS 透明支持**：自动识别环境变量及 macOS（`scutil --proxy`）/ Windows 注册表系统代理建立 HTTPS `CONNECT` 隧道，具备 45 秒卡死保护与 `Content-Length` 完整性校验；遇到 **Git LFS** 指针文件（如 `bungaku-moe/AzurLaneLive2D`）自动通过 Git LFS Batch API / `media.githubusercontent.com` 拉取真实二进制文件。
  - **首帧快开 + 动作后台预热**：首帧仅 4 路并发拉取核心文件（带字节级进度条与网速显示），模型出图后自动以 6 路并发 + `gzip/br` 压缩（JSON 体积缩小 8–14 倍）按触摸/常用优先顺序后台静默预热全部 `.motion3.json` 动作包，切换模型自动中止。

#### Codeup 与 Gitee 接入（桌面 / Android）

桌面与 Android 现已支持 **Codeup 私有库扫描、个人访问令牌认证与 Git LFS 下载**。进入「设置 → 远程仓库」选择 Codeup，填写中心版组织 ID，或 Region 实例接入点；LFS 还需填写 Git 用户名。桌面端 Codeup 请求默认**强制直连（`bypassProxy`）**，避免系统代理误路由阿里云域名导致 `404`；Region 版直接粘贴 `.git` 克隆地址返回 `404` 时会自动回退调用仓库列表接口解析数字仓库 ID（桌面与 Android 同步支持），报错信息也会直接展示实际失败路径与平台错误码。普通文件上限 32MiB，LFS 单文件上限 1GiB；配置步骤、读取权限及验证范围见 [Codeup 接入说明](docs/codeup.md)。

也支持 **Gitee（码云）渠道**：公开库免 Token、私人令牌私有库、分支 / 子目录扫描、固定提交下载与离线缓存，沿用连接后的全部下载询问和缓存管理。LFS 使用标准 Batch 协议、Git 用户名与 Token 认证，并校验长度和 SHA-256；需仓库已开通 LFS 且配额可用。详见 [Gitee 接入说明](docs/gitee.md)。

| 平台 | 仓库与认证配置 | LFS 配置 |
| :--- | :--- | :--- |
| GitHub | `owner/repo` 或仓库链接；公开库可不填 Token，私有库推荐单仓库 Contents 只读 PAT | 自动识别指针并下载实体文件 |
| Codeup | 仓库 ID、完整路径或 HTTPS 克隆地址；中心版组织 ID / Region 接入点；个人访问令牌必填 | Git 用户名、仓库读取权限 |
| Gitee | `owner/repo` 或 `https://gitee.com/owner/repo.git`；公开库可不填 Token，私有库需 `projects` 权限私人令牌 | 仓库已开通 LFS 且配额可用；认证时需 Git 用户名与 Token |

Codeup / Gitee 的扫描与资源下载固定到提交，缓存按提交隔离；重扫发现新提交后需下载新版本。两者普通文件上限为 32MiB、LFS 单文件上限为 1GiB，另受服务自身限制约束。超过 10GB 的整个模型库可按模型分批下载。Android 使用 Keystore 加密保存 Token，桌面版保存在本机 `data/state.json`，未做磁盘加密；前端仅获得掩码。认证请求限制目标域名，对象下载校验长度和 SHA-256，不自动向对象主机转发仓库 Token。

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

- **左侧竖向导航栏与自定义项目（桌面 / Web）**：新增类似 `l2d.su` 的 `54px` 竖向图标栏，集成侧边栏折叠、四大模式直达图标与用户自定义 **项目（Projects）** 集合区。点击 `+` 创建项目（支持自定义名称、简称、上传最大 2 MB 图标及绑定本地目录 / 远程仓库），支持项目图标**拖拽排序**、**右键编辑/删除**（仅删分类配置，不删磁盘文件），以及在任意模型卡片或文件夹上右键 **「添加到项目…」** 快速归类；数据持久化于 `data/state.json`（图标存于 `data/project-icons/`）。
- **卡片分区布局**：左侧四模式切换（入口 / 资源库 / AssetsStudio / 文件清单）、中间 WebGL 舞台 + 右侧悬浮工具条 + 可拖拽调高的毛玻璃 **`快捷面板`**、右侧可折叠全高模型检视面板。
- **高效资源库**：顶部搜索与类型筛选（`全部 / Live2D / Spine / GitHub / 已缓存 / 收藏`）固定置顶；提供分批加载的 **`列表`**、可展开收起的 **`文件夹`** 目录树，以及每行两张卡片、名称位于图片下方的 **`缩略图`** 视图。
- **模型左右切换**：加载模型后，使用中央预览区顶部工具栏右侧的左右箭头，按左侧资源库当前显示的顺序切换。搜索与筛选会更新切换范围，折叠的文件夹会跳过，首尾停在边界。
- **收藏备份**：在资源库切换至「收藏」，可导出或导入文件夹和 ZIP。备份根目录含 `favorites.txt` 和 `favorites.json`，模型入口及引用的贴图、动作等资源在 `models/`，已生成的缩略图在 `thumbnails/`。清单的路径从备份根目录起算，TXT 也可选择仅列出文件名。导入新版备份会同时添加模型、收藏和缩略图。旧版仅含清单和缩略图的备份仍可用于恢复已入库模型。
- **预览左右切换**：从「资源文件清单」或 AssetsStudio 的「目录」打开预览后，点击弹窗标题栏的左右箭头切换上一项或下一项。切换沿用打开预览时的可见列表顺序，AssetsStudio 以当时的搜索和类型筛选结果为准，只在显示的前 200 项内切换。首项禁用左箭头，末项禁用右箭头，只有一项时两个箭头都禁用。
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

### Windows 一键启动

安装 Node.js `>= 22.12.0`（含 npm，并确保两者均可从 `PATH` 调用），先在项目根目录执行 `npm install` 安装依赖。然后双击项目根目录下的 [Start-AssetViewer.bat](Start-AssetViewer.bat)，脚本会启动本地 Web 服务（默认地址为 `http://127.0.0.1:3000`，可通过 `HOST` 和 `PORT` 环境变量配置），并在确认服务就绪后用系统默认浏览器打开页面。

在启动服务的 CMD 窗口点击关闭按钮或按 `Ctrl+C`，服务会停止并释放端口。同一工作区的服务已在运行时，再次启动会复用该实例并直接打开页面，关闭这次的启动窗口不会停止已有服务。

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

新增 **Unity 2022.3.62f3 原生 Android 迁移工程**，位于 [`unity/AssetViewerUnity`](unity/AssetViewerUnity)。界面使用 UI Toolkit，模型使用 Unity 原生 Cubism / Spine 渲染，复用 Android 的导入、仓库、Keystore 与后台下载模块，不使用 WebView。项目结构、构建方法、功能矩阵和未完成的 Cubism 2.1 兼容范围见 [Unity 工程说明](unity/README.md)；原 Android APK 构建流程保持独立。

Android 版使用 **原生 Java + WebView**，随 APK 提供全部渲染运行时，不依赖电脑、Node.js 服务、Electron 或 Python。本机导入与已完整缓存的模型可离线使用；连接 GitHub、扫描和首次下载需要联网。

<p align="center">
  <img src="docs/android-ui-design.jpg" alt="Android 界面设计（画廊封面流 + 悬浮快捷动作条 + 背景工具弹层）" width="100%" />
</p>

### 界面设计与交互体验

- **模型画廊首页（封面流 + 文件夹双视图）**：默认暗紫画廊风格（支持一键切换浅色外观），顶部集成 `+ 导入`、`仓库` 与设置入口；手机双列、平板三列、横屏四列自适应固定高度海报网格，开启 `content-visibility` 与轻量缩略图异步加载（画廊不解码原始 4K 贴图图集），多模型滑动流畅不重叠；可随时切至「文件夹」树形视图并按子文件夹批量清缓存。
- **全屏舞台 + 悬浮快捷动作条**：去掉传统多行顶栏与竖排侧边条，画布底部悬浮横向滑动 **快捷动作胶囊条**，单手点选即可切换 Live2D 动作 / Spine 动画，不遮挡角色；底部 5 键胶囊栏直达 `动作`、`表情/皮肤`、`背景`、`截图`、`参数/插槽`。
- **半屏操控抽屉与可视化舞台工具**：打开模型操控或「背景与舞台工具」时以半屏圆角抽屉弹出，上半屏角色保持实时预览与拖拽缩放；工具面板提供 5 种可视化背景色块（雾蓝 / 深邃夜 / 浅色 / 透明格 / 绿幕）、眼神跟随 / 呼吸眨眼 / 热区调试 / PMA 开关与 PNG 截图导出。
- **原生沉浸全屏预览**：舞台右上角与工具面板均提供 **「全屏预览」** 按钮，一键隐藏全部悬浮 UI 并调用 Android 原生 `WindowInsetsController` / `IMMERSIVE_STICKY` 隐藏系统状态栏与导航栏，右上角保留半透明「退出全屏」胶囊；系统返回键/侧滑手势支持逐层退回（关闭弹窗 → 退出全屏 → 收起抽屉 → 返回画廊）。
- **画廊批量生成缩略图**：在画廊页点击「生成缩略图」时，后台自动挂载真实尺寸 WebGL 画布逐个渲染并截取 `160×160` WebP 角色头像，实时更新画廊封面，支持随时停止并自动释放显存。

### 导入、离线库与后台下载

- **系统文件导入与实时进度**：支持选择完整目录、ZIP 或多选文件复制到应用内部存储；导入时弹出全局进度卡片，实时显示当前阶段（复制 / 解压 / 扫描 / 写入）、已处理文件数、字节大小与当前文件名。
- **大容量导入与下载限额**：本机导入上限为单次最多 **50,000 个文件**、单文件 **1 GB**、复制/解压后合计 **8 GB**（流式校验越界路径与重复文件，识别成功后再发布）；GitHub 模型单文件上限 **1 GB**、单模型 **4 GB**。
- **离线模型库与批量清缓存**：支持 Live2D Cubism 2 / 3 / 4 / 5、Spine 3.8 / 4.0 / 4.1 / 4.2；模型、收藏和缩略图重启保留；支持单模型、子文件夹批量清缓存（`POST /api/models/clear-cache-batch`）与设置内一键清除全部缓存。
- **远程仓库接入与息屏下载**：支持 GitHub / Codeup / Gitee（各平台配置要求见上文）、Token 私有库（Android Keystore AES-GCM 加密保存）、分支/子目录与 Git LFS（长度与 SHA-256 校验）。下载队列由 `DownloadService` 独立线程与前台服务执行（持唤醒锁、通知栏进度与「完成当前模型后停止」），不阻塞本地界面操作，并在下载期间自动保护缓存/仓库写操作；重启恢复历史已结束任务时不会重复弹出完成提示。

Android 当前不提供任意远程 URL 扫描、UnityFS 解包、Python 批量整理及动作文件重命名，也不包含示例模型；可导入自己的模型或连接 GitHub / Codeup / Gitee 仓库获取资源。

### 构建与安装

需要 Android 8.0+ 设备、可用的 Android System WebView 与 OpenGL ES 2.0。构建环境需要 **JDK 17+、Android SDK Platform 36+（如 `android-36` / `android-37.0`）、Build Tools 36.0.0+ 和 Node.js**；脚本会自动探测本机 JDK（含 macOS `/usr/libexec/java_home` / `PATH`）、Android SDK 与系统代理。

```bash
# macOS / Linux（已安装 Android SDK 与 JDK 时可直接运行）
npm run build:apk

# Windows PowerShell（按需指定路径）
# $env:JAVA_HOME = 'D:\Program Files\Android\Android Studio\jbr'
# $env:ANDROID_SDK_ROOT = 'D:\Android\Sdk'
# npm run build:apk
```

输出为 `dist/AssetViewer-1.0.0-android-offline-debug.apk`，使用本地自动生成的开发密钥签名，可直接安装测试。保留 `android/debug.keystore` 可覆盖升级同一开发版并保留数据；APK、密钥、用户数据和构建缓存均不提交到 Git。

正式签名可设置 `APK_KEYSTORE`、`APK_KEY_ALIAS`、`APK_STORE_PASSWORD` 和可选的 `APK_KEY_PASSWORD`，再运行 `npm run build:apk:release`。此渠道生成 APK，当前不生成 AAB；`npm run build:all` 仍只构建 macOS 与 Windows。

### 共用代码与更新方式

Android 与桌面共用 `public/` 中的页面、主要交互、翻译和渲染引擎。修改这些文件后，执行 `npm run build:apk` 会自动将最新资源复制进 APK；手机上已安装的版本需要重新安装更新，不会自动同步。

Android 的文件访问、GitHub / Codeup / Gitee、凭据与缓存由 Java 层实现，手机布局由 `public/css/android.css` 单独适配。修改桌面 `server.js` 或 Electron 功能时，需要按功能另行适配 Android 原生层。当前 APK 构建版本号为 **8**，使用相同本地开发签名时可覆盖安装保留数据。完整说明见 [Android 文档](android/README.md)。

---

## Google Play 上架素材

素材集中在 [google-play-assets/](google-play-assets/README.md)，包括中英文各五张 1080×1920 商店图、512px 商店图标与 1024px 母版、中英文 1024×500 宣传横幅、商店文案、隐私政策和支持页草稿，以及审核访问说明、演示模型和提审清单。

另提供 [五款图标候选对比](google-play-assets/icon-concepts/README.md)：3D 潮玩、全息玻璃、动漫珐琅、钛金属科技、立体折纸。原图和生成提示词均保留，尚未替换当前正式图标。

发布前需完成真实开发者及支持邮箱配置、隐私政策公开托管与应用内入口、正式 AAB / 上传签名、运行时许可核对及真机测试，详见 [发布清单](google-play-assets/release/launch-checklist.md)。素材已准备不代表安装包已具备提审条件。

```bash
node google-play-assets/source/validate-assets.js  # 校验图片与文案，更新素材清单
node google-play-assets/source/pack-assets.js      # 重建素材整包 ZIP
```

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
│   ├── state.json          # 远程仓库配置与 Token、收藏、挂载目录、隐藏项
│   ├── github-cache/       # GitHub / Codeup / Gitee 模型与动作缓存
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
│   ├── src/com/assetviewer/android/ # WebView 容器、沉浸全屏、本机模型库、GitHub/LFS、前台下载与 Keystore
│   ├── res/                      # Android 图标资源
│   ├── tests/                    # JVM 业务检查与 Android 接口测试替身
│   └── README.md                 # APK 构建、签名、使用与验证说明
├── docs/
│   ├── desktop-ui-design.svg      # 桌面三栏工作台设计图源文件
│   ├── desktop-ui-design.png      # README 桌面设计图
│   └── android-ui-design.jpg      # Android 界面设计图（方案 C：画廊封面流 + 悬浮快捷动作条）
├── lib/
│   ├── scanner.js                 # 本地 Live2D / Spine 递归扫描器
│   ├── github.js                  # GitHub API 扫描、Git LFS 解析与精准缓存管理
│   ├── codeup.js                  # Codeup 中心 / Region 扫描、令牌认证与 LFS 下载
│   ├── gitee.js                   # Gitee API v5 公开 / 私有库扫描与 LFS 下载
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

# Codeup / Gitee 扫描、认证、LFS 校验、缓存版本隔离与整模型下载
npm run test:codeup
npm run test:gitee

# 可选：真实 Gitee 公开库元数据、提交、目录树与文件读取
node scripts/test-gitee.js --live

# Android 本机模型库、路径与容量限制、三种仓库 / LFS 和离线缓存逻辑
npm run test:android

# 桌面 Chromium 中验证手机横竖屏、仓库下载弹窗、停止/失败与清缓存流程
npm run test:android:ui

# 可选联网检查：读取官方公开 Spine 仓库，下载模型并验证断网重开
npm run test:android:github-live
```

Android 的 JVM 检查使用 Android 接口测试替身；首次运行通过内置代理模块下载带固定 SHA-256 校验的 JSON 测试依赖。界面检查需先执行 `npm run build:apk`，会自动探测 Windows / macOS / Linux 本机 Chrome（也可用 `CHROME_PATH` 覆盖）；截图及测试依赖位于已忽略的 `android/build/`。

当前已验证 APK 编译、签名和对齐、本机模型库与 GitHub/LFS 逻辑、子文件夹批量清缓存、实时导入进度弹层、画廊批量生成缩略图、手机/平板多卡片画廊无重叠布局、原生沉浸全屏预览、批量下载与缓存清理界面。

Codeup / Gitee 新增测试覆盖私有令牌隔离、分支与子目录扫描、LFS 长度 / SHA-256 失败、失败重试、离线重开与新提交缓存隔离；Android JVM 回归共 524 项检查通过，移动界面测试验证平台切换、配置提交、全部下载确认与令牌掩码。真实 Gitee 公开库扫描和文件读取已验证；Codeup 真实连接、两平台真实私有库 / LFS 及 Android 真机仍待验收。Google Play 隐私政策草稿与数据安全核对笔记已同步新增渠道的数据流。
