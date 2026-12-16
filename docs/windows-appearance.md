# Windows 外观与交互

## 当前规格（2026-12-16）

本节优先于后面的历史记录；Windows/Linux Web 控件使用 4px 圆角，卡片与菜单容器使用 12px；普通按钮平底细边框，工具栏／行内轻操作无边框，主按钮实心。卡片与控件取消亮边、内阴影及重复外阴影，选中只用柔和底色，焦点保留单层轮廓。macOS 不套用这一套控件改造。

默认风格与 Linux 共用 15／14／12 字号、控件圆角、间距及选中底色，不再按 Windows 平台覆盖为较小字号和胶囊控件。原生标题栏、窗口圆角、字体回退与 Mica／Acrylic 材质保留平台差异；glass／hud／console／vitals 仅在用户选择对应风格时生效。

文字菜单不透明；对话框和页面遮罩依照最终选择保持原来的透明参数。主窗口分区与新增按钮为 32px，行内辅助为 24px，面板保持紧凑。今日用量使用一行组合和更明显的数字层次，窄窗口分两行。

账户名称和邮箱保持单行省略并保留完整提示，资源标签不换行、由走势图让出空间，刷新间隔使用短输入框与同行单位。更新提示随语言切换；数据源筛选对可识别的默认名称显示 Agent 与主机别名，不改写保存的名称。

“设置 → 外观”中，主窗口与面板可分别选择默认、Mica、Acrylic、不透明；默认仍为 Mica／Acrylic。界面分开显示用户选择与实际生效材质；系统关闭透明或旧系统回退时不覆盖原偏好。Windows 11 25H2 已验证独立切换、保存、重启恢复与不透明回退。

以下各节为历史记录，其中的 16px 卡片、26px 常规控件、控件阴影和高光描述不代表当前规格。

## 表面协调修正（2026-10-17）

“高光”指边缘的白色亮边，与透明底色、分类染色和外部阴影分别管理。Windows 浅色亮边降至 12%、深色降至 4%，卡片与弹出层保留轻微深度阴影，不再通过整批清空阴影来减弱亮边。主窗口和悬浮面板原有底色透明参数保持不变；分类染色卡片在原生材质成功时保持 35% alpha，避免混色把透明卡片变实。嵌套资源分组只叠加 8% 分类色，不重复铺设卡片底色或阴影。

双端控件采用柔和底色。共享设计令牌管理普通控件 30%、输入框 36%、强调色 12% 及悬停、按下、描边强度；保存、确认等主要操作也使用淡强调色，危险操作保留语义色。Windows 菜单和弹窗在对应窗口 Acrylic / Blur 成功时采用 64% 底色与单层模糊，不透明模式和辅助功能设置仍使用实色降级。选中项使用淡色，不再叠加接近实色的白色块。

macOS 的共享 ButtonStyle / TextFieldStyle 沿用 Button、TextField 的动作、快捷键与输入机制，保留系统选择器、开关及菜单行为。`control-appearance-checks.cjs` 检查实际绘制颜色、菜单透明范围、亮边强度、原生材质失败及减少透明度降级，避免仅用“alpha 小于 1”放过接近不透明的表面。下文较早版本的高光与实色控件说明以本节为准。

原生焦点、输入与快捷键回归包含在 `sh scripts/test-native-theme.sh`。运行原生截图矩阵时，如本机 Metal 文字识别后端停滞，可使用 `AIEYES_OCR_CPU_ONLY=1 sh scripts/test-ui-native-render.sh`；识别精度和全部文字断言保持相同。

Windows 使用本地鸿蒙黑体，内容尺寸以当前原生 macOS 界面为参照，保留独立的左侧导航。概览、服务器、全部设置、弹窗和展开的悬浮面板共用控件与图表样式；Linux 使用同一套内容规则。主窗口与展开的悬浮面板分别请求原生桌面材质；网页仅在对应窗口的原生调用成功后启用半透明表面。

## 字体与尺寸

