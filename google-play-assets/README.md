# AssetViewer · Google Play 上架素材包

准备日期：2026-12-01。应用包名：`com.assetviewer.android`。素材基于当前 Android 画廊版界面，未修改业务代码、签名或发布配置。

## 素材在哪

| 内容 | 文件 / 目录 | 规格 | 用法 |
| --- | --- | --- | --- |
| 商店图标 | `icon/icon-512.png` | 512 × 512、32 位 RGBA PNG | Play Console 主商店详情图标。背景铺满方形，外轮廓未预切圆角 |
| 五款图标候选 | `icon-concepts/` | 独立原图、对比图及提示词 | 风格选择用，尚未替换正式图标 |
| 中文五图 | `screenshots/zh-CN/01-…05-….png` | 每张 1080 × 1920、RGB PNG | 按文件名前缀顺序上传手机截图 |
| 英文五图 | `screenshots/en-US/01-…05-….png` | 每张 1080 × 1920、RGB PNG | 英文商店详情对应五图 |
| 宣传横幅 | `feature-graphic/zh-CN-1024x500.png`、`en-US-1024x500.png` | 1024 × 500、RGB PNG，无透明 | 对应语言的 Feature graphic |
| 原始应用截图 | `screenshots/raw/` | 1080 × 1920 | 无营销包装的实际界面截图，可作为替代上传图 |
| 五图总览 | `preview/contact-sheet.png` | 1600 × 770 | 本地审阅用，**不要当作手机截图上传** |
| 商店文案 | `listing/zh-CN.json`、`en-US.json` | 名称 ≤30、简述 ≤80、详述 ≤4000 字符 | 将相应字段复制到商店详情 |
| 隐私政策及支持页 | `privacy-policy/` | 中英静态 HTML | 当前为草稿，配置真实主体与邮箱、托管后再发布 |
| 提审清单 | `release/launch-checklist.md` | 含正式包、授权、声明与测试要求 | 按清单逐项处理 |
| 数据安全建议 | `release/data-safety-notes.md` | 基于当前代码的数据流说明 | 填 Play Console 表单前复核，不是已提交的声明 |
| 审核访问说明 | `release/app-access.md` | 无需 AssetViewer 账号，可本机导入测试 | 提供自制模型 ZIP 及审核演示步骤 |
| 校验清单 | `asset-manifest.json` | 尺寸、格式、SHA-256 | 由校验脚本生成 |
| 整包压缩文件 | `AssetViewer-GooglePlay-assets.zip` | 包含此目录全部素材及说明 | 方便传输；不是可上传的 AAB |

![中文五图总览](preview/contact-sheet.png)

## 五图的内容

1. 模型画廊：封面、搜索与筛选。
2. 实时预览：触摸与动画快捷入口。
3. 动作控制：预览和动画列表同屏。
4. 舞台工具：背景、视图与 PNG 导出。
5. GitHub：公开 / 私有库连接入口。

## 图标风格选择

[五款候选对比](icon-concepts/README.md) 包含 3D 潮玩、全息玻璃、动漫珐琅、钛金属科技和立体折纸五种方向，附 48px 及圆角显示参考。五张原图由内置图像生成工具分别生成，完整提示词在 `icon-concepts/prompts.json`。选定后再导出正式商店图标并统一相关素材；现有 `icon/`、应用启动图标和商店图保持原样。

## 截图来源与演示素材

截图是本机 Chromium 运行**随 APK 提供的实际页面、渲染引擎和 Android 样式**所得，原生存储桥接使用本地演示数据，并非 Android 真机截屏。模型通过真实 Spine 运行时加载。没有伪造系统通知、网络下载结果或私有仓库凭据。若最终 AAB 的界面变化，应从最终版本重新截图并替换；商店素材需与发布包实际体验一致。

演示猫咪是本次依据项目现有猫咪品牌绘制的 SVG 衍生素材，没有使用第三方动漫人物。`source/demo-model/` 提供可导入的演示模型；它**没有添加到应用安装包中**。文案与图片脚注已说明需自行导入模型。使用前仍需确认项目原有图标与品牌的权属。

