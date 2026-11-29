# AssetViewer — Live2D / Spine / UnityFS 模型预览工作台 (Node.js + HTML + Electron)

参考 [l2d.su](https://l2d.su/) 的交互与卡片分区工作台设计，基于 **Node.js (Express) + 原生 HTML/CSS/JS + PixiJS + pixi-live2d-display + Spine WebGL + Electron** 构建的本地/远程/GitHub 私有库多引擎模型预览与解包应用。

---

## 核心功能

### 1. 多引擎渲染与自动适配
- **Live2D Cubism 3 / 4 / 5**（`.model3.json`）与 **Live2D Cubism 2.1**（`.model.json`），支持紧致包围盒自适应缩放。
- **Spine 3.8 / 4.0 / 4.1 / 4.2**（`.json` / 二进制 `.skel` + `.atlas`）：
  - 自动嗅探骨架精确版本并按需加载对应的本地 WebGL 运行时。
  - 自动校正手游/Unity 降采样贴图（如 `.atlas` 声明 `4096×2048` 而实际 PNG 为 `2048×1024`）及 `rotate:270` 旋转区域 UV 偏移，避免模型拼接错乱。

### 2. 模型入口与资产来源
- **本地拖拽与导入**：支持拖拽或选择 **模型目录**、**多个文件** 或 **ZIP 压缩包**（服务端自动解压并建立索引，也支持浏览器内存直载）。
- **本地磁盘目录挂载**：在「设置 → 本地目录」中挂载磁盘任意绝对路径，递归扫描并管理本地模型库。
- **远程模型与目录扫描**：Node.js 内置 CORS 代理 `/proxy/...`，支持远程 `.model3.json` / `.model.json` / Spine 直链与远程目录索引扫描。
- **GitHub 私有 / 公开仓库接入**（「设置 → GitHub 私有库」）：
  - 支持 `owner/repo`、仓库 URL 或带分支/子目录的网页链接，凭据 Token 仅保存在本机 `data/state.json`（已加入 `.gitignore`，前端仅显示掩码）。
  - 推荐使用只授权单仓库 `Contents: Read-only` 权限的 **Fine-grained Personal Access Token**。
  - 单次 Git Trees API 请求即可递归扫描上百个模型，并通过 `/gh-raw/` 认证代理 + 并发预取（带实时进度提示）+ 同文件下载去重 + 本地磁盘缓存（`data/github-cache/`）实现二次打开秒开，支持随时重扫与清空缓存。
- **本地 UnityFS 解析器（AssetsStudio 模式）**：
  - 纯 Node.js 实现、零原生 C++ 依赖，支持拖入 `.bundle`、`.ab`、`.unity3d`、无扩展名未加密 `UnityFS` 及独立 `SerializedFile`。
  - 支持 `None` / `LZ4` / `LZ4HC` / `LZMA` 块解压、`CAB-*` TypeTree 解析与 `.resS` 流式贴图关联。
  - 内置纯 JS `Texture2D` 解码与 PNG 编码（自动 Y 轴翻转），支持 `RGBA32`、`ARGB32`、`BGRA32`、`RGB24`、`Alpha8`、`R8`、`RGB565`、`RGBA4444`、`ARGB4444`、`DXT1`、`DXT5`、`ETC_RGB4`、`ETC2_RGB`、`ETC2_RGBA8`。
  - 提供 **`识别模型`**（自动组装 Live2D/Spine，支持一键导入本地库并预览或导出标准 ZIP）、**`目录`**（筛选、PNG/JSON 预览与单项下载）、**`层级`**（可折叠 `GameObject / Transform` 树）三个视图。

### 3. 三栏工作台、目录树与角色缩略图
- **左—中—右三栏卡片分区布局**（可在设置中切换「页面分区布局」）：
  - **左侧栏**：模型入口、本地资源库、AssetsStudio、模型文件结构四种模式自由切换。
  - **中间预览区**：顶部工具栏 + WebGL 舞台 + 画布右侧浮动工具条 + 可拖拽/调高的浮动毛玻璃 **`快捷面板`**。
  - **右侧独立检视面板**：全高展示当前模型信息及控制面板，支持一键横向折叠为窄条。
- **本地资源库增强**：
  - 支持搜索、`全部 / Live2D / Spine / GitHub / 已缓存 / 收藏` 筛选及实时缓存数量角标。
  - 支持 **`列表`**（分批加载）与 **`按文件夹`** 两种视图切换；目录树支持自动合并单层空目录、一键 `展开` / `折叠` 与搜索自动展开。
- **真实角色缩略图系统**：
  - 首次加载渲染出模型画面后，自动智能裁剪角色主体（全身角色自动偏向上半身/脸部）生成 `160×160` WebP 微型头像（约 5~10 KB）持久化保存至 `data/thumbnails/`。
  - 画布右侧工具条提供 **「将当前视角设为模型缩略图」** 按钮，可滚轮放大对准脸部后手动更新封面。
  - 资源库提供 **「生成缩略图」** 按钮，可一键为所有本地与已缓存模型批量生成真实角色头像。

### 4. 交互与界面定制
- **Live2D 控制**：动作列表（含波形与实时进度条）、表情切换、全部参数滑块/数值/单项与全部重置、部件透明度与显隐、鼠标眼神跟随、呼吸/眨眼开关、点击触摸区域触发动作、触摸区域框叠加显示。
- **Spine 控制**：动画播放/暂停、循环、`0.2x–2.0x` 倍速调节、进度条、皮肤切换、插槽透明度/显隐、PMA 预乘切换、骨骼与网格调试渲染。
- **通用工具**：滚轮以指针为中心缩放、拖拽平移、双击/快捷键 `R` 还原视图、`H` 触摸区/骨骼调试、`S` 导出 PNG 截图、`F` 网页全屏、`Space` 暂停/恢复 Spine；支持雾蓝/透明棋盘/深色/浅色/绿幕/自定义背景、浅色/深色主题与 `CN / EN / JP` 多语言切换。

---

## 快速启动

```bash
npm install

# 准备前端离线运行时（将 node_modules 中的 Pixi/Live2D/Spine/JSZip 复制到 public/vendor/）
npm run prepare:vendor

# 可选：下载内置 Live2D (Hiyori, Haru) 与 Spine (Spineboy) 示例模型
node scripts/fetch-samples.js

npm start
```

启动后访问 `http://localhost:3000`。

> 注：`public/vendor/` 目录已在 `.gitignore` 中忽略；如从 Git 仓库全新克隆，除运行 `npm run prepare:vendor` 外，还需将 `live2dcubismcore.min.js`、`live2d.min.js` 及 `spine/spine-webgl-3.8.js`、`spine-webgl-4.0.js`、`spine-webgl-4.1.js` 放入 `public/vendor/` 目录。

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