| 项目 | Windows 逻辑像素 |
| --- | --- |
| 主窗口默认客户区 | 1294 × 840（1080 × 800 内容 + 214 侧栏 + 40 标题栏） |
| 主窗口最小尺寸 | 640 × 440，受显示器工作区约束 |
| 侧栏展开 / 收起 | 214 / 72，开关不调整窗口尺寸或字号 |
| 展开的悬浮面板 | 450 × 720，受工作区约束 |
| 正文 / 次级文字 / 说明文字 | 15 / 14 / 12 |
| 主标题 / 小节标题 | 22 / 16 |
| 面板概览 / 限额标题 | 17 / 20 |
| 主要数值 | 24 |
| 常规按钮 / 紧凑选择器 / 输入框 | 24 / 24 / 26 |
| 开关 / 滑块 | 42 × 20 / 16 × 16 |
| 悬浮面板内边距 / 统计卡片间距 | 12 / 10 |
| 悬浮面板顶部图标框 / 底部图标按钮 | 34 / 28 |
| 悬浮面板分段选择器可见宽度 | 120；原生布局容器宽 264，不是控件宽度 |
| 资源与限额进度条 | 4，实色填充，无凹槽阴影 |
| 资源圆环 | 48 / 72，描边 5 |
| 窗口 / 卡片 / 控件 / 弹出层圆角 | 8 / 16 / 6 / 12 |
| 账号切换按钮圆角 | 8 |

字体文件来自 OpenHarmony 的 `resources` 仓库，固定版本及 SHA-256 位于 [sources.json](../apps/desktop/web/fonts/sources.json)。Regular、Medium、Bold 三个原始 TTF 共约 23.5 MiB；没有子集化或修改。Windows 和 Linux 的 WebView 使用本地 `@font-face`；Windows 原生桌宠文字使用 GDI+ 私有字体集合，Linux 使用进程内私有 Fontconfig 配置供 Pango 和 GTK 渲染，不需要用户安装字体。Linux 从同一份内嵌资源加载字体及许可，保留系统原生控件的字号。代码、路径仍使用等宽字体。

在「设置 → 常规 → 外观」展示字体署名和完整许可。打包前运行 `check-bundled-fonts.cjs` 检查文件尺寸、哈希及许可。正文和图表共用字体，字体加载完成后重绘图表。模型分布及每日模型明细的复制按钮已移除，文字仍可选中复制。

## 共享样式维护

[ui-design-tokens.json](ui-design-tokens.json) 是字号、间距、控件尺寸、圆角、颜色及图表几何的唯一生成源。运行：

```sh
python3 scripts/sync-ui-design-tokens.py
python3 scripts/sync-ui-design-tokens.py --check
```

脚本生成 [DesignTokens.swift](../apps/macos/Sources/Aieyes/DesignTokens.swift) 和 [tokens.css](../apps/desktop/web/tokens.css) 中的标记区域；`scripts/ci-checks.sh` 检查是否同步。不要直接修改生成区域。Swift 保留现有系统字体、字重和材质，Web 的常规、强调、粗体分别使用随包的 400、500、700 字体文件。原生已有常量只做等值替换。

Web 专用的控件表面、边缘阴影与设置卡片降级色在 `tokens.css` 的非生成区域维护；这些变量不改变 macOS 原生界面或共享尺寸。

[controls.css](../apps/desktop/web/controls.css) 管理共用按钮、输入框、开关、分段选择器、表单和弹出层；[panel.css](../apps/desktop/web/panel.css) 管理悬浮面板布局；[style.css](../apps/desktop/web/style.css) 管理页面及保留的 Windows 侧栏。内容断点以可用内容宽度为准，避免侧栏收起或 Linux 窗口尺寸变化时产生额外空列。悬浮面板保留固定头部、底部和单一内容滚动区。

弹窗采用各自的原生参考宽度：目录 570、主机 620、价格 520、API 530、账号选择与排序 440、估值管理 660、数据源自动估值 600、确认 460。所有宽度受当前客户区限制，内容可滚动，底部按钮保持可达。`showEditor` 的 `kind` 和 `quotaDialog` 的 `layout` 仅指定外观，不改变操作逻辑。

