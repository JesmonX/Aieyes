# 刷新、监测与 Antigravity 接入

独立刷新与监测设置在配置版本 5 引入；当前配置版本为 6，移除了未使用的仓库设置。现有账户、数据源 ID 和历史记录保持原有归属。

## 刷新设置

| 设置 | JSON 字段 | 新安装默认值 |
| --- | --- | --- |
| Agent 限额 | `refreshSeconds` | 300 秒 |
| Agent 记录 | `historyRefreshSeconds` | 300 秒 |
| 服务器前台 | `serverForegroundRefreshSeconds` | 2 秒 |
| 服务器后台 | `serverRefreshSeconds` | 10 秒 |

升级时，原 Agent 间隔同时作为限额和记录间隔；原服务器后台间隔保留。
前台表示任一可见的详情或悬浮窗口正在显示服务器页。服务器间隔不控制 Agent 记录同步。
估值采样在建立边界时仍会主动同步关联记录，以确保限额和用量对应。
记录同步到期时先执行，避免被频繁的限额到期检查延后。

刷新进度、失败原因与重试入口位于标题旁的固定大小按钮。查询期间继续显示上一结果；其范围和错误也可在此查看。
空的限额到期检查不会清除此前失败状态。
通用设置自动保存保留当前表单和代理检测结果；相同内容不重复写入，更新准备使用同一套草稿状态判断。
macOS 模型图例显示与柱形图一致的颜色；图表点击不再显示蓝色焦点框，左右键选择仍保留。
桌面端 Agents 按机器显示独立行、开关和目录设置入口。

## 本机与文件系统

`localMonitor` 独立保存本机的 `enabled`、`metrics`、`devices`、`details`，默认启用。
本机不作为 SSH 主机写入 `hosts`，不会在 Agents 机器列表中重复出现。
CPU、内存、Swap、磁盘、网络和运行时间通过 Rust `sysinfo` 获取；不枚举用户进程。
GPU 使用可用的 `nvidia-smi`，否则显示不可用原因。某些平台没有的计数器保持缺失，不生成虚构速率。

未指定文件系统设备时采用推荐列表：隐藏 snap、efi、run 和虚拟文件系统，以及 macOS 辅助系统卷。
设备发现保留完整列表，用户可以手动选中隐藏项。
`filesystems:__all__` 表示显式全选，`filesystems:__none__` 表示清空；具体挂载点选择优先于默认规则。

## Antigravity

读取单条记录或单个数据库失败时，其他有效记录继续导入。
同步结果提供 `partial`、`issues`（文件、步骤、原因）和 `failedFiles`；有警告的文件会继续重试。
数字模型 ID 仅在同一个数据库中存在唯一、明确的实际模型映射时用于恢复模型名称。
无法确认的模型使用 `antigravity-unknown-<ID>`，保留真实 Token，保持未定价，并允许之后修正模型而不重复计数。
缺文件或损坏记录会暂停相关估值采样，保留已确认的区间。

账户和连接机器界面提供“登录 / 检查”：先只读验证已有登录；需要授权时通过受控终端运行 agy 自身的浏览器登录流程，支持授权网址、授权码、验证、取消和超时。
普通身份及额度检查不提交模型请求。原有 access token 仍有效时，CLI 账户可通过安装的 agy 内置 `/usage` 查询；命令在临时空目录运行，禁止自动更新并关闭 CLI 日志，仅投影额度字段。访问令牌过期或服务端返回 HTTP 401 时，Aieyes 可使用同一凭据中的 refresh token 向 `https://oauth2.googleapis.com/token` 换取临时 access token。临时令牌只在凭据所在机器的进程内缓存，用于身份、订阅和额度查询，不写回系统凭据库、客户端文件或账户保险库，也不把响应中的 refresh token / ID token 写入任何存储。使用临时令牌时直接查询 REST，不启动 CLI 或浏览器登录，不把临时令牌复制到隔离 HOME。显式登录流程仍由 CLI 使用原机器的凭据存储；授权码和终端输出不写入 Aieyes 数据库。
取消仅结束本次授权进程。现有登录不会注销。
CLI 的模型组以 `/usage` 为准。Desktop、IDE-only、未安装 CLI 或使用临时访问令牌时，REST 使用已验证的 `antigravity/cli/1.5.27 (aieyes read-only quota)` 协议标识查询 `daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary`。服务端按客户端家族 / 版本决定返回哪些窗口：旧通用 `antigravity (...)` 标识会静默省略 Gemini 的 5h / 7d，仅添加 `auth_method=consumer` 或 `aidev_client` 也不能恢复。该协议标识不要求本机安装 CLI。非认证失败或空结果时回退到生产 `cloudcode-pa` 同名接口，但只保留非 Gemini 分组，避免混入另一额度池。`POST https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist` 补充套餐 / AI Credits 和 project；失败仍保留有效模型组额度，并显示 Credits 不可用。自定义 agy 路径和本机 / SSH 的代理、前置命令沿用来源设置。

