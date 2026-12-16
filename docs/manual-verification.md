# 手动验证与维护入口

## 飞书个人会话控制

说明与支持边界见 [chat-channels.md](chat-channels.md)。离线验证入口：

- `cargo test -p aieyes-core channels:: --lib --locked`：临时数据库、飞书 HTTP 与 Codex Unix socket 模拟；不发送真实账号消息。
- `python3 scripts/test-session-channel.py`：SSH helper 的原生协议、原会话身份、终端输入边界与字面量传输。
- `node scripts/test-chat-channels-ui.cjs`：Windows 中文、Linux 英文的配置、配对、保留草稿、指令按钮和页面轮询。
- `verify-chat-channels.swift`：按本文件的 `native-verifiers.sh` 方法编译运行；检查 DTO、TTY、状态及本机已安装终端的 AppleScript 字典，只编译、不请求权限、不输入。

真实服务验收须使用专门的机器人和可识别的测试会话，并逐项记录原 thread / turn、机器和最终指令状态：

1. 飞书应用完成权限、长连接订阅和发布；配对自己账号，确认其他人、群聊和过期配对码不能控制会话。
2. 保持原有本机与 SSH 启动方式，分别验证 `/sessions`、`/use`、`/send` 和跨会话引用；未知引用不能发给当前选中的另一会话。
3. 测试会话产生单问题、多问题和单次审批；确认真实 app-server 是否向新连接重放未决请求，接收答案后仍为原 thread。没有重放时应保留指令。
4. 在原窗口先进入新轮次，再回复旧通知；旧回答必须被拦截。随后测试中断恢复、完成后续聊及下一轮最终回复。
5. 人工断开网络、退出 Aieyes、让目标进程退出、暂停或移除来源、切换 tmux 前台为 shell、锁定桌面及撤销终端自动化权限；检查待处理或结果待核对状态，不能自动重复输入。已提交指令应在确认超时后转为结果待核对，不能一直停在待确认，也不应被描述为任务完成。
6. 同时开启两个使用相同数据目录的前端，确认只收到一次通知、只提交一次。修改配置或解除配对后，旧引用不能控制新配置中的会话。
7. 验证飞书发送失败时能看到未送达数量、密钥库不可用时能看到错误；检查中英文界面、凭据不回显和 24 小时清理。

当前离线测试不代替以上真实服务验收，未对真实飞书账号或已有工作会话执行输入测试。

从仓库根目录运行。共享 Python 检查支持 Python 3.9+，旧版本复用仓库内 Tomli 解析 TOML；发布打包仍按对应构建脚本的依赖要求执行。共享检查和浏览器检查先执行 `npm ci --prefix apps/desktop`；浏览器检查安装 Playwright Chromium，WebKit 通道另安装 WebKit。核心集成检查使用先构建的 `target/debug/aieyes-core`。原生检查需要 macOS、Swift 和已解析的 Sparkle 依赖。

自动化入口：`sh scripts/ci-checks.sh [--rust]`、`npm run test:ui --prefix apps/desktop`、`sh scripts/test-native.sh`。共享检查包含发布、采集、唤醒、增量历史、旧账户历史、Antigravity 身份、Node 交互、重置格式及生成契约；远端 Codex 权限/锁测试依赖 POSIX，在 Unix 检查任务执行。Web 测试链包含真实核心的主题同步；`verify-models.swift` 在原生测试链中使用真实核心输出，流式历史检查也随 macOS 原生 CI 执行。面板偏好和重置格式由两端读取同一组 JSON 夹具。

`node scripts/test-workspace-ui.cjs` 可单独运行工作区交互检查并生成 Web 预览。

以下工具保留为按需验证或维护入口；性能基准、真实联网下载及截图矩阵不作为每次 CI 的默认步骤。