模型分布使用带间隙的 SVG 圆环；零数据保留空环，单模型闭合绘制，多模型保留中心空白。资源圆环使用固定 5 像素描边；趋势图、图例和热力图读取共享尺寸与现有主题配色。趋势图日期根据实际字体宽度限制在画布内，窄窗口或长日期范围下减少重叠刻度。图标统一由 [icons.js](../apps/desktop/web/icons.js) 提供，侧栏和窗口控制仍保留原来的设计。

主窗口普通材质与悬浮面板的表面并不相同；Web 不透明模式分别使用原生截图的中性底色。原生材质成功时仍使用各窗口的透明参数，减少透明度与高对比度规则优先。

## 控件与设置卡片（2026-10-15）

设置分组采用悬浮面板卡片的轻薄表面、16 像素圆角与细边框。在主窗口 Acrylic / Blur 成功时直接复用面板卡片的 `--panel` 底色；不透明模式使用浅灰 `#F1F2F4`、炭灰 `#303238`。设置侧栏透明，嵌套卡片通过分隔线和留白分组，避免重复叠加底色。窗口原生材质及其检测逻辑沿用现有实现。

复选框统一为 16 × 16，开关保持 42 × 20，标签间距为 8 像素并对齐首行。复选框保留原生输入、键盘、禁用及表单语义；高对比度模式恢复系统复选框外观。按钮、输入框和选择器共用轻边框、轻阴影及悬停、按下、焦点和禁用反馈。

外观页的四个下拉框共用 220 像素列宽；可用内容宽度不足时，标签与选择器上下排列。普通选择器保持 26 像素、紧凑筛选器保持 24 像素。Windows 的自绘单选菜单沿用原控件占位，Linux 与高对比度模式使用原生单选控件。多选按钮与单选框共用箭头，长标题省略时保留完整提示。弹层显示后按实际高度定位，短列表贴近按钮，窗口缩放时重新限制在客户区内。

`test-windows-ui.cjs` 增加 [control-appearance-checks.cjs](../scripts/control-appearance-checks.cjs) 验收：Windows/Linux 明暗设置、透明与不透明表面、最小窗口、复选框与首行文字几何、100% / 125% / 150% / 200% 缩放、原生表单值、键盘选择、多选菜单缩放及高对比度。控件截图输出到指定 `AIEYES_UI_OUT` 目录下的 `controls/`。这些是 Chromium 合成数据检查，不替代 Windows 原生材质和系统 DPI 实测。

## Windows 质感与动效（v0.1.41）

[windows.css](../apps/desktop/web/windows.css) 在共享样式之上增加轻玻璃高光、卡片边缘和分层阴影，Windows 与 Linux 共用这些外观（Linux 不使用网页模糊，Mica／Acrylic 等原生材质仅限 Windows），菜单与弹窗使用更实的底色以保证文字可读。覆盖主窗口、设置、按钮、输入控件、菜单、弹窗和展开的悬浮面板。配色取自已有主题，鸿蒙黑体、共享字号、布局尺寸、圆角和桌宠行为沿用原规范。只有弹出层使用网页模糊，卡片与行不重复叠加模糊；不透明材质和减少透明度设置会取消弹出层模糊。

[single-select.js](../apps/desktop/web/single-select.js) 保留原生 `select` 作为表单值、校验和尺寸的来源，在相同矩形上显示可访问的单选按钮。方向键、Home / End、Page Up / Down 和输入文字只预览选项；Enter、Space 或 Tab 提交，Escape、再次点击按钮或点击外部取消预览。禁用选项会跳过，动态选项、属性赋值、表单重置与校验会同步到可见控件。单选与多选菜单互斥；下拉展开时后台刷新保留当前页面，关闭后补上延迟的数据更新。Linux 与 Windows 使用同一控件；不支持 Popover API 的 WebView 和高对比度模式保留原生单选控件。

[motion.js](../apps/desktop/web/motion.js) 提供有限时长的弹性反馈：按钮按下 80 ms、菜单展开约 240 ms、导航选中背景及侧栏 260 ms、页面进入 220 ms、弹窗展开 300 ms。页面只在实际切换时进入，后台数据刷新不重播；侧栏先提交布局，再用位移和裁剪过渡。弹窗和菜单逻辑关闭、焦点恢复保持同步，CSS 负责退场画面。快速反向操作会终止旧动画，悬浮面板隐藏、页面隐藏和减少动态效果会清理待执行动画。

