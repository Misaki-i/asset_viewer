# Android 独立离线版

Android 8.0（API 26）及以上，设备需要可用的 Android System WebView 与 OpenGL ES 2.0。

本版本使用原生 Android WebView 容器，复用桌面版前端与随仓库提供的 Live2D / Spine 运行时。文件、模型索引、收藏、缩略图、GitHub 接入和截图保存由 Java 本地层提供；不运行 Node.js、Electron 或 Python，不需要电脑服务。申请网络权限用于原生 GitHub 请求，WebView 自身的远程页面和任意网络请求仍被禁用。

![Android 界面设计](../docs/android-ui-design.jpg)

## 使用

安装 `dist/AssetViewer-1.0.0-android-offline-debug.apk` 后，默认进入 **「模型画廊」** 首页（暗紫主题，可在舞台工具面板或设置中切换浅色），点击右上角 **「+ 导入」**：

- **选择文件或 ZIP**：优先选择保留原始目录结构的 ZIP，也支持直接多选模型文件。
- **选择整个模型目录**：通过系统文件选择器递归导入完整文件夹，保留文件相对路径（部分系统目录可能受 Android 存储权限限制）。
- **实时导入进度**：导入期间全局弹出进度卡片，实时展示阶段（复制 / 解压 / 扫描识别 / 写入离线库）、已处理文件数、体积与当前文件名。
- 支持 Live2D Cubism 2 / 3 / 4 / 5 入口与 Spine 3.8 / 4.0 / 4.1 / 4.2 的 JSON、SKEL、SKEL.BYTES 及 ATLAS / ATLAS.TXT 组合。
- 模型文件复制到应用内部存储，原始文件不变。关闭应用后模型、收藏与缩略图保留；卸载应用会删除内部离线库。
- **画廊与文件夹双视图**：画廊采用自适应固定高度海报网格（手机双列 / 平板三列 / 横屏四列），仅加载轻量渲染缩略图以保证多模型流畅滑动；点击「生成缩略图」可在后台挂载 WebGL 画布批量截取 `160×160` WebP 角色封面。
- **沉浸预览与操控**：点击模型进入全屏舞台，单指拖动、双指缩放、双击还原视图；底部横向 **快捷动作条** 支持单手秒切动画，悬浮胶囊栏可打开半屏 **模型操控抽屉**（动作/表情/皮肤/参数/插槽）与 **背景与舞台工具面板**（5 种可视化背景、交互开关、PMA 开关、PNG 截图）。
- **原生全屏预览**：点击舞台右上角或工具面板中的 **「全屏预览」** 可隐藏全部悬浮控件与系统状态栏/导航栏；右上角提供半透明「退出全屏」按钮，系统返回键/侧滑手势也会按「关闭弹窗 → 退出全屏 → 收起抽屉 → 返回画廊」顺序逐层退出。
- 「移除」默认隐藏，设置 → 本地目录中可恢复。永久删除会在同一导入包的全部模型均已移除时释放整个包，避免损坏共享贴图。

单次最多 **50,000 个文件**（目录项上限 100,000），单文件最多 **1 GB**，复制/解压后合计最多 **8 GB**。采用流式复制与 ZIP 解压，拒绝越界路径、重复文件及超限导入；导入完成且识别到模型后才发布到离线库。

本版本不包含内置示例模型，首次启动可导入自己的模型，或连接 GitHub 仓库。任意 URL 扫描、UnityFS 解包、Python 批量整理和动作文件重命名尚未移植，Android 界面隐藏这些入口。

## GitHub / Codeup / Gitee 接入与离线缓存

Codeup 配置位于「设置 → 远程仓库 → Codeup」，支持中心版与 Region 版、私有令牌认证、LFS 实体文件下载及离线缓存。需要 API 读取权限；LFS 另需 Git 用户名及仓库读取权限。Codeup Token 同样通过 Android Keystore 加密。配置与限制详见 [Codeup 接入说明](../docs/codeup.md)。