| 工具 | 用途与入口 |
|---|---|
| [compare-ui.py](../scripts/compare-ui.py) | 对照已生成的两端截图，`python3 scripts/compare-ui.py`；先查看脚本定义的截图目录 |
| [generate-icons.py](../scripts/generate-icons.py) | 重新生成品牌图标，`python3 scripts/generate-icons.py`；会更新图标资产 |
| [test-native-performance.sh](../scripts/test-native-performance.sh) | `sh scripts/test-native-performance.sh`，链接真实 Swift debug 对象并测量视图性能 |
| [test-server-performance.sh](../scripts/test-server-performance.sh) | `sh scripts/test-server-performance.sh`；`--deadlines-only` 单独验证调度暂停、恢复和退出 |
| [test-streaming-core.py](../scripts/test-streaming-core.py) | `python3 scripts/test-streaming-core.py`，真实核心与临时 SSH 流式夹具，验证慢远端期间本地提交与通知、游标原子性、失败和进程退出；已纳入 macOS 原生 CI |
| [test-update-transport.py](../scripts/test-update-transport.py) | `python3 scripts/test-update-transport.py`，真实核心子进程和本机录制代理，不访问公网 |
| [benchmark-performance.py](../scripts/benchmark-performance.py) | `python3 scripts/benchmark-performance.py --soak-seconds 3600`，默认使用 release 核心及临时合成库；可用 `--binary` 和 `--output` 指定路径 |
| [test-runtime-performance.sh](../scripts/test-runtime-performance.sh) | `sh scripts/test-runtime-performance.sh .local/runtime-performance 2400 600`，菜单/桌宠真实图层动画、隐藏页面与物理内存长测；只使用隔离数据 |
| [benchmark-runtime-hotpaths.py](../scripts/benchmark-runtime-hotpaths.py) | `python3 scripts/benchmark-runtime-hotpaths.py --before <旧核心>`，合成采样历史与未变化会话读取对照 |
| [test-estimate-display.py](../scripts/test-estimate-display.py) | `python3 scripts/test-estimate-display.py`，调用真实核心并比较 Web/Swift 完整历史与展示投影；已纳入性能 UI 套件 |
| [benchmark-remote-history.py](../scripts/benchmark-remote-history.py) | `python3 scripts/benchmark-remote-history.py`，全量与增量采集性能对照 |
| [benchmark-history-sync.py](../scripts/benchmark-history-sync.py) | `python3 scripts/benchmark-history-sync.py`，1,000 条合成本地记录与延迟 2 秒的假 SSH，分别测首次写入可读、整批完成和未变增量；不访问真实网络 |
| [benchmark-interactions-ui.cjs](../scripts/benchmark-interactions-ui.cjs) | `node scripts/benchmark-interactions-ui.cjs .local/performance-ui/interactions.json`，8/32/128 账户的生产 DOM 布局、展开、滚动与切页；`AIEYES_PERF_REDUCED_MOTION=no-preference` 保留正常动画，`AIEYES_PERF_ACCOUNTS=8,32` 可缩小规模 |
| [test-quota-layout-performance.cjs](../scripts/test-quota-layout-performance.cjs) | `node scripts/test-quota-layout-performance.cjs`，检查账户增长时布局次数有界、折叠刷新后观察目标与测量节点得到清理；已纳入 `test-performance-ui.cjs` |
| [verify-update-transfer.swift](../scripts/verify-update-transfer.swift) | 可选真实联网读取、下载和签名校验；需要包含 Sparkle 更新源、公钥的临时 plist；不安装更新 |
| [test-ui-native-render.sh](../scripts/test-ui-native-render.sh) | `sh scripts/test-ui-native-render.sh`，合成场景原生截图矩阵；可用 `AIEYES_RENDER_BINARY`、`AIEYES_RENDER_ROOT` 指定构建与输出 |

Tauri 宿主测试先运行 `node scripts/prepare-wakeup.cjs --debug`，再运行 `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --locked --features custom-protocol`。Windows/macOS Tauri 测试在上述 Cargo 命令中增加 `--features native-tray`；Linux 不启用此特性。打包资源只匹配真实核心二进制，CI 也按此顺序准备资源。

测试输出放在 `.local/`；历史快照与过期安装包放在 `.local/archive/YYYY-MM-DD/`。这些文件不代表当前源码或可发布产物。

原生可见窗口、滚动与动画测量要求 macOS 图形会话已解锁；锁屏时窗口不会进入可见合成状态，不能将其耗时与可见基线比较。`profile-release-interactions.py` 的 `--no-scroll-persistence` 仅适用于旧版 UserDefaults 存储；当前独立文件存储拒绝该控制参数，正常版本对照仍保留实际位置保存。

桌宠图形可单独执行 `sh scripts/test-native-pets.sh`，也随 `sh scripts/test-native.sh` 在 Core/macOS 工作流的 Apple Silicon 任务中运行。原生验证脚本通过 `scripts/native-verifiers.sh` 复用一次 debug 构建的 App 对象，以 `@testable import Aieyes` 链接，不再逐个重新编译源码；与 Foundation 同名的类型（如 `Host`）需在验证脚本中用 `typealias` 指明。窗口显示与隐藏检查按就绪状态等待，最多 5 秒，避免固定延迟误判。