真实动画开启的浏览器回归位于 [test-windows-interactions.cjs](../scripts/test-windows-interactions.cjs)，已接入 `npm --prefix apps/desktop run test:ui`。测试覆盖键盘提交与取消、单次表单事件、保存回退、原生值同步、动态选项和控件类型、多个禁用分组、焦点、嵌套 Escape、后台刷新保护、快速开合、窄窗口定位与动效中断。截图默认输出到 `.local/windows-ui-sync/interactions/`，Desktop CI 会保存这些图片。

```sh
npm --prefix apps/desktop run test:windows-interactions
node scripts/preview-windows-motion.cjs
```

第二条命令用合成数据录制浅深色主窗口与面板，输出四段 WebM 和可直接打开的 `.local/windows-ui-sync/motion/index.html`；可用 `AIEYES_UI_OUT` 指定其他目录。录制使用实际页面与共享字体，原生材质状态由夹具模拟，不代表 DWM 实际桌面透出效果。

## 原生材质

| 系统与设置 | 主窗口 | 悬浮面板 |
| --- | --- | --- |
| Windows 11 build ≥ 22621 | Mica（`DWMSBT_MAINWINDOW`） | Desktop Acrylic（`DWMSBT_TRANSIENTWINDOW`） |
| Windows 10 build ≥ 17763、较早的 Windows 11 | 原生 Blur，带浅 / 深色底色 | 同主窗口 |
| 不支持、原生调用失败、关闭系统透明效果或高对比度 | 不透明 | 不透明 |

`desktop_info` 和 `desktop:status` 返回 `materials: {main, floating}`；原来的 `material` 保留为主窗口材质别名。悬浮面板不会根据主窗口的成功状态自行开启透明。主题和系统设置变化时重新计算两者；面板重建会清除旧 HWND 的材质缓存。

Mica 只取样桌面壁纸，不透出后面的窗口；主窗口失去激活时由系统换成纯色，与其他 Windows 应用一致。DWM 对未激活窗口的 Acrylic 同样只画纯色回退，而单击桌宠打开的面板不抢键盘焦点，原本会一直显示为平涂的灰色。因此面板显示后用 `WM_NCACTIVATE` 把框架绘制为激活状态，不改变焦点，也不产生焦点事件；面板失去激活但仍打开时（例如 Alt+Tab）重新设置。

浅色 / 深色主窗口网页底色 alpha 分别为 .18 / .28，面板为 .12 / .20；卡片保留轻微底色，菜单和输入控件使用较强底色。实际桌面透出程度由系统材质与网页底色共同决定。减少透明度和强制颜色模式在网页侧同样恢复不透明底色。

Windows 11 使用系统圆角；Windows 10 保留系统直角窗口及其阴影，网页通过 `data-corners=square` 去掉自身圆角，不再裁剪窗口区域。最大化恢复方角。原生桌宠保留独立的点击、拖动与焦点逻辑。

标题栏由页面绘制，原生行为由两部分补齐。拖动区设置 `app-region: drag`，WebView2（wry 已开启非客户区支持）把它当作系统标题栏：拖动、贴靠、双击最大化/还原、右键系统菜单都由系统处理；不支持 `app-region` 的旧运行时仍走 Tauri 的拖动区。Windows 11 的 Snap Layouts 要求顶层窗口对最大化按钮返回 `HTMAXBUTTON`，而按钮位于 WebView2 子窗口内，顶层窗口收不到命中测试。因此 [caption_hit.rs](../apps/desktop/src-tauri/src/caption_hit.rs) 在最大化按钮上方放一个不绘制的分层子窗口（`WS_EX_LAYERED | WS_EX_NOREDIRECTIONBITMAP`），由它返回 `HTMAXBUTTON`，单击时发送 `SC_MAXIMIZE`/`SC_RESTORE`，并把悬停与按下状态发给页面（`desktop:caption`，按钮加 `.hover`/`.pressed`）。分层子窗口要求应用清单声明 Windows 8 及以上兼容，见 [windows-app-manifest.xml](../apps/desktop/src-tauri/windows-app-manifest.xml)。还原状态下，按钮顶部的缩放边框仍归 Tauri 的缩放窗口。Windows 10 没有 Snap Layouts，不创建这个子窗口，按钮保留页面自己的悬停和提示。

