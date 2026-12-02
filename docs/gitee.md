# Gitee 模型仓库（桌面 / Android）

在「设置 → 远程仓库」选择 **Gitee · 码云**，连接后可按需下载，也可确认一次性下载全部模型。支持 Live2D / Spine；不克隆整个仓库或历史记录。

| 配置 | 填写方法 |
| --- | --- |
| 仓库 | `owner/repo` 或 `https://gitee.com/owner/repo.git`，使用空间地址和仓库路径，不是显示名称 |
| 分支 | 留空使用默认分支；含 `/` 时直接填完整名称 |
| 子目录 | 可选，如 `models`；仅扫描对应目录范围，不下载无关模型 |
| Token | 公开库可留空；私有库需在 Gitee「个人设置 → 安全设置 → 私人令牌」创建具有 `projects` 权限、且可访问目标仓库的令牌 |
| Git 用户名 | LFS 认证需要，填写 Gitee 个人空间地址中的用户名，不是昵称；即使下载组织仓库，也填写自己的用户名 |

仅适配 `gitee.com` 的 API v5。SSH 地址、网页 `/tree/...` 链接、自建 Gitee 私有化域名不作为仓库输入。Token 不要发到聊天或提交到 Git。

## 扫描、下载和缓存

- 元数据和分支通过 API 获取；先解析提交，再逐目录读取 Tree，遇到截断明确失败，不将残缺结果当作完整扫描。支持分支名和文件路径中的特殊字符编码。
- 仓库卡片与模型标记显示 Gitee；内部沿用 `/api/github/...`、`source: github` 等旧字段，`provider: gitee` 区分实际服务，请求不会发往 GitHub。
- 文件固定到扫描时的提交；桌面按仓库 / 提交、Android 按模型 / 提交保存缓存。重扫到新提交后需下载新版本。
- 复用全部下载确认、进度、完成当前模型后停止、单模型 / 仓库 / 全部缓存清理，以及离线重开。Android 下载使用原生前台服务和唤醒锁。
- 普通文件通过 Contents API 的 Base64 内容读取：响应上限 48MiB、解码文件上限 32MiB，同时受 Gitee 服务本身的文件限制约束。
- 检测到 LFS 指针时，通过 `https://gitee.com/owner/repo.git/info/lfs/objects/batch` 请求实体文件；有 Token 时使用 Git 用户名和 Token 的 Basic 认证。公开库先匿名请求；若服务要求认证，请填写 Token 和 Git 用户名。
- LFS 单文件最多 1GiB，下载后检查长度和 SHA-256。Android 单模型仍最多 5000 个引用文件、合计 4GiB；10GB 以上的整个仓库按模型分批下载。

**LFS 能否使用取决于 Gitee 仓库是否已开通、账户套餐和配额。** 本次增加协议适配，不代表所有免费仓库都可使用 LFS，不会自动申请套餐或扩容。返回不支持的对象域名、权限 / 配额不足或校验失败时，应用会报错，不会把指针文件标记为成功缓存。

## 认证边界

API 使用官方文档的 `access_token` 查询参数，只在原生 / 本地服务内部构造；界面资源 URL 与返回的配置均不包含 Token。API 拒绝跨域跳转，错误信息不回显含令牌的请求地址。网络服务仍会接收必要的请求信息。

LFS Batch 认证仅发送到 `gitee.com`，对象请求仅接受 Gitee 官方域名（`gitee.com`、`gitee.cn` 及其子域）的 HTTPS 地址，并只使用响应中的临时授权头；跨域跳转移除认证头，不自动转发仓库 Token。外部 OSS / CDN 域名暂未放行，需实际核对官方端点后适配。

桌面 Token 延续现有方案保存在本机 `data/state.json`，未做磁盘加密；Android 使用 Keystore 加密，前端只获得掩码。移除仓库可删除相应本机配置和凭据，撤销访问权需到 Gitee 撤销令牌。

## 验证范围

`npm run test:gitee` 验证公开 / 私有库、子目录、固定提交、LFS 长度和哈希失败、恶意域名、失败重试、离线缓存、新提交隔离，以及桌面 Live2D / Spine 全部下载接口。`npm run test:android` 包含实际原生代码配合网络替身的同类测试；`npm run test:android:ui` 验证移动界面配置、确认弹窗与令牌掩码。

`node scripts/test-gitee.js --live` 另验证真实 Gitee 公开仓库的元数据、提交、目录树和 README 下载。私有库与 LFS 目前使用测试响应验证，尚未使用真实私有凭据 / Gitee LFS 仓库或 Android 真机验收。

官方资料：[API v5 文档](https://gitee.com/api/v5/swagger)、[官方 API 定义](https://gitee.com/api/v5/swagger_doc)、[Gitee 帮助中心](https://help.gitee.com/)。