`verify-pets` 的菜单 symbol effect、SwiftUI 窗口与截图集成测试在独立子进程运行。仅当 Intel CI 使用空设备或 Apple Paravirtual GPU，且子进程收到 SIGABRT 并输出 MTLLoader 的 `Target device architecture is nil` 驱动断言时，明确标记该环境不支持 SwiftUI 渲染；其他失败均使测试失败。关键帧时序、纯几何和 Core Animation 窗口生命周期仍验证，菜单 symbol effect 在有 Metal 设备时验证。真实图形验收运行 `.build/verify-pets --require-metal-device`，禁止以上降级；`.build/verify-pets --without-metal-device` 可验证无 GPU 分支。Intel 与 Apple Silicon 均纳入原生 CI，物理 GPU 和支持渲染的 Apple Silicon 环境执行完整窗口与截图检查。

跨语言契约维护：编辑 [core-contracts.json](core-contracts.json)，运行 `python3 scripts/sync-core-contracts.py`（需要 rustfmt）；`--check` 检查生成文件，已纳入 CI。可用 `target/debug/aieyes-core --call methods.manifest` 查看核心通道、失效事件和刷新键。

## 2026-10-26 界面优化：实机验收清单

2026-10-26 UI 优化阶段 2 的原生改动无法在 CI 中完成验收，按平台和系统版本记录如下。“已验证”注明日期与方式，其余项发布前需在真实桌面逐项确认。

**Windows 11 25H2（build 26200）**：2026-10-27 用 dev 构建运行 `pwsh -File scripts/test-windows-panel.ps1 -VerifyMaterials`，43 项检查通过；2026-10-28 用含 W-12、W-16 改动的 dev 构建复跑，46 项检查通过。

| 项目 | 状态 | 验收方式 |
| --- | --- | --- |
| W-05 全屏时隐藏桌宠 | 已验证 | 脚本用覆盖整个屏幕的无边框窗口（系统报告 `QUNS_BUSY`）检查隐藏，关闭后原位恢复、置顶、不抢焦点；全屏期间提示音静音需人工确认 |
| W-06 面板为工具窗口 | 已验证 | 脚本断言 `WS_EX_TOOLWINDOW` 且无 `WS_EX_APPWINDOW`；可再目测任务栏和 Alt+Tab |
| W-08 材质 | 已验证 | 脚本读取 `DWMWA_SYSTEMBACKDROP_TYPE`（面板 3、主窗口 2），在可见边框内采样：未激活面板随背景变化（Acrylic），主窗口不透出后面的窗口（Mica） |
| W-16 鼠标钩子独立线程 | 已验证 | 上述脚本的外部点击关闭与 12 次开合通过；面板打开时挂起桌宠线程 2.5 s（超过系统 1 s 的钩子超时上限），期间点击面板外，背景程序约 0.1 s 内收到点击、面板关闭；线程恢复后钩子仍有效 |
| W-12 首帧后显示主窗口 | 已验证 | 全新数据目录冷启动，逐帧截取窗口上部：前 3 次窗口上屏的第一帧都已有标题栏和侧栏，热启动约 0.97 s 上屏；之后在最终构建上又测 8 次，7 次第一帧完整，1 次空白不超过 47 ms；cloak 时间为 84–470 ms，最长一次等到 0.5 s 的原生兜底才解除，窗口约 1.5 s 才上屏。改动前先出现空白窗口 0.33–0.51 s；只把显示推迟到页面绘制后仍有 2/3 次空白约 0.14 s（隐藏时绘制的帧在显示后不复用），所以窗口先以 DWM cloak 方式显示，页面在显示后的窗口内绘制一帧再解除 |
| W-13 拖动结束后再按 DPI 适配 | 待验证 | 在不同缩放的两块屏幕之间拖动主窗口：拖动中窗口不跳离光标，松开后才贴合新屏幕工作区 |
| W-01 标题栏按钮 | 已验证 | 2026-10-28 用 UI 自动化读取按钮位置并取样屏幕像素：三个按钮 46×40、无间隙，关闭按钮贴齐右上角；悬停关闭为 `#C42B1C`；点击其他窗口后图形变淡（最深像素 418→589），重新激活后恢复；最大化后关闭按钮到达屏幕右上角，指针放在屏幕角落即悬停关闭。按下态尚未检查 |
| W-02 Snap Layouts 与系统菜单 | 已验证 | 2026-10-28：最大化按钮下的窗口为原生命中目标；悬停后按钮下方出现 Snap Layouts 浮层，按钮悬停底色与页面自身悬停相同；单击最大化/还原，目标随按钮移动，关闭按钮仍由页面处理。右键标题栏弹出系统菜单（还原、移动、大小、最小化、最大化、关闭），Esc 关闭；拖动标题栏移动窗口，双击最大化/还原。Windows 10 上只需确认拖动、双击和系统菜单 |
| W-03 桌宠标签 | 部分验证 | 2026-10-28 在设置中切换语言和主题后截取桌宠（分层窗口，需 `CAPTUREBLT`）：英文为“Idle”“Import a pet”，没有中文；深色主题为深底浅字；阶段色圆点正常。修复了启动时的回退：原生层改为启动时读取已保存的语言和主题，页面不再把 localStorage 中可能过期的外观推给原生层，所以英文、深色用户重启后桌宠第一帧即为英文深色。计数徽标需要活跃会话，尚未验证 |
| W-04 右键菜单 | 已验证 | 2026-10-28 用 UI 自动化读取菜单项：输入框为表情符号、撤消、剪切、复制、粘贴、粘贴为纯文本、全选；选中文字只有复制；普通文字处没有菜单 |
| W-10 托盘图标 | 待验证 | 100%/150% 下徽标清晰；明暗跟随任务栏（不是应用主题），切换系统主题后更新 |
| W-11 通知 | 待验证 | 安装版点击通知打开主窗口；更新重启后任务栏按钮合并 |
| W-14、W-15 | 已验证 | 2026-10-28：Ctrl+F、F3 不产生新窗口，截图中也没有查找栏；“选择本地文件…”打开的对话框所有者为主窗口、没有 `WS_EX_APPWINDOW`，打开期间主窗口禁用，关闭后恢复 |

