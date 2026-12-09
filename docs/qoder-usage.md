# Qoder / Qoder CN 接入与用量统计

两者是独立 Agent，复用同一组账户、额度和历史解析器。产品配置集中在 `crates/core/src/qoder_family.rs`：

| Agent | CLI | 原生目录 | macOS 桌面 App / 数据目录 |
| --- | --- | --- | --- |
| `qoder` | `qodercli` | `~/.qoder` / `QODER_CONFIG_DIR` | Qoder / `~/Library/Application Support/com.qoder.app.stable` |
| `qoder-cn` | `qoderclicn` | `~/.qoder-cn` / `QODERCN_CONFIG_DIR` | Qoder CN / `~/Library/Application Support/com.qodercn.app.stable` |

- 两者均复用原生 PAT 或浏览器登录。Aieyes 不提供另一套登录流程，不复制原生登录凭据；CLI 自行读取和处理现有认证。界面分别展示 CLI/桌面客户端，以及 CLI 最近记录的认证方式。
- 身份与额度通过 SDK v2 的 `daemon.initialize`、`daemon.account_info`、`daemon.get_usage_info` 获取；初始化使用 `auth.type=qodercli`，不创建模型会话。SDK 模式不能带旧版 print-only 参数，例如 `--no-session-persistence`。查询有超时、有限重试和至少 600 秒的后台轮询间隔。
- 账户身份哈希包含 Agent 标识。两地同名、相同 email 或相同上游 ID 不合并；原有 `qoder` 数据、global Cookie 与 `cn-legacy`（qoder.com.cn）连接保持原归属，旧中国站不映射到 `qoder-cn`。
- 桌宠先在本机桌面库中按会话和轮次确认系统模型请求，再使用 `.qoder-app-status.json` 中官方默认头像路径里的公开账户 ID，匹配本产品已验证的账户及其额度缓存。CLI 身份和额度查询仍走 SDK v2。桌面库以只读方式打开并读取 WAL，并从消息状态补充会话生命周期。Token 用量通过请求记录采集。
- 桌面 App 的真实请求同样写入各自原生目录的 `projects/**/*.jsonl` 和会话 `state.json`，由下述共享解析器采集；存在原生 daemon transcript 表时也可导入其中的标准用量记录。事件身份负责去重，界面消息正文不写入 Aieyes 数据库。

- 历史 JSONL 的 Token 可能为零；会话状态恢复的是累计总量。补偿量减去已采集的请求计数，真实计数补齐后自动缩减或删除，重复扫描不重复累计。
- 会话主链首个有效助手模型保存在采集游标中，零计数及缺少 usage 的记录仍提供模型线索。会话补偿量和同一记录流中的辅助调用归到主模型，包含辅助模型消耗；这不是底层模型的精确拆分。
- 解析版本升级会自动重读本地及 SSH 历史，已有状态文件无需变化。缺少主模型线索时保留总量，显示“Qoder（主模型待识别）”。
- 优先用同一项目、会话的 `logs/sessions/<project>/<session>/segments/*.jsonl` 中 `hook.started → SessionStart → hook_input.model`，核对会话 ID，并与相距不超过 10 秒的 `runtime-config` 配对。只读模型元数据，不保存提示、工具内容和响应正文；本机与 SSH 使用同一归因规则。启动日志晚到会触发对应记录重读；已确认模型不会被缺少启动日志的副本覆盖。
- 具有明确版本的正式名称，只有在已同步的 OpenRouter／用户价格目录中存在完全对应的厂商模型 ID 时才转换。例如本机 2026-12-04 的会话同时记录 `mmodel_latest` 和 `MiniMax-M4`，归为 `minimax/minimax-m4`；已核对 [OpenRouter 模型目录](https://openrouter.ai/api/v1/models)（2026-12-09）。相同内部键在其他会话可以归为不同版本，绝不拿当前安装包的目录反推全部历史。`preview` 等后缀不移除，没有完全匹配的目录项时保留原键和未计价状态；之后价格目录补齐会触发重读。
- 仅有 `DeepSeek-Flash`、`HungerG`、`QoDuck`、`auto` 等不明确底层版本的名称，或缺少配对启动记录时，保留原键和未识别状态。dfmodel / qfmodel 仍可显示已知的友好名称；展示名称本身不是计价证据。用户的手动模型映射优先，自定义 API 模型不继承系统模型身份。解析版本升级会重读本机及 SSH 历史，原请求 ID、Token 总量和去重规则不变。
- 面板、用量分析及每日明细统一不显示任何 Agent 的原生 Credits 记录及说明；后台计量数据和账户额度卡片保留。

`QODER_EXPOSE_TOKEN_USAGE=true`、`QODERCN_EXPOSE_TOKEN_USAGE=true` 分别作用于两地客户端，只影响带此环境变量启动的新进程，不会改写旧日志。macOS/Linux 的环境配置同时维护两个变量；Windows 需在系统环境变量中设置。历史累计量仍通过状态恢复。

本机验证（2026-10-31）：Qoder CLI 1.1.79 的 PAT 登录、Qoder CN CLI 1.1.81 的浏览器登录均完成原生身份和额度查询；Qoder App 0.4.8、Qoder CN App 0.5.1 各完成一轮最小会话。两地历史导入均未报告解密缺失。其他版本若未提供 SDK v2 或已改变本地数据库结构，会保留明确的查询/采集错误；Windows/Linux 桌面路径未进行本机实测。

账户展示补充：原生 userId 通过可选 providerAccountId 保留为公开展示元数据；邮箱缺失时展示账户 ID，不使用身份哈希冒充 ID。生成的默认名称可补全邮箱，自定义名称保留。两地 Credits 额度使用结构化 meters，显示套餐、加购或组织额度的已用、总额和剩余数量；旧快照在读取时兼容转换，不改写历史。macOS 与 Web 均隐藏两地会话原生 Credits 卡片，正常展示日志 Token。
