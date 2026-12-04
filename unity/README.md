# AssetViewer Unity 原生 Android 工程

项目目录：`unity/AssetViewerUnity`。请使用 **Unity 2022.3.62f3（96770f904ca7）** 打开，启动场景为 `Assets/AssetViewer/Scenes/AssetViewer.unity`。

这是独立的 Unity 原生迁移工程：**UI Toolkit 界面、Unity 相机 / RenderTexture、Cubism Core 和 Spine C# 网格渲染**。不通过 WebView、HTML、PixiJS 或 JavaScript 执行界面与模型渲染。原有桌面 / Android 工程仍可独立构建。

## 已实现的功能

| 模块 | Unity 实现 |
| --- | --- |
| 画廊 | 暗紫 / 浅色外观、搜索、引擎 / 来源 / 缓存 / 收藏筛选、封面卡片、文件夹视图、刷新、批量生成 160×160 缩略图 |
| 导入 | Android 系统文件 / ZIP 多选、目录选择、导入进度；保留原生事务暂存、路径检查、单次 5 万文件 / 8GB 与单文件 1GB 限制 |
| 模型库 | 本机索引、收藏、隐藏 / 恢复、共享导入包保护、永久删除、文件列表；重开保留数据 |
| 预览舞台 | Unity 原生渲染、拖动 / 双指缩放、双击还原、自动取景、播放 / 暂停 / 循环 / 倍速 / 进度、底部快捷动作与半屏检视抽屉 |
| Live2D 现代模型 | 官方 Cubism 5 SDK BiRP R4_2 的 `.moc3` 加载、动作、表情、物理 / 姿态加载、参数、部件透明度、眼神跟随 / 呼吸 / 眨眼、点击触摸区域、触摸网格调试 |
| Spine | 独立命名空间的官方 3.8 / 4.0 / 4.1 / 4.2 C# 运行时，JSON / SKEL 加载，Unity Mesh 渲染、动画、皮肤、插槽透明度、裁剪、混合模式 / 双颜色着色与 PMA 切换、骨骼调试 |
| 舞台工具 | 雾蓝 / 深邃夜 / 浅色 / 透明 / 绿幕、原生沉浸全屏、PNG 系统保存 |
| 远程仓库 | GitHub / Codeup / Gitee 配置、公开 / 私有权限、分支 / 子目录、LFS 实体下载与长度 / SHA-256 校验、固定提交索引及离线重开；平台配置要求沿用原项目 |
| 下载 | 连接后询问按需 / 全部下载、仓库卡片重试、进度、完成当前模型后停止；Java 原生前台服务、持久化队列、通知与 CPU 唤醒锁，不依赖 Unity 帧循环维持下载 |
| 缓存与安全 | 单模型 / 文件夹 / 仓库 / 全部缓存操作及确认、Android Keystore AES-GCM、界面令牌掩码、受信域名和资源路径边界校验 |
| 本地化 | 复用原项目中英日词条并补充 Unity 控件标签；部分新增长说明和原生服务错误仍以中文显示 |

## 尚未完成或不能等同验收的部分