**Windows 11 21H2（build 22000–22620）**：未测试。检查 DWM 圆角、旧版模糊回退的可读性（系统没有 `DWMWA_SYSTEMBACKDROP_TYPE`，`-VerifyMaterials` 按模糊验证两个窗口）。

**Windows 10（build 17763 及以上）**：未测试。直角窗口保留阴影、网页无圆角（W-07）；旧版模糊与不透明回退可读；拖动、双击标题栏、最小化/最大化/关闭、边缘贴靠、Win+方向键、边缘缩放。

**所有 Windows 版本**：125%/150%/混合 DPI；高对比度主题。`test-windows-panel.ps1` 是无 BOM 的 UTF-8，需要 PowerShell 7。

**Linux**：L-01、L-02、L-05、L-06、L-07、L-09、L-10、L-11 已补充实现。2026-10-28 在 `hw` 的隔离 Debian 12 环境完成真实 GTK/WebKitGTK 构建与虚拟 Wayland / X11 测试，覆盖启动、RPC、面板开关／固定／重建、辅助进程重启及耗尽重试后返回主窗口、窄设置页和 GNOME 原生小时制。Weston 与 Xvfb/Openbox 分开运行；没有物理显示器和完整 GNOME/KDE 会话，因此托盘／点穿／真实键盘／缩放／无合成器与浏览器启动仍待桌面验收。没有连接 Fedora。

**macOS**：M-13 的全尺寸内容与页面窗口标题、M-14 的单个菜单图形位置以及 M-16 的最小 11pt 标签、透明像素输入和同屏全屏隐藏已实施。原生 List 导航、页面身份保留、62pt 折叠栏、最小窗口，以及桌宠图形／可见性／缩放／透明蒙版方向检查通过。实际多显示器全屏 Space、真实鼠标点穿和完整辅助功能仍需人工验收。之前已通过的 Control-点击菜单、图表语义与唤醒时间选择器保留。

## 2026-10-28 工程治理与 WebKit 通道

控件的尺寸、操作、焦点和 CSS 所有权见 [三端控件规格](ui-control-spec.md)。`npm --prefix apps/desktop run lint:css` 与 `node scripts/test-css-rules.mjs` 已接入共享检查；生成令牌与阶段色仍使用原来的同步脚本维护。