Gitee 配置位于「设置 → 远程仓库 → Gitee」，支持公开库免 Token、私人令牌私有库、分支 / 子目录扫描、LFS 下载及离线缓存。Token 需有 `projects` 权限，LFS 认证另需 Git 用户名及仓库已开通 LFS。令牌同样通过 Android Keystore 加密；下载沿用原生前台服务、唤醒锁与持久化队列。详见 [Gitee 接入说明](../docs/gitee.md)。

在「设置 → GitHub 私有库」或模型入口中的「GitHub 私有库」连接仓库：

1. 输入 `owner/repo`、仓库 HTTPS 链接或 `/tree/分支/子目录` 链接。分支留空时使用仓库默认分支，支持指定子目录；分支名包含 `/` 时请在分支栏填完整分支名。
2. 公开仓库无需 Token；私有仓库使用具有该仓库 **Contents: Read-only** 权限的 Fine-grained PAT。
3. 扫描会保存模型索引。选择一个模型后，应用下载其全部引用资源，包括 Live2D 的动作、表情、物理和音频，或 Spine 的骨骼、图集和所有图集贴图。单模型最多 5000 个引用文件、单文件 **1 GB**、合计 **4 GB**。
   连接公开库或 Token 私有库成功后，会弹窗询问是否一次性下载该仓库的全部模型。选择「按需下载」仅保存索引；选择「下载全部模型」显示进度，可在当前模型完成后停止。失败模型会列出原因，可用仓库卡片中的「下载全部模型」重新尝试，已完成的缓存会复用。
4. Git LFS 文件通过 Batch API 下载并校验 SHA-256 与长度；公开仓库的 Batch API 不可用时尝试 GitHub media 地址。
5. 模型完整下载后才标记为「已缓存」。已缓存模型和仓库索引在重启、断网时仍可使用。下载失败不发布部分缓存，可联网后重试。

Token 使用 Android Keystore 中不可导出的 AES-GCM 密钥加密；加密配置保存在应用内部的 `github-state.json`，前端仅获得掩码。不会将仓库 PAT 自动转发至 LFS 对象 CDN；HTTPS 重定向跨域时移除认证头。

缓存按模型隔离，支持单模型清理、文件夹批量清理（`POST /api/models/clear-cache-batch`）、仓库缓存清理、全部缓存清理和移除仓库。清理某模型不删除其他模型的资源；清理后再次打开需联网下载。仓库索引固定到扫描时的提交，重新扫描到新提交后需重新下载对应版本。删除仓库还会清理该仓库已不在最新索引中的旧模型缓存。

「设置 → 通用 → 缓存管理」提供「清除全部缓存」，点击后必须确认才执行。会清除 GitHub 下载资源、全部模型缩略图、临时导入/预览缓存及 Android WebView 网络缓存，并关闭当前预览；保留已导入模型、仓库索引、加密 Token、收藏和设置。下载/导入/缩略图任务进行中时需先等待任务完成。

### 息屏与后台下载

单模型下载和「下载全部模型」均由 `DownloadService` 原生前台服务在独立下载线程执行，不阻塞本地模型列表、收藏、缩略图和本地导入操作；后台下载进行中会自动拦截可能破坏缓存的仓库/清缓存写操作。整批队列不依赖 WebView 的定时器、页面回调或 Activity 生命周期；下载期间持有有时限的 CPU 部分唤醒锁，完成后释放。通知栏显示当前模型和整批进度，支持「完成当前模型后停止」；Android 13+ 首次下载时申请通知权限，拒绝通知不会阻止服务启动。

返回应用时通过原生状态恢复进度，队列状态保存在应用内部；冷启动恢复已结束的历史任务时不会重复弹出完成提示。系统终止进程后会显示中断，重新下载会复用已完成模型；未完成模型重新下载，不提供单文件断点续传。强制停止应用、断网、厂商省电限制以及 Android 15+ 对数据同步前台服务的后台时限仍可能中断下载。必要时在手机应用设置中允许后台运行。

Android 构建版本号已增至 8，继续使用同一个本地开发签名。可在之前的 APK 上覆盖安装，保留已有本地模型、收藏和设置。

## 构建