- **Cubism 2.1 的 `.moc` 原生渲染未实现。** 官方已停止提供旧 SDK 新下载，用户确认本机没有旧 SDK。工程会明确报出依赖缺失，不会退回 WebView 冒充原生渲染。现代 Cubism SDK 不能读取旧 `.moc`；补齐旧 SDK 和专门适配器前，不能称为原 Android 版的全部格式兼容。[官方说明](https://help.live2d.com/en/other/other_20/)
- 本次执行了 Unity 编译、真实原生运行时和 UI 检查，并迁入原 Android 业务代码；按用户要求，**未在手机安装或运行测试版**。系统选择器、Keystore、图形驱动、音频、不同 DPI / 刘海屏、息屏与进程回收、实际大型模型的帧率仍须设备验收。
- Codeup 真实连接、真实私有仓库与 LFS 仍沿用原项目的测试响应验证范围，不声称已经使用用户私有凭据联网验收。
- Editor 提供纯 C# 的本地目录 / ZIP 模型库与原生预览。三种仓库联网、系统文件操作和前台下载服务通过 Android Java 插件提供，因此这些入口需要 Android 构建验证。
- Unity 版应用 ID 为 `com.assetviewer.unity`，与现有 `com.assetviewer.android` 分开安装；不会直接读取旧 APK 的私有数据。可重新导入模型、连接仓库。

## 打开与构建

需要指定版本 Unity、Android Build Support / IL2CPP / SDK / NDK / OpenJDK。当前配置 Android 8.0+、ARM64、OpenGLES3、Target API 36。

1. Unity Hub 添加 `unity/AssetViewerUnity`，选择 **2022.3.62f3**。
2. 打开 `Assets/AssetViewer/Scenes/AssetViewer.unity`，点击 Play 查看原生画廊。
3. 通过 **AssetViewer → Configure Project** 重建场景与平台配置。
4. 通过 **AssetViewer → Build Android APK** 构建到 `Builds/AssetViewer-Unity-android.apk`。

也可从仓库根目录使用：

```powershell
node unity/tools/run-unity.js configure
node unity/tools/run-unity.js validate
node unity/tools/run-unity.js apk
```

若 Unity 安装位置不同，设置 `UNITY_EDITOR` 为 2022.3.62f3 的可执行文件。APK 使用本机 Unity 开发签名；此菜单不生成 Google Play AAB，也不更改原 APK 的签名。

## 结构与同步

```text
unity/
  AssetViewerUnity/
    Assets/AssetViewer/Runtime/         原生 UI、模型库接口、舞台、Cubism / Spine 适配器
    Assets/AssetViewer/Resources/UI/    USS、字体、词条、PanelSettings
    Assets/AssetViewer/Editor/          场景配置、构建、原生渲染 / UI 验证
    Assets/Plugins/Android/Java/        原生存储、仓库、导入、系统选择器与下载服务
    Assets/Plugins/Android/AssetViewer.androidlib/  资源、权限与服务 Manifest
    Assets/Live2D/                      官方现代 Cubism SDK（保留许可证）
    Assets/ThirdParty/Spine*/           官方 Spine C# 源码，按版本隔离命名空间
    Packages/                          Unity 包与锁定文件
    ProjectSettings/                   2022.3.62f3 工程设置
  tools/                               源码同步、适配器生成、来源校验与运行脚本
```

修改原项目 Android 业务代码后执行 `node unity/tools/sync-native.js`。它只迁入 Java 业务代码，重新生成去除 WebView 的 Unity Activity；不会复制 Web 资源或用户模型 / Token。Unity Activity 以 UnityPlayerActivity 为基类，C# 通过 JNI 请求和 UnitySendMessage 回调通讯。

`node unity/tools/sync-localization.js` 更新本地化词条；`node unity/tools/generate-spine-adapters.js` 更新四个原生网格适配器。

Spine 源码来源及 SHA-256 记录在 `tools/runtime-sources.json`，恢复依赖可执行 `node unity/tools/install-runtimes.js`；检测到上游文件变化时会拒绝静默覆盖。Cubism 包来源与 SHA-256 在 `tools/cubism-source.json`，可用 `python unity/tools/install-cubism.py <官方 unitypackage>` 导入 BiRP 包，再配置项目。字体为 Noto Sans CJK SC，附 SIL OFL。

## 验证与资源许可

原生验证会创建测试用 Spine 数据，并用 SDK 自带 Rice 样例验证 Cubism Core；样例仅在忽略的 `Builds/Validation/` 中使用，不随 APK 打包。检查包括真实网格、动画列表、Cubism 参数、目录导入、Unity 控件、三渠道选择与清缓存确认，并输出实际渲染图和界面截图。

原 Android JVM 回归的 **524 项检查**通过；新 Unity Activity 与 Java 插件通过 Android 36 + Unity classes 的编译检查。验证截图和结果保存在 `AssetViewerUnity/Builds/Validation/`，Unity 构建日志位于仓库根目录 `unity-*.log`。

2026-12-03 使用指定 Editor 成功生成 `AssetViewerUnity/Builds/AssetViewer-Unity-android.apk`（36,152,788 字节，约 34.5 MiB）。已验证 APK v2 签名、独立应用 ID `com.assetviewer.unity`、最低 API 26 / Target API 36、ARM64、Cubism Core 原生库、单一启动入口及前台下载服务。安装包未包含 HTML / JavaScript 资源。当前为开发签名测试包。

该 APK 的 SHA-256：`3beac6ed5ac1c65496550cf9cb1b695fc5c2d46df33bbae93df3985676b92b0f`。构建产物和验证样例位于 Git 忽略目录，工程源码及依赖保留在 `Assets/`、`Packages/` 和 `ProjectSettings/` 中。

Live2D、Spine 与字体的原始版权和许可证文件均保留在各运行时目录中。运行时集成不替代模型本身的使用授权，发布时仍需按所用 SDK 的条款确认授权范围。