`npm --prefix apps/desktop run test:webkit` 覆盖 9 页 × 浅深色 × 中英文 × 默认/最小尺寸，共 72 个组合，截图和清单输出到 `.build/ui-webkit/`。本机 Playwright WebKit 26.5 已通过该矩阵，抽查了最小尺寸的中文总览、英文深色设置页。CI 配置同时安装两个浏览器引擎并保存截图；远端 CI 尚未运行。

合成数据与预览后端分别保留当日统计、至少 7 日趋势与 365 日热力图，缺少记录的日期补零；显式日期范围内只补该范围。`test-desktop-preview.cjs` 检查这些边界，避免将当日数组复用成年度数据。

时钟检查使用 en-US/en-GB 两种运行时区域，分别切换中英文界面，验证 12/24 小时规则不随界面语言变化；macOS 本机验证当前系统时钟模板与显示结果一致。后续实施已在 Windows 原生用户小时制覆盖与 Linux 隔离 GNOME 设置中验证 12/24 小时；Fedora 未连接。Linux 构建与虚拟桌面证据见本轮实施记录，不能当成 GNOME/KDE 物理桌面通过。

最终 Windows 开发包再次通过 `test-windows-panel.ps1 -VerifyMaterials`：46 项检查通过，浮动面板背景差异 126/126，主窗口 0/152，DWM 类型仍为面板 3／主窗口 2。

## 2026-10-28 后续实施验收

