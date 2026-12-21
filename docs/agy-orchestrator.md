# Antigravity 模型选择与编排

## 在 Antigravity 内选择模型

在 Aieyes 设置 → Antigravity → Orchestrator 点击「添加本机订阅」或「添加第三方」，读取模型列表并添加要显示在 AGY 中的模型，即可启动。可随时为已添加的订阅或第三方接口重新读取模型列表，并添加或移除显示在 AGY 中的模型。

- macOS 点击「打开 Antigravity」，在输入框的模型菜单中选择模型和推理强度。当前适配已安装的 Antigravity 2.42.0，首次启动会下载并校验官方 Electron 44.9.1。启动器在独立进程内加载本机应用的界面和语言服务，使用单独的数据目录，不改写已安装的程序。优先使用「AGY 登录账号」指定的 Google 账号，其次使用与当前本机登录匹配的托管档案。没有匹配档案时可能需要 Google 登录。
- 点击「复制 CLI 命令」并在项目终端运行。在 CLI 中用 `/model` 选择模型和推理强度。命令末尾加 `models` 可列出所有可选 ID。也可以追加 `--model <列表中的完整 ID>` 指定模型档位。此入口使用 `--aieyes-picker`，保留原生选模流程。直接打开原版应用不会加载扩展列表。更改 Aieyes 的连接后，退出对应的扩展进程再重新启动。

## macOS 开发版快捷入口

安装后，打开「用户目录 → 应用程序 → Antigravity Aieyes」即可使用扩展模型，也可将这个入口拖到 Dock。新开的交互式 Zsh 中直接运行 `agy`，用 `agy-original` 或 `command agy` 启动原版。登录、更新、服务端和自定义设置等命令继续使用原版。脚本和原版应用保持独立。

在仓库根目录构建好 `dist/Aieyes.app` 后运行以下命令。入口记录当前开发版和数据目录的位置，移动开发版后需重新安装。

```sh
stage=$(mktemp -d)
python3 scripts/agy-launchers/install.py build "$stage/Antigravity Aieyes.app"
python3 scripts/agy-launchers/install.py install "$stage/Antigravity Aieyes.app"
```

安装器会在 `~/Applications/.aieyes-agy-*` 备份旧入口和已有的 `~/.zshrc`。运行 `python3 scripts/agy-launchers/install.py remove` 可移除快捷入口和对应的 Zsh 配置块，重新打开终端后生效。

## 使用本机订阅

只列出本机已启用、身份明确、未归档且尚未添加的 Codex 和 AGY 托管档案。远程账户、只用于查询额度的连接、未托管的 CLI 登录不会列出。移除订阅会同时清除其在 AGY 中显示的模型和对应的 ChatGPT 订阅授权，保留 Aieyes 中的账号。

添加 Codex 订阅后，会生成一条 ChatGPT 订阅共享（SIWC）授权链接。复制该链接并在登录了目标 ChatGPT 账号的浏览器中手动打开完成授权，授权完成后会自动打开「管理模型」读取可用模型列表，可按需添加或移除显示在 AGY 中的模型。已添加的模型在启动时会保留对应账号返回的推理档位与上下文上限。桌面端和 CLI 选模入口优先使用「AGY 登录账号」指定的 Google 账号，未指定时跟随当前登录。

- Codex 订阅通过 OpenAI SIWC（Sign in with ChatGPT）直连官方 Responses API（`https://api.openai.com/v1/responses`），支持原生工具调用、流式输出、`prompt_cache_key` 前缀缓存及加密思考链回放。SIWC 凭据使用系统凭据库中的主密钥经 AES-256-GCM 加密保存在本地，不与终端日常 Codex 登录共享或轮换同一份 refresh token。
- 添加 AGY 订阅后可在「AGY 登录账号」中指定启动时使用的 Google 账户。官方 CLI 使用该档案专属的独立 HOME，历史和设置与日常登录分开。正常退出时清理隔离登录文件。
- 订阅请求消耗对应服务商额度。切换终端日常登录不会把已绑定的模型改为其他账号。

## 使用 API