所需工具：Node.js、JDK 17 或更新版本（支持 Android Studio JBR、macOS `/usr/libexec/java_home` 或 `PATH` 中的 JDK）、Android SDK Platform 36 或更新版本（如 `android-36` / `android-37.0`）、Android SDK Build Tools 36.0.0 或更新版本。不依赖 Gradle、Capacitor 或 npm 依赖安装；通过官方 `aapt2`、`javac`、`D8`、`zipalign`、`apksigner` 构建。

PowerShell 示例：

```powershell
$env:JAVA_HOME = 'D:\Program Files\Android\Android Studio\jbr'
$env:ANDROID_SDK_ROOT = 'D:\Android\Sdk'
npm run build:apk
```

输出：`dist/AssetViewer-1.0.0-android-offline-debug.apk`。安装包具有有效的 APK v2/v3 签名，适合直接安装测试；默认使用自动生成的本地开发密钥 `android/debug.keystore`。保留该密钥才能对已安装的开发版进行覆盖升级。密钥、构建缓存和 APK 已加入 Git 忽略。

正式签名使用自有密钥，在环境变量中设置 `APK_KEYSTORE`、`APK_KEY_ALIAS`、`APK_STORE_PASSWORD`，必要时设置 `APK_KEY_PASSWORD`，然后执行：

```powershell
npm run build:apk:release
```

密码通过进程环境传给签名工具，不写入源码。开发版和正式版使用不同证书时不能覆盖安装。此构建链生成 APK，不生成 Google Play 的 AAB。

## 验证

```powershell
npm run test:android
npm run test:android:ui
# 可选：真实公开仓库的只读扫描、下载和断网重开验证
npm run test:android:github-live
```

`test:android` 在 JVM 上运行实际的离线索引、导入、GitHub 和下载队列逻辑，Android 存储接口使用测试替身；覆盖公开/私有鉴权、LFS 校验、引用资源、缓存隔离、离线重开和失败重试，以及无页面回调时整批继续、停止后续模型、失败后继续、进程重启中断状态和系统中断。首次运行从 Maven Central 下载带固定 SHA-256 校验的 JSON 测试依赖。该依赖仅用于测试，不进入 APK。

`test:android:ui` 在桌面 Chromium 中以模拟原生桥接验证手机导航、GitHub 连接/下载准备/预览、凭据掩码、离线 Spine 4.2 渲染、动作面板和横竖屏布局。可通过 `CHROME_PATH` 指定 Chrome 路径，截图输出至 `android/build/`。此项验证不代替 Android 设备测试。

`test:android:github-live` 使用生产 HTTPS 下载实现，只读扫描官方 `EsotericSoftware/spine-runtimes` 的 `4.2` 分支，下载一个 Spineboy 模型，再禁止联网验证缓存重开；测试结束会清除其临时目录，不写入应用用户数据。

本次已通过 APK 编译、签名和对齐检查、JVM 离线库/GitHub 测试、真实公开仓库下载与离线重开及 Chromium 界面测试。私有仓库和 LFS 使用测试服务响应验证，未使用用户私有凭据。当前未连接 Android 设备，Android Keystore、系统选择器、实际设备上的 Live2D/Spine 渲染、网络、后台恢复和截图保存仍需真机验收。

## 源码

- `android/src/com/assetviewer/android/MainActivity.java`：离线 WebView、异步原生桥接、系统目录/文件选择、截图保存。
- `OfflineLibrary.java`：模型扫描、本地资源 API、收藏、隐藏恢复和共享文件保护。
- `ModelImporter.java`：流式导入、ZIP 路径与容量限制。
- `GitHubLibrary.java`、`GitHubHttp.java`：仓库扫描、固定提交下载、LFS 校验与模型缓存管理。
- `AndroidTokenVault.java`：Android Keystore Token 加密。
- `DownloadService.java`、`DownloadQueue.java`：前台下载服务、唤醒锁、通知与持久化原生队列。
- `public/js/native-offline.js`、`public/css/android.css`：Android API 适配、手机导航、双指缩放与布局。
- `scripts/build-apk.js`：同步前端资源、编译、打包、签名和验证。

Android 使用的前端副本由构建脚本自动生成到 `android/build/package/assets/public/`，无需手动复制。桌面入口和现有 Electron 打包命令保持可用。
