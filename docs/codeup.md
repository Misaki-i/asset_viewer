# Codeup 私有模型库（桌面 / Android）

在「设置 → 远程仓库」选择 **Codeup · 阿里云云效**。适配使用 Codeup OpenAPI 和标准 Git LFS Batch 协议，无需在手机安装 Git，也不会克隆整个仓库。

## 填写配置

| 字段 | 中心版 | Region 版 |
| --- | --- | --- |
| 仓库 | 数字仓库 ID、完整仓库路径，或 Codeup HTTPS 克隆地址 | 同左；支持实例域名下的 HTTPS 克隆地址 |
| API 接入点 | 留空或 `https://openapi-rdc.aliyuncs.com` | 从云效实例详情复制的 HTTPS 访问域名，如 `https://your-org.devops.aliyuncs.com` |
| 组织 ID | 必填，可从组织管理后台获取 | 不需要 |
| Git 用户名 | LFS 下载需要；填写个人设置中可用于 HTTPS 克隆的用户名 | 同左 |
| 分支 | 留空使用默认分支；支持含 `/` 的分支名 | 同左 |
| 子目录 | 可选，仅展示其中识别出的模型 | 同左 |
| Token | 云效个人访问令牌，必填；不是阿里云 AccessKey / Secret | 使用本 Region 实例可用的令牌 |

请复制仓库的 **HTTPS 克隆地址**，不使用 SSH 地址或网页里的 `/tree/...` 浏览链接。中心版完整路径可以包含多级代码组。只填 Region 仓库数字 ID 时，必须同时填 Region 接入点；若填写官方实例域名的克隆地址且接入点留空，应用会自动使用该实例域名。

Token 至少需要实际仓库访问权，以及代码库信息、分支信息、文件读取所需的只读 API 权限；LFS 还需要 Git 克隆 / 仓库读取权限。具体名称以你所用站点的令牌权限界面为准。Git 用户名不是 Token 名称，也不一定是邮箱。不要将令牌发到聊天或提交到 Git。

## 扫描与下载行为

- 扫描先读取仓库默认分支，再解析其当前提交，随后按固定提交逐层查询目录树。只识别 Live2D / Spine 文件，不下载完整历史。
- **Region 版仓库 ID 自动解析**：当直接按克隆地址或路径请求返回 `404` 时，桌面端与 Android 端会自动尝试去除 `/codeup/` 前缀，并回退调用仓库列表接口（先尝试 `search`，若返回 `404` 再回退至 `?perPage=100`）按 `pathWithNamespace` / `httpUrlToRepo` / `webUrl` 解析出真实数字仓库 ID 并回写复用。
- **桌面端直连阿里云**：桌面端 `lib/codeup.js` 对 Codeup OpenAPI、LFS Batch 与 OSS 下载默认启用 `bypassProxy: true`，避免本地系统代理（VPN）将国内 `*.aliyuncs.com` 请求错误路由导致 `404`。
- **错误详情展示**：桌面端请求失败时会在错误提示中附带实际失败的接口路径及平台返回的 `errorCode` / `errorMessage`（不包含 Token），便于快速排查权限或缺失文件。
- 扫描结果与缓存保留 `provider: codeup`，界面显示 Codeup 标识。旧 GitHub 配置无需迁移。
- 复用原有“按需下载 / 下载全部模型”的确认、进度、停止后续模型、缓存清理与离线重开流程。Android 下载仍由原生前台服务执行。
- 模型引用允许访问模型目录之外、仓库范围之内的共享资源；不允许越过仓库根目录。
- LFS 使用仓库返回的 HTTPS 克隆地址推导标准 Batch 地址，以 Git 用户名和 Token 进行认证。对象下载使用服务返回的临时授权信息，不自动附加仓库 Token；校验长度与 SHA-256 后才保留成功缓存。
- 桌面 Codeup 缓存按仓库 / 提交隔离，Android 按模型 / 提交隔离。重扫到新提交后需下载新版本；已有完整旧版本不会冒充新版本。

## 容量及安全边界

- 普通文件通过 OpenAPI 的 JSON / Base64 内容接口读取：单响应上限 48MiB，解码后的普通文件上限 32MiB。大贴图、骨骼、长动作 JSON 等建议在仓库中使用 Git LFS。
- 本次适配的 LFS 单文件上限为 1GiB。Android 仍保留单模型合计 4GiB、最多 5000 个引用文件的限制。超过 10GB 的整个仓库可分模型按需下载，不要求一次放入单个模型。
- API 接入点仅接受官方中心域名与单级 `*.devops.aliyuncs.com` 实例域名。非标准域名、自建代理域名和 HTTP 不支持。
- LFS 下载只接受受支持的 Codeup / 阿里云 OSS HTTPS 地址；如真实站点返回其他 CDN 域名，会明确失败，需要核对官方地址后再适配，不应关闭校验来绕过。
- API 与 LFS 认证请求拒绝跨域跳转；对象下载跳转会移除认证头。Token 不会自动转发到其他下载域名。
- 桌面版 Token 与现有 GitHub 一样保存在本机 `data/state.json`，**不做磁盘加密**；Android 使用 Android Keystore 加密保存，前端只收到掩码。

为兼容现有界面与缓存流程，内部仍使用 `/api/github/...`、`source: github` 和 `githubRepoId` 这些历史字段名；实际平台由 `provider` 区分。这些名称不表示 Codeup 请求被发往 GitHub。

## 验证范围

```bash
npm run test:codeup
npm run test:android
npm run build:apk
npm run test:android:ui
```

桌面端测试覆盖中心 / Region、嵌套路径、提交固定、LFS 长度 / 哈希失败、离线缓存、重扫与整模型 API 下载；Android 使用实际原生扫描和缓存代码配合网络测试替身，覆盖 Token 密封保存、共享资源、LFS 校验、失败重试与离线重开。手机界面测试验证配置提交和掩码显示。

尚未使用用户真实 Codeup 私有仓库或 Android 真机进行验收。实际接入时应先以一个小模型验证接入点、权限、Git 用户名和 LFS 对象端点，再导入大模型库。

## 官方接口资料

- [服务接入点](https://help.aliyun.com/zh/yunxiao/developer-reference/service-access-point-domain/)
- [仓库信息 GetRepository](https://help.aliyun.com/en/yunxiao/developer-reference/getrepository-query-the-code-base)
- [分支信息 GetBranch](https://help.aliyun.com/zh/yunxiao/developer-reference/getbranch-query-branch-information)
- [文件树 ListFiles](https://help.aliyun.com/zh/yunxiao/developer-reference/listfiles)
- [文件内容 GetFileBlobs](https://help.aliyun.com/zh/yunxiao/developer-reference/getfileblobs)
- [HTTPS / SSH 认证配置](https://help.aliyun.com/zh/yunxiao/user-guide/how-to-set-up-ssh-or-https-repository-authentication)
- [Git LFS 使用](https://help.aliyun.com/zh/yunxiao/user-guide/how-to-use-git-lfs)