REST 汇总缺少 Gemini 时，另查 `daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist`，使用该主机返回的 project 请求同主机的 `fetchAvailableModels`。从启用的 Gemini 模型 `quotaInfo` 取最低有效 `remainingFraction`，重置时间取自对应模型，作为“模型额度（最低剩余）”显示；服务端未提供窗口长度时不推断为 5 小时或周额度。明确的 `gemini-4-argon*` 模型独立分组。已有 CLI / Hub REST Gemini 组保持原样；补充查询失败时保留有效 Claude/GPT 额度，并显示 Gemini 暂不可用。Gemini 模型额度不回退到生产主机：实机验证生产接口和 Hub 接口返回不同额度池，生产接口可能在 Hub 额度仅剩约 2.9% 时返回 100%。

安装应用的 OAuth 客户端配置随适配器打包，是公开的共享客户端标识；原生应用属于无法保密客户端配置的 public client（[Google 原生应用 OAuth 文档](https://developers.google.com/identity/protocols/oauth2/native-app)）。配置来源可核对[已公开的 Antigravity OAuth 配置](https://github.com/lbjlaq/Antigravity-Manager/blob/main/src-tauri/src/modules/oauth.rs)。已知 ID token audience / client ID 优先选择对应客户端，旧凭据没有该字段时只尝试内置客户端；网络、限流和服务端异常不会被当作客户端不匹配重试。OAuth 请求只发往 Google 固定 HTTPS 地址，不跟随重定向。HTTP 401 最多续期并重试当前读取一次，refresh grant 失效或缺失时才提示手动重新登录。凭据或代理配置改变后不复用旧缓存。

身份适配器优先读取 agy 保存的 Google 登录，支持 macOS Keychain 的 `gemini` / `antigravity` 条目（`go-keyring-base64:` 包装或 JSON）和用户主目录中的 CLI 凭据文件。新 CLI 只有 `id_token_email` 时，邮箱不作为身份；通过 `GET https://www.googleapis.com/oauth2/v2/userinfo` 的已验证 Google ID 建立稳定标识。旧 ID token 仍支持。

没有 CLI / Desktop 系统凭据时，只读默认 `Antigravity IDE/User/globalStorage/state.vscdb` 的 `antigravityUnifiedStateSync.oauthToken`，兼容当前 protobuf 与旧迁移 JSON；当前 IDE 存储不存在才检查旧 `Antigravity` 目录。访问令牌、有效期、登录类型及续期令牌只在本机适配器内部使用，对外仅投影公开身份及额度。现有 CLI / Desktop 凭据过期、为空、损坏或彼此身份不一致时，不回退到另一个 IDE 账户。纯 IDE 安装先验证本地存储再进行身份请求；无凭据时不发额度 / 身份 HTTP 请求，不创建 CLI 目录，也不把 IDE 认证库当作历史来源。自定义 IDE `--user-data-dir` 尚未自动发现。

订阅使用 `GET https://aicode.googleapis.com/v1:fetchLicenses`，取第一项许可的 `tierDisplayName` / `userTier`。空许可显示未知，不推断为 Free。快照可保留 `loadCodeAssist` 返回的套餐标签，可靠的许可标签优先。

`agyAuth.*`、`accounts.status.*` 和额度快照提供可选 `identity`（稳定 key、邮箱、订阅、检查时间、stale）和 `metadataError`；额度仍填入 `plan`。首次可靠识别绑定现有账户，默认名称替换成邮箱，自定义名称、账户 ID、历史与连接均保留。之后发现其他身份时显示实际邮箱和冲突，不把该身份额度写入原账户。不会自动合并账户或切换凭据。

仅订阅查询失败不影响额度刷新；身份一致时保留上次订阅并标记待更新。已绑定账户的身份无法再次确认时，拒绝更新额度并保留上次成功快照，避免混入另一登录。查询前后均检查凭据归属。

登录会话返回成功前，将已验证的公开身份写入对应账户设备缓存，并通过 `accountStatus` 返回该状态；首次身份绑定与缓存写入在同一事务完成。成功提交同时更新认证版本，授权期间启动的旧查询不能覆盖新状态。界面直接接收该状态，再独立刷新设置和额度；关闭登录窗口不取消后续刷新，额度查询失败保留已确认身份并显示可重试的错误。`agyAuth.inspect` 不写入 Aieyes 账户状态，也不启动 CLI 或浏览器授权。

后台身份与额度查询发现访问令牌过期时，先尝试在内存中续期现有授权，不启动 CLI。调用内置 `/usage` 前还会通过 Google userinfo 检查原有登录，并重新检查本地凭据归属；认证失效、网络失败或账户变化均不启动 CLI。查询前后保持同一账户的检查仍然生效，不能把续期结果绑定到另一个登录。浏览器授权由用户手动触发 `agyAuth.start` 的登录流程处理。

`workspaceConfirmationRequired` 明确表示 CLI 正在等待临时目录确认。终端提示增量解析，支持跨读取边界的控制字符与提示文本；提交确认后消费旧提示，同一临时目录的终端重绘不再请求确认。写入失败保留待确认状态，取消清除该状态。不会用一般的工具执行提示触发目录确认。现有轮询负责后续刷新。

适配器在凭据所在机器运行。本机 CLI / Desktop 系统凭据、身份、续期与额度查询使用 Rust 原生接口，不依赖 Python 或 curl；旧 IDE 状态库和 SSH 适配器使用 Python 3 与 curl。SSH Linux 的系统凭据读取可使用 `secret-tool`，无图形会话优先使用 CLI 文件存储。凭据、授权头与原始 API 响应不写入 Aieyes 配置、日志、数据库或 RPC；curl 的授权头与 OAuth 表单通过标准输入传递，不出现在 argv。同一身份的多个存储优先选用仍有效、到期时间较晚的访问令牌；身份冲突仍拒绝查询。HTTP 401、403、429、超时、连接失败分别显示固定诊断，不透传服务响应或进程错误。

2026-12-10 对 Windows 已登录账号与本机保险库内对应账号进行只读对照，实时 Google userinfo 确认是同一身份；本机当前使用的另一个账号未参与对照。相同凭据、project 和 daily 额度接口，旧通用标识只返回 Claude/GPT，兼容 CLI / Hub 标识返回 Gemini 7d 剩余约 1.90%、5h 剩余约 63.58%，与已有 CLI 记录一致。5h 到期后单独回满，7d 仍约 1.90%。生产同名接口和新 `aicode:fetchQuotaStatus` 返回另一 Gemini 池的 100%，未用这些读数补全 Hub 的 Gemini。随后在 Windows 登录桌面会话中运行新版 REST 适配器，实测同时返回 Gemini 7d（约 2.88%）和 5h（重置后 100%），Claude/GPT 两窗口保留，查询前后系统凭据不变。系统凭据及保险库凭据均不因探针而改写。模型接口的约 2.9% 单池值不能拆成两个窗口；服务端未返回或明确禁用某窗口时，也不自行生成额度。

此前 macOS / SSH 的邮箱、Google AI Pro 和 17 条历史读取属于历史验收记录。旧 IDE 存储已按安装包源码接入并通过隔离回归，未启动 IDE 登录。

## SSH Python 兼容

原 Python 3.11 限制来自 TOML 标准库导入。现在优先使用 `tomllib`，旧版 Python 使用随助手打包的 Tomli 2.0.2；远程唤醒助手也携带同一解析器。
不要求在服务器上额外安装包，原凭据存储策略检查仍然生效。
已在配置中的 SSH 服务器 Python 3.8.10 上验证解析成功。
实机历史检查读取 64 个 Antigravity 数据库、6649 条记录，无文件读取失败；6 条记录模型身份待确认。

## 更新重启

更新准备暂停新轮询，等待当前同步、查询、采样、配置写入和授权操作。
等待超过 30 秒后列出任务及已等待时长，提供继续等待或取消。
未保存编辑提供保存、放弃、取消；失败保留输入和错误信息。取消或更新失败后恢复轮询。
覆盖目录、服务器、价格、账户连接与设置、定时唤醒、账户顺序及面板账户选择；嵌套编辑器先处理内层草稿。
桌面安装阶段保护核心、服务器、网络、配置和账户五条执行通道，保留原签名校验和系统安装授权。

## 验证入口

- `cargo test -p aieyes-core`
- `python3 scripts/test-codex-auth.py`
- `python3 scripts/test-agy-identity.py`
- `python3 scripts/test-agy-oauth.py`
- `python3 scripts/test-agy-model-quota.py`
- `python3 scripts/test-remote-agy-auth.py`
- `python3 scripts/test-collectors.py`
- `node scripts/test-refresh-monitoring-ui.cjs`
- `node scripts/test-updates-ui.cjs`
- `npm run test:ui --prefix apps/desktop`
- `sh scripts/test-native.sh`
- `sh scripts/build-macos.sh debug`

授权交互测试使用隔离的假 CLI；实机只验证既有登录和读取历史。
Windows/Linux 的平台原生采样和 OAuth 浏览器回调仍需在相应系统实机验证。

Gemini 主模型组在主窗口和面板的卡片、表盘、小卡中均排在 Claude/GPT 之前，已有缓存也按此规则显示；托盘 / 菜单栏默认圈同样优先 Gemini，隐藏 Gemini 后自然使用下一可见分组。

## macOS 额度排列

额度区按最短列放置下一个单账户分组，保留 10px 纵向间距；多账户分组占满整行，内部卡片也按最短列排列。1–4 列、窗口缩放和展开 / 折叠均重新测量，后续卡片不会被相邻高卡片撑出整行空白。
