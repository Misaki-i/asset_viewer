# 审核员访问与演示

应用不要求创建 AssetViewer 账号。GitHub 私有仓库 Token 是可选功能，基本本地预览可以在不提供 Token 的情况下使用。

因为发布包不内置模型，空库状态本身无法展示渲染功能。请在提交前将 `demo-import.zip` 托管到一个你控制、无需登录可下载的 HTTPS 地址，在审核说明中替换下面的占位项。不要提供私有 Token、私人仓库或带使用限制的角色。

## 可复制的英文审核说明（先替换下载网址）

AssetViewer does not require an app account. GitHub private-repository authentication is optional and is not needed to test local preview.

1. Download our self-created demo ZIP from: [REPLACE WITH A WORKING PUBLIC HTTPS DOWNLOAD URL].
2. Open AssetViewer, tap Import, and select the ZIP with the Android file picker.
3. Open the imported model from the gallery. It is a Spine 4.2 cat demo with Idle, Sway and Bounce animations.
4. Tap an animation chip or the animation control to switch playback. Pinch to zoom, drag to pan and double-tap to reset.
5. Open Background / stage tools to choose a background or export a PNG. The Android system picker asks where to save it.
6. After import, the same model can be reopened without internet access.

The demo is provided only as test content; the application does not bundle character models. No token is required for the steps above. Some Android-specific labels currently remain in Chinese. The Chinese controls 导入, 动作, 背景 and 截图 correspond to Import, Animations, Background and Screenshot.

## 前台服务声明用文字草稿

AssetViewer uses the dataSync foreground service for model downloads explicitly started by the user, either by opening an uncached GitHub model or choosing to download all models in a connected repository. Downloaded assets are needed for the selected model's offline preview. The app displays a download notification and in-app progress. Users can stop remaining downloads after the current model finishes. The service releases its wake lock and ends when the queue finishes or is interrupted; it is not a scheduled or indefinite background synchronization service.

上段只反映当前设计；声明提交前用正式包录制演示，确认行为与描述一致。没有录制假的通知或将浏览器截屏当作服务演示视频。