英文营销文字已本地化，但当前应用的一些 Android 专属按钮仍为中文；英文截图忠实保留这一现状，商店英文详述中也已说明。如果面向纯英语用户发布，建议先完善实际应用的界面翻译，再重新截图。

## 目前还不能直接提审的部分

- **正式 AAB**：现有脚本输出 APK，不输出 AAB；素材包不含可提交的正式安装包或签名私钥。
- **真实主体、支持邮箱、公开网址**：`release/developer-details.json` 仍待填写；未创建邮箱账号、域名或公开网站。
- **应用内隐私入口**：需让发布版本内可访问隐私政策正文或有效链接。当前素材包只提供静态政策页面。
- **渲染运行时授权与通知**：需核对 Live2D / Spine 的发布资格、具体版本许可与版权告知；内置 JS 文件不等于具备商店分发授权。
- **正式包测试与后台服务声明**：需真机测试，并按实际情况完成数据安全、内容分级、前台服务及账号测试要求。

## 隐私政策怎么落地

1. 准备一个你能够持续接收邮件的公开支持邮箱，及真实开发者名称。品牌暂用 AssetViewer，不能替代 Play Console 身份验证。
2. 将这两项及未来的 HTTPS 托管根目录填入 `release/developer-details.json`。
3. 在项目根目录执行 `node google-play-assets/source/prepare-site.js`，更新中英文隐私政策和支持页。
4. 把 `privacy-policy/` 的内容上传至你控制的静态网站根目录，如自有网站或配置好的 GitHub Pages。确保无需登录、全球可访问，支持页与语言切换正常。
5. 在 Play Console 中填写英文页或中文页的真实公开网址，并在应用中增加对应入口。政策中的运营者与商店主体、实际数据行为保持一致。

未填写完整时，页面有醒目的草稿提示，**不要直接发布草稿或把本地路径填入 Play Console**。`siteUrl` 仅记录计划公开地址；本脚本不会验证网址已经上线，也不会替你发布。

## 可编辑源文件与重建

- `source/icon-play.svg`：基于 `build/icon.svg` 的满版商店图标。
- `source/demo-cat.svg`：猫咪演示插画；模型 PNG、骨骼和图集在 `source/demo-model/`。
- `source/build-assets.js`：截图场景、营销标题、排版与生成流程。依赖项目已构建的 Android 页面、Node.js 和本机 Chrome；没有调用图像生成 API。
- `source/prepare-site.js`：静态政策页生成器。
- `source/validate-assets.js`：图片格式、尺寸、文件大小、文案字数与引用校验；生成 `asset-manifest.json`。

先执行 `npm run build:apk` 同步最新 Android 页面，再执行：

```powershell
node google-play-assets/source/build-assets.js
node google-play-assets/source/prepare-site.js
node google-play-assets/source/validate-assets.js
node google-play-assets/source/pack-assets.js
```

截图生成只使用本地演示数据，不读取真实 Token、私有仓库或用户模型。不应将密码、证件、真实 PAT 或签名私钥放入此目录。

## 核对来源

以下官方资料于 2026-12-01 核对；实际提交时再核对 Play Console 展示的要求：

- [Google Play 预览资源](https://support.google.com/googleplay/android-developer/answer/9866151?hl=en)：手机截图、图标和宣传素材。
- [Google Play 图标规范](https://developer.android.com/distribute/google-play/resources/icon-design-specifications)：满版正方形、512px、32 位 PNG、由平台裁圆角。
- [创建应用与商店文案](https://support.google.com/googleplay/android-developer/answer/9859152?hl=en)：文案字段及长度。
- [Android App Bundle](https://developer.android.com/guide/app-bundle)：AAB 发布流程。
- [User Data 政策](https://support.google.com/googleplay/android-developer/answer/10144311?hl=en)：隐私政策与数据披露。
- [Data safety 指南](https://support.google.com/googleplay/android-developer/answer/10787469?hl=en)：数据安全表单定义。
- [前台服务声明](https://support.google.com/googleplay/android-developer/answer/13392821?hl=en-EN)：声明与演示视频。
- [新个人账号测试要求](https://support.google.com/googleplay/android-developer/answer/14151465)：适用账号的封闭测试。
