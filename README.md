# AssetViewer — Live2D / Spine 模型预览器 (Node.js + HTML)

参考 [l2d.su](https://l2d.su/) 的交互与卡片分区工作台设计，基于 **Node.js (Express) + 原生 HTML/CSS/JS + PixiJS + pixi-live2d-display + Spine WebGL** 构建的本地与远程模型预览器。

## 核心功能

- **多引擎支持**：
  - **Live2D Cubism 3 / 4 / 5** (`.model3.json`) 与 **Live2D Cubism 2.1** (`.model.json`)
  - **Spine 4.0 / 4.1 / 4.2** (`.json` / `.skel` + `.atlas`)，自动识别骨骼版本并加载对应 WebGL 运行时
- **模型入口与导入**：
  - 拖拽或选择 **模型目录**、**多个文件** 或 **ZIP 压缩包**（服务端自动解压并建立索引，也支持浏览器内存直载）
  - **远程模型与目录扫描**：Node.js 内置安全代理 `/proxy/...`，绕过浏览器 CORS 限制，支持直链和目录索引扫描
  - **本地目录挂载**：在设置中挂载磁盘任意绝对路径，递归发现并管理本地模型库
- **检视与交互**：
  - **侧边检视抽屉 + 浮动毛玻璃快捷面板 (`快捷面板`)**：动作列表（含实时进度条）、表情切换、全部 Live2D 参数滑块/数值/单项重置、部件透明度与显隐控制
  - **Spine 专属控制**：动画播放/暂停、循环、倍速调节 (`0.2x–2.0x`)、皮肤切换、插槽显隐、骨骼/边界调试渲染、PMA 切换
  - **画布交互**：滚轮以指针为中心缩放、拖拽平移、双击还原、鼠标眼神跟随、点击触摸区域触发动作、触摸区域标注框叠加显示、一键导出 PNG 截图
  - **模型文件结构 (`文件结构`)**：查看模型目录内全部文件清单，支持贴图预览与 JSON 格式化查看
- **界面与主题**：
  - 分区卡片布局 (`页面分区布局` 可切换)、雾蓝/透明棋盘/深色/浅色/绿幕/自定义背景、浅色/深色主题、网页全屏、`CN / EN / JP` 多语言切换

## 快速启动

```bash
npm install
# 可选：下载内置 Live2D (Hiyori, Haru) 与 Spine (Spineboy) 示例模型
node scripts/fetch-samples.js

npm start
```

启动后访问 `http://localhost:3000`。

## 桌面端打包（macOS `.dmg` & Windows 便携版 `.exe`）

```bash
# 仅打包 macOS Apple Silicon (.dmg)
npm run build:mac

# 仅打包 Windows 64位便携版 (.exe)
npm run build:win

# 同时打包 macOS + Windows
npm run build:all
```

打包产物位于 `dist/` 目录，内置所有前端离线运行时与示例模型；Windows 便携版会将上传导入的模型和配置保存在 `.exe` 同级的 `AssetViewerData/` 目录中。