剩余人工项汇总见[实现摘要与尚存问题](changes.md#尚存问题)。Windows 新增 `powershell -File scripts/test-windows-preferences.ps1 -Binary <开发包 exe>`，需要普通权限交互会话、Node 和 Playwright；临时小时制及透明度在 finally 恢复。macOS GUI 中运行 `sh scripts/test-native-navigation.sh`，验证真实 List 选择、标题、页面保留与折叠栏。

Linux 先在隔离桌面会话中设置 `AIEYES_DATA_DIR=<绝对临时目录>`，再从相同环境启动 `WebKitWebDriver --port=4445`。运行 `python3 scripts/test-linux-native.py --binary <实际 Tauri 二进制> --data-dir <同一临时目录> --backend wayland --output <证据目录>`；X11 使用 `--backend x11`。脚本仅清理二进制路径与数据目录同时匹配的测试进程。

## 2026-11-09 会话跳转：真实桌面验收

以下为当时的应用级验收记录；当前验证器入口及粒度见后面的 11-13 记录。点击本机会话会切换到运行它的终端或 IDE，这一步只能在真实桌面上确认。当时先取 Agent 进程的祖先链，再交给验证器激活（会改变前台应用）：

```sh
target/debug/aieyes-core --data-dir "$(mktemp -d)" --call sessions.focusTarget '{"pid":<Agent pid>}'
sh -c '. scripts/native-verifiers.sh && build_native_app && build_native_verifier session-focus'
.build/verify-session-focus <祖先 pid，近的在前>
```

macOS 规则：沿祖先链取第一个普通（有 Dock 图标）应用并激活；它在屏幕上只有一个普通窗口时报告“已切换到具体窗口”，多个窗口时报告“已激活应用，未定位到具体窗口”。不申请辅助功能等新权限。终端下的 `login` 属于 root，sysinfo 读不到其父进程，核心改用 `proc_pidinfo` 读取。

| 场景 | 结果（2026-11-09，Intel macOS） |
|---|---|
| Ghostty 中的 shell（zsh → login → ghostty） | 已激活 Ghostty，单窗口，确认前台 |
| ChatGPT 内置 Codex CLI（codex → ChatGPT） | 已激活 ChatGPT，单窗口，确认前台 |
| Codex app-server 守护进程（无 GUI 祖先） | 无普通应用，界面显示“未找到所属窗口” |
| pid 被复用（起始时间不同） | 核心返回已退出；Rust 测试覆盖 |
| Terminal、iTerm2、VS Code、同应用多窗口 | 本机未安装或未运行，**未验收** |
| Windows（`EnumWindows` + `SetForegroundWindow`，以实际前台窗口判断成功） | 仅交叉类型检查，**未在 Windows 实机验收** |
| Linux X11（`wmctrl -lp` / `wmctrl -ia`）与 Wayland（报告不支持） | **未在 Linux 实机验收** |

## 2026-11-13 会话用量与精确跳转

当前 `verify-session-focus` 默认只检查 TTY 输入、完整工作目录匹配，并对已安装终端的原生字典编译实际脚本。`--pid` 通过真实核心 RPC 与 `SessionFocus.focus` 完整路径验收，始终使用 `requestAutomation: false`，不会请求新权限。`--restore` 在检查后恢复原前台应用；被选中的终端面板保持该选择。`--inventory` 只读取已有权限和窗口数量。

```sh
cargo build --workspace --locked
PROJECT_DIR="$PWD" sh -c '. scripts/native-verifiers.sh; build_native_app; build_native_verifier sessions; build_native_verifier session-focus'
AIEYES_CORE_PATH="$PWD/target/debug/aieyes-core" .build/verify-sessions
.build/verify-session-focus --inventory
# 传入实际 Agent PID 与控制 TTY；测试会短暂切换前台应用。
.build/verify-session-focus --pid <Agent-PID> --tty /dev/ttysNNN --expect pane --restore
# 手工验证桌面客户端中已存在的会话，须同时观察是否导航到该会话。
.build/verify-session-focus --thread <native-UUID> --expect session --restore
```

| 检查 | 证据与边界 |
|---|---|
| Rust 全量回归 | `cargo test --workspace --locked -- --test-threads=4`：839 项通过、4 个子进程 fixture 忽略；默认高并发下发生的进程清理/配额时序失败，在低并发全量重跑通过。随后时间戳与焦点复核的 17 项定向测试、全目标 Clippy 均通过 |
| Token 归属 | 覆盖不同来源的父/子 Agent、重复事件、无关同名会话、毫秒边界、完成后末次计数、同一请求耗时去重，以及部分速度的输出 Token 覆盖率 |
| Pi / Oh My Pi / Kimi | 原生 Pi/OMP fixture 的请求计时分别为 471 ms / 412 ms；Kimi 验证 Agent 与模型隔离、消费一次、新轮失效；SSH 投影与隐私测试通过。尚未对各 Agent 的真实长会话持续测速 |
| Ghostty 1.4.0 | 本机已存在自动化权限；核心从真实 Agent PID 得到 `/dev/ttys008` 和 Ghostty GUI 祖先，生产跳转返回 `pane`，原生脚本核对当前终端 ID，验证器确认应用置前。跨 Space/最小化窗口计数为 14，不靠“只有一个可见窗口”推断精准定位 |
| Terminal / iTerm2 | Terminal 已安装字典的真实脚本编译通过；iTerm2 本机未安装，仅按官方脚本文档实现。两者均未做实际标签页/分屏导航验收 |
| ChatGPT Work / Codex 桌面 thread 路由 | 已核对本机 ChatGPT 26.1103.60933 的 URL scheme 和原生 `codex://threads/<uuid>` 路由；UUID、桌面来源、无 PID、远程禁用的核心/界面测试通过。计算机使用工具禁止访问 ChatGPT 窗口，因此本次未自动验收实际会话导航 |
| IDE 完整路径窗口匹配 | 路径边界、URL 编码、父目录规整和同名其他目录的测试通过；仅使用既有辅助功能权限，并确认实际聚焦窗口。未逐个在 VS Code/Qoder/Cursor 实机验收 |
| Windows / Linux | 生产 `session_focus.rs` 的平台代码对 Windows GNU / Linux GNU 目标完成类型检查；该隔离检查只替代核心/Tauri 传输，原生 Windows API 保留真实依赖。未在 Windows、X11 或 Wayland 真实桌面操作 |
| 界面 | 紧凑会话条及完整会话页测试覆盖 ID 区分、部分速度、分项悬停、无 PID 的桌面链接、远程/无效 ID 禁用。完整会话页预览生成于 `.local/ui-previews/session-improvements/` |
| 原生流程与构建 | `verify-sessions` 的真实核心生命周期、子 Agent 聚合、独立轮询/暂停恢复通过；Tauri（本机 `native-tray`）类型检查、macOS 构建及本地调试包签名校验通过。包内保留自动化 entitlement 与中英文权限说明；产物为 `dist/Aieyes.app` |

本次没有新增 tmux/screen 内部面板寻址、IDE 聊天面板寻址，或远程机器的本地窗口跳转。权限拒绝、窗口不明确与仅发出请求分别显示对应的回退结果。

## 2026-11-26 OpenCode 会话交互：真实服务核对

用隔离的 HOME / XDG 目录启动 OpenCode 2.1.0（`OPENCODE_PASSWORD=… opencode serve --port …`，未用 `--service`），模型接本地兼容端点。核心代码经两个默认忽略的测试连到该服务：

```sh
AIEYES_OPENCODE_LIVE_URL=http://127.0.0.1:<port> \
  cargo test -p aieyes-core --lib live_scan -- --ignored --nocapture
AIEYES_OPENCODE_LIVE='http://127.0.0.1:<port>|<password>|<sessionId>|needsInput' \
AIEYES_OPENCODE_LIVE_REPLY='{"action":"approveAlways"}' \
  cargo test -p aieyes-core --lib live_server_card -- --ignored --nocapture
```

第二个变量的阶段取 `needsInput`、`tool` 或 `complete`；不设 `AIEYES_OPENCODE_LIVE_REPLY` 时只打印卡片，不提交。

| 项 | 结果 |
| --- | --- |
| 发现手动启动的服务 | `ps` + `lsof` 找到该监听地址 |
| 命令审批 + 始终允许 | 卡片为 Shell / `mkdir -p livedir`，始终允许的说明为 `mkdir *`；提交后 `confirmed`，目录已创建 |
| 执行中排队指令 | `followUp.mode` 为 `queue`，提交后 `confirmed`，回执 `delivery: "queue"` |
| 中断 | 执行中返回 `confirmed`；空闲时再次中断返回 `blocked`（没有正在执行的任务） |
| 结束后的后续指令 | `mode` 为 `newTurn`，提交后 `confirmed` |

拒绝说明、文件差异、表单填写与取消、并行请求和 400 / 401 的响应只用 curl 对同一服务核对过，核心代码对这些路径的测试使用据此保存的样本和模拟服务。界面已接入这些字段（自动化覆盖见下节），未做弹窗实机验收。

## 2026-11-26 Windows / Linux 交互弹窗：新卡片字段

自动化覆盖（Chromium 与 WebKit，模拟核心返回）：`node scripts/test-orbit-interaction-ui.cjs [webkit]`，包含扩展审批决定、计划、文件差异、MCP 表单、多请求切换、后续指令与中断、只读卡片和各回执状态。弹窗尺寸逻辑由 `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` 中的 `orbit_popover_widens_for_a_card_on_a_running_session` 覆盖。

以下需要在 Windows 和 Linux 实机上确认，本次未执行：

| 场景 | 预期 |
| --- | --- |
| Claude 计划确认 | 卡片显示计划全文，可滚动；「继续修改计划」展开反馈输入行 |
| Codex 文件修改审批 | 首个文件展开显示差异，其余折叠，键盘 Enter 可展开 |
| MCP 表单含密码字段 | 输入被遮盖；切换标签或状态刷新后内容保留；提交后清除 |
| OpenCode 两个并行权限请求 | 显示「第 1 个请求，共 2 个」，切换后批准的是所选请求 |
| 进行中的 OpenCode 会话 | 列表行出现「指令」按钮；发送后提示已排队；「中断本轮」需两次确认 |
| 仅有进行中会话时打开后续指令卡片 | 弹窗变宽并随卡片调整高度，关闭卡片后恢复列表尺寸 |
| 远程只读审批 | 无跳转按钮，说明需回到对应主机的原终端 |

## 2026-12-16 三端一致性补充

`npm --prefix apps/desktop run test:platform-consistency` 在隔离预览中比较 Windows/Linux 默认风格的相同内容，覆盖主窗口／面板、宽／窄尺寸、浅／深色共 16 个场景，检查最终计算样式、横向溢出、0～100 排序、SSH 引用、圆环依赖和全屏隐藏偏好的保存／失败回滚，已接入 `test:ui`。截图与样式记录写入 `.build/ui-unification/`。原生搜索与算法回归分别在 `verify-native-navigation.swift`、`verify-platform-consistency.swift`，后者已接入 `test-native.sh`。另用隔离模拟数据检查原生唤醒卡的浅色／深色窄窗，以及圆环有读数／关闭／示例三种预览，截图保存在 `.build/ui-unification/native/`。

W-05 历史记录验证的是默认自动隐藏行为。本次新增的可选开关仍需真实 Windows 验收：全屏中关闭后立即显示、打开后隐藏；退出全屏后原位恢复且不抢焦点；手动隐藏不被覆盖；重启保留选择。此开关不改变全屏提示音静音规则。浏览器预览与 macOS 上的宿主测试不替代 Windows HWND、Linux GTK／Wayland、多显示器及 DPI 验收。