1. 在本机完成官方 AGY CLI 的 Google 登录，确认终端可以运行 `agy models` 和 `node --version`。当前验证版本为 AGY 1.6.1，Node.js 需要 22 或更高版本。
2. 在 Aieyes 设置中打开 Antigravity 的 Orchestrator，点击「添加第三方」，填写名称（可选）、协议、Base URL 和 API Key。保存后会自动读取该接口的模型列表（OpenAI 兼容接口请求 `/models`，Anthropic 接口请求 `/v1/models`）。
3. 在「管理模型」中勾选或添加要显示在 AGY 中的模型，也可以手动输入模型 ID 和上下文上限（当服务商未提供 `/models` 接口时）。之后可随时点击「管理模型」或直接点击模型旁的「移除」进行调整。
4. 点击「打开 Antigravity」或「复制 CLI 命令」在项目终端运行。Windows 使用 PowerShell。可追加 `-p`、`--resume` 等普通会话参数。
5. 删除第三方接口会移除其下所有已添加模型和凭据，已启动的会话仍持有启动时的配置。要立刻停用，请退出该会话。原版 CLI、自动唤醒、原版桌面入口、远程主机和云端 Agent 不会接入此代理。

| 协议 | Base URL 示例 | 请求路径 |
| --- | --- | --- |
| Chat Completions | https://api.example.com/v1 | /v1/chat/completions |
| Responses | https://api.openai.com/v1 | /v1/responses |
| Anthropic Messages | https://api.anthropic.com/v1 | /v1/messages |

使用服务商给出的模型 ID。API 需要支持流式响应和工具调用。HTTP 仅允许本机回环地址，本机模型可不填 Key。更新连接时可先添加新连接并切换角色，再移除原连接。

## 数据边界

第三方服务会收到 AGY 发送给对应角色的上下文，可能包含项目代码、历史对话、文件内容和工具结果。只配置可信服务。工具执行和审批由 AGY 处理。使用官方模型仍可能消耗 Google 额度，第三方请求由各服务商计费。简单请求可能由 Planner 直接回答，只有实际交接后才会调用 Executor。

模型配置、编号及恢复工具历史所需的签名保存在 Aieyes 数据目录的 `agy-orchestrator` 下。密钥存入系统凭据库，绑定到连接 ID、协议和地址。启动器通过管道将凭据传给本机 Node.js 子进程。API 请求和订阅请求使用不同的传输方式。每次启动随机分配回环端口和路径，不开启请求清单。第三方适配器从内层请求构造新请求，使用对应的 API 密钥。官方登录与 Google 请求由本机 AGY 处理。桌面端的转发服务与客户端使用同一份 Aieyes 代理设置，优先使用 AGY 登录档案匹配的设置。未指定 AGY 登录档案的 CLI 继承终端网络环境。本机回环连接始终直连。

## 阶段性更新

代理依赖来自 [agy-lab b55f280](https://github.com/Fanch-hui/agy-lab/tree/b55f28053801e5a22748b1b3dee0ef9a6d12e7c7/lab)，保留 [MIT 许可](../crates/core/assets/agy/vendor/LICENSE)。仅打包协议适配器及其依赖。Aieyes 增加了本地随机路径校验，并让所选 API 协议优先。未集成上游的安装器、二进制补丁、登录管理和订阅登录。Rust 构建时嵌入资源，运行时不需要下载脚本或 npm 包。

更新 AGY 后，未验证的版本会停止扩展启动，可运行 `command agy` 使用原版。维护时在测试分支更新 `crates/core/src/agy_orchestrator.rs` 版本检查，核对官方目录、实验配置、会话角色及工具交接，再发布。使用下列命令复验。

```sh
cargo test -p aieyes-core --lib agy_orchestrator
node --test scripts/test-agy-orchestrator.cjs
node scripts/test-antigravity-ui.cjs
cargo build -p aieyes-core
# 以下会使用现有 Google 登录，创建 AGY 测试会话，可能消耗额度
AIEYES_TEST_AGY=1 node --test scripts/test-agy-orchestrator-live.cjs
# 当前原生 Planner 须为可用的 Gemini 模型
AIEYES_TEST_AGY=1 AIEYES_TEST_GEMINI=1 node --test scripts/test-agy-orchestrator-live.cjs
```