主窗口以隐藏状态创建，避免透明窗口先显示一块只有材质的空白。网页外壳布局完成后调用 `desktop_main_ready`：窗口先以 DWM cloak 状态显示（系统照常合成，但不上屏），页面在显示后的窗口内再绘制一帧，然后解除 cloak。隐藏时绘制的帧在窗口显示后不会复用，直接显示仍会先露出约 0.14 s 空白。页面没有回报时，原生层 0.5 s 后自行解除 cloak，3 s 后直接显示窗口。

## 验证与复现

```sh
node scripts/check-bundled-fonts.cjs
node --test scripts/test-desktop.mjs scripts/test-multiselect.mjs
AIEYES_UI_OUT=.local/windows-appearance/after node scripts/test-windows-ui.cjs
node scripts/test-agent-settings-ui.cjs
node scripts/test-theme-sync-ui.cjs
pwsh -File scripts/test-windows-panel.ps1
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --locked --features custom-protocol,native-tray
cargo clippy --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets --locked --features custom-protocol,native-tray -- -D warnings
```

浏览器检查覆盖六类数据场景、浅深色、设置页、640 × 440、侧栏开关、100% / 125% / 150% / 200% 缩放、实际渲染字体、两窗口独立材质、减少透明度、高对比度及本地字体许可。它检查 CSS 的透明度与布局，不代表真实 DWM 毛玻璃验收。

`test-windows-ui.cjs` 同时调用 [ui-alignment-checks.cjs](../scripts/ui-alignment-checks.cjs)：验证 Windows/Linux 在 640–1800 宽度下的卡片布局、缓存列、八类弹窗、SVG 圆环空心区域，以及 450 × 720 / 360 × 480 面板中的控件、菜单和固定头尾。另以实际 Canvas 字形边界验证 0–365 天、Token / USD 两种模式的趋势日期，确保标签完整且不重叠。截图前等待实际字体加载。

此前 Windows 外观工作已在 macOS 宿主验证桌面 / 多选 Node 测试、Tauri Rust 测试、Clippy 和 Windows 原生模块交叉类型检查。当前交互回归使用 Agents 页面及 `settings.patch`，服务器移除后检查焦点返回“添加主机”。本轮样式改动的验证单独记录在上述实施记录中。

Windows / Linux 安装包及 Windows 原生面板交互由 Desktop 和 Release 工作流构建、验证。浏览器预览及托管 CI 不能替代 Windows 10 / 11 材质、混合 DPI、原生桌宠字体和安装流程的交互桌面验收。已有交互测试提供可选的桌面像素验证，在启用透明效果的交互桌面中运行：

```powershell
./scripts/build-desktop.ps1 release
./scripts/test-windows-panel.ps1 -VerifyMaterials
```

该选项交替显示两种纯色背景，在 DWM 可见边框内采集主窗口与悬浮面板的边缘像素；`GetWindowRect` 还包含不可见的缩放边框，那里总是透出桌面，不能用来判断材质。build ≥ 22621 时先读取 `DWMWA_SYSTEMBACKDROP_TYPE`：单击桌宠打开、未激活的面板（Acrylic）必须随背景变化；主窗口（Mica）只取样壁纸，必须不透出后面的窗口。更早的系统两者都按模糊验证。截图和结果写入 `.local/windows-ui-sync/native/`。默认测试继续覆盖焦点保持、外部点击关闭、固定、重建及关闭后无残影，并检查面板是工具窗口（不进任务栏和 Alt+Tab），以及全屏应用期间桌宠隐藏、结束后回到原位且不抢焦点。背景窗口只占工作区，因为覆盖整个屏幕的无边框窗口会被系统视为全屏应用。

脚本是无 BOM 的 UTF-8，需用 PowerShell 7（`pwsh`）运行；Windows PowerShell 5.1 会按系统代码页读取中文菜单名，导致解析失败。
