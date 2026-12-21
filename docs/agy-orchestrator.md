# Antigravity 模型选择与编排

## 在 Antigravity 内选择模型

在 Aieyes 设置 → Antigravity → Orchestrator 点击「添加本机订阅」，选账号并保存，即可启动。启动时会读取每个已关联 Codex 账号的可用模型和推理档位，多账号分别列出。API 连接按已保存的模型和已知的推理档位展示，第三方端点实际支持情况可能不同。

- macOS 点击「打开 Antigravity」，在输入框的模型菜单中选择模型和推理强度。也可以复制桌面启动命令。当前适配已安装的 Antigravity 2.42.0，首次启动会下载并校验官方 Electron 44.9.1。启动器在独立进程内加载本机应用的界面和语言服务，使用单独的数据目录，不改写已安装的程序。优先使用编排角色绑定的 AGY 账号，其次使用与当前本机登录匹配的托管档案。没有匹配档案时可能需要 Google 登录。
- 点击「复制 CLI 命令」并在项目终端运行。在 CLI 中用 `/model` 选择模型和推理强度。命令末尾加 `models` 可列出所有可选 ID。也可以追加 `--model <列表中的完整 ID>` 指定模型档位。此入口使用 `--aieyes-picker`，保留原生选模流程。
- 点击「复制编排命令」启动指定 Planner 和 Executor 默认值的 CLI。直接打开原版应用不会加载扩展列表。更改 Aieyes 的连接后，退出对应的扩展进程再重新启动。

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

只列出本机已启用、身份明确、未归档且尚未添加的 Codex 和 AGY 托管档案。远程账户、只用于查询额度的连接、未托管的 CLI 登录不会列出。已有的订阅模型会自动归入对应账号。移除订阅会同时清除其编排模型和角色引用，保留 Aieyes 中的账号。

要预设 Planner 或 Executor，可以在已添加的账号旁点击「添加编排模型」，再选择模型和推理强度。普通选模无需此步骤。桌面端和 CLI 选模入口优先使用「AGY 登录账号」指定的 Google 账号，未指定时跟随角色绑定或当前登录。编排命令优先使用角色绑定。

- 添加 Codex 订阅时，Sol 的上下文上限预设为 470,000 tokens，其他模型预设为 256,000 tokens。切换模型后会重新填入预设，保存前可以手动调整。已保存的连接保留原值。
- Codex 连接使用所选档案在临时 Codex App Server 会话中推理。两种角色可以分别绑定不同 Codex 账户。每轮把对话和工具定义传给所选模型，模型返回结构化文本和工具调用建议，由 AGY 审批和执行。Codex 按完整轮次回传，长上下文可能增加延迟。已失效或解绑的档案会报错，不会回退到 API Key 或其他账户。
- 选择 AGY 订阅模型也会选择当前编排会话的 Google 登录。官方 CLI 使用该档案专属的独立 HOME，历史和设置与日常登录分开。同一时刻同一档案只启动一个独立编排会话。两个角色都选择 AGY 订阅时需要同一个 Google 账户。未指定 AGY 档案时沿用原来的 Google 登录。
- 订阅请求消耗对应服务商额度。账号引用不含密钥，切换终端日常登录不会把已绑定的模型改为其他账号。使用保存的 AGY 档案启动前会验证其身份和所选模型。正常退出时清理隔离登录文件。

## 使用 API

1. 在本机完成官方 AGY CLI 的 Google 登录，确认终端可以运行 `agy models` 和 `node --version`。当前验证版本为 AGY 1.6.1，Node.js 需要 22 或更高版本。
2. 在 Aieyes 设置中打开 Antigravity 的 Orchestrator，添加第三方模型。每条连接对应一个模型和默认推理档位。上下文上限按 token 数填写，实际限制还取决于 AGY 和模型服务商。
3. 分别选择 Planner 和 Executor。点击“读取官方模型”可从当前本机账号加载候选。“跟随 AGY”保留该角色的原生设置。比如只将 Executor 设成第三方模型，即可保留原有的规划模型。Web 版需要在“配置编排角色”中保存，macOS 原生版选择即保存。
4. 点击“复制编排命令”，在项目终端运行。Windows 使用 PowerShell。可追加 `-p`、`--resume` 等普通会话参数。角色设置通过本次会话的 `--settings` 传入。
5. 删除连接会清除引用它的角色选择，已启动的会话仍持有启动时的配置。要立刻停用，请退出该会话。原版 CLI、自动唤醒、原版桌面入口、远程主机和云端 Agent 不会接入此代理。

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
