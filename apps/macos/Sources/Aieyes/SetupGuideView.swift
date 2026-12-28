import SwiftUI

/// Reads existing results only. Opening help never probes a CLI or runs a task.
@MainActor final class SetupGuideObservations: ObservableObject {
    @Published var dashboard: Dashboard?
    @Published var wakeups: [WakeRecord]?
    @Published var errors: Set<String> = []
    @Published var loading = false
    private let dashboardEngine = EngineClient(configurationOnly: true, idleTimeout: 60)
    private let taskEngine = EngineClient(configurationOnly: true, idleTimeout: 60)
    func load() async {
        guard !loading, !CommandLine.arguments.contains("--render") else { return }
        loading = true; errors = []
        defer { loading = false }
        async let summary: Dashboard = dashboardEngine.call("dashboard.summary")
        async let tasks: [WakeRecord] = taskEngine.call("wakeups.list")
        do { dashboard = try await summary } catch { dashboard = nil; errors.insert("dashboard") }
        do { wakeups = try await tasks } catch { wakeups = nil; errors.insert("wakeups") }
    }
}

struct SetupGuideView: View {
    @ObservedObject var model: AppModel
    var finish: () -> Void
    @State private var goalFilter = "all"
    private var selectedGoals: [SetupGuide.Goal] {
        SetupGuide.goals.filter { goal in
            if goalFilter == "all" { return goal.id != "hosts" || scene != "local" }
            if goal.id == "hosts" { return scene != "local" || goalFilter == "hosts" }
            return goal.id == "usage" && goalFilter != "hosts"
        }
    }
    private var goalChoice: some View {
        VStack(alignment: .leading, spacing: 12) {
            Picker(L("目标"), selection: $goalFilter) {
                Text(L("全部")).tag("all")
                Text(L("用量记录")).tag("usage")
                Text(L("账户额度")).tag("quota")
                Text(L("服务器资源")).tag("hosts")
            }.pickerStyle(.segmented).controlSize(.large).labelsHidden()
            if firstRun {
                VStack(alignment:.leading, spacing:12) {
                    HStack {
                        Text(goalFilter == "quota" ? L("账户额度") : goalFilter == "hosts" ? L("服务器资源") : L("今日用量")).font(AppFont.section)
                        Spacer()
                        Text(L("示例数据")).stateLabel(Palette.warn)
                    }
                    HStack(spacing:24) {
                        if goalFilter == "quota" {
                            example("5h " + L("剩余"), "65%", 0.65)
                            example("7d " + L("剩余"), "58%", 0.58)
                        } else if goalFilter == "hosts" {
                            example("CPU", "42%", 0.42)
                            example(L("内存"), "25%", 0.25)
                        } else {
                            example("Token", "450K", nil)
                            example(L("API 等价成本"), "$15.43", nil)
                        }
                    }
                }.readingBlock()
            }
        }
    }
    private func example(_ label: String, _ value: String, _ fraction: Double?) -> some View {
        VStack(alignment:.leading,spacing:6) {
            Text(label).font(AppFont.secondary)
            Text(value).font(AppFont.title).monospacedDigit()
            if let fraction { ReadingBar(value:fraction) }
        }.frame(maxWidth:.infinity,alignment:.leading)
    }
    @StateObject private var observations = SetupGuideObservations()
    @AppStorage("setup.scene.v1") private var savedScene = ""
    @AppStorage("setup.expanded.v2") private var expanded: String?
    private var expandedGoals: String {
        expanded ?? (firstRun ? "" : "usage,network,refresh,hosts,wakeups,panel,prices,notifications")
    }
    @AppStorage(NativePanelKey.accounts.rawValue) private var panelPreference = "{}"
    private var scene: String { ["local", "ssh", "mixed"].contains(savedScene) ? savedScene : model.settings.hosts.isEmpty ? "local" : model.settings.localDeviceEnabled == false ? "ssh" : "mixed" }
    private var checks: SetupGuideChecks {
        .init(settings: model.settings, dashboard: observations.errors.contains("dashboard") ? nil : observations.dashboard ?? model.dashboard, hosts: model.hosts, wakeups: observations.wakeups, errors: observations.errors, scene: scene, panelPreference: panelPreference)
    }
    private var firstRun: Bool { SetupGuide.needsSetup(model.settings) }
    private func expansion(_ id: String) -> Binding<Bool> {
        Binding(get: { expandedGoals.split(separator: ",").contains(Substring(id)) }, set: { value in
            var ids = Set(expandedGoals.split(separator: ",").map(String.init))
            if value { ids.insert(id) } else { ids.remove(id) }
            expanded = ids.sorted().joined(separator: ",")
        })
    }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Surface(title: L("你想用 Aieyes 做什么？")) {
                    FlowLayout(spacing: 12) {
                        Picker(L("使用场景"), selection: Binding(get: { scene }, set: { savedScene = $0 })) {
                            Text(L("仅本机")).tag("local"); Text(L("仅 SSH 服务器")).tag("ssh"); Text(L("本机与 SSH")).tag("mixed")
                        }.fixedSize()
                        Button(observations.loading ? L("正在读取状态…") : L("重新读取状态")) { Task { await observations.load() } }.disabled(observations.loading)
                        Button(L("返回总览"), action: finish)
                    }
                    goalChoice
                    if firstRun {
                        if scene != "ssh" && goalFilter == "quota" {
                            Button(L("添加账户")) { model.openSettings(.init(section:"accounts")) }.buttonStyle(.aieyesPrimary)
                        } else if scene != "ssh" && goalFilter == "hosts" {
                            Button(L("配置机器")) { model.openSettings(.init(category:"servers")) }.buttonStyle(.aieyesPrimary)
                        } else {
                        HStack {
                            Text(scene == "ssh" ? L("先连接服务器，再选择日志目录") : L("统计本机用量只需日志目录，账户额度可稍后配置"))
                            Spacer()
                            Button(scene == "ssh" ? L("添加 SSH 主机") : L("选择目录")) {
                                if scene == "ssh" { model.openSettings(.init(category: "servers", section: "add-host")) }
                                else { model.openSettings(.init(section: "machines")) }
                            }.buttonStyle(.aieyesPrimary)
                        }
                    }
                    }
                    if !observations.errors.isEmpty { Text(L("部分状态读取失败，请重试或打开对应设置。")).font(AppFont.secondary).foregroundStyle(Palette.warn) }
                }
                if selectedGoals.count == 1, let goal = selectedGoals.first { goalCard(goal) }
                else { GuideCardLayout { ForEach(selectedGoals) { goal in goalCard(goal) } } }
                Surface {
                    DisclosureGroup(isExpanded: expansion("more")) {
                        VStack(alignment: .leading, spacing: 16) {
                            ForEach(Array(SetupGuide.more.enumerated()), id: \.offset) { _, item in
                                Divider()
                                Text(item.0).font(AppFont.section)
                                Button(destinationLabel(item.2)) { model.openSettings(item.2) }
                            }
                        }.padding(.top, 12)
                    } label: {
                        VStack(alignment: .leading, spacing: 6) { Text(L("更多功能")).font(AppFont.section) }
                    }
                }
            }.padding(22).background(OverlayScrollStyle()).background(ScrollMemory(key: "setup", ready: !observations.loading))
        }.font(AppFont.body).task { await observations.load() }
    }
    private func goalCard(_ goal: SetupGuide.Goal) -> some View {
        let narrowed = goal.id == "usage" && goalFilter != "all"
        let rows = checks.rows(goal.id).filter { row in
            !narrowed || (goalFilter == "quota") == (row.destination.accountKey != nil || row.destination.section == "accounts")
        }
        let warnings = rows.filter { $0.level == "warn" }.count, pending = rows.filter { $0.level == "pending" }.count
        let status = warnings > 0 ? L("{0} 项需检查" , warnings) : pending > 0 ? L("{0} 项待配置或验证" , pending) : L("查看当前状态")
        return Surface {
            DisclosureGroup(isExpanded: expansion(goal.id)) {
                VStack(alignment: .leading, spacing: 12) {
                    Divider()
                    ForEach(Array(rows.enumerated()), id: \.offset) { _, row in checkRow(row) }
                    if narrowed && goalFilter == "usage" {
                        Text(L("价格为可选项，不影响 Token 统计")).foregroundStyle(.secondary)
                    }
                    if goal.id == "usage" && goalFilter != "usage" {
                        FlowLayout(spacing: 8) {
                            ForEach(CoreContract.agentProviders, id: \.self) { provider in
                                Button { model.openSettings(.init(provider: provider, section: "accounts")) } label: { ProviderIdentity(provider: provider, markSize: 20) }
                            }
                        }
                    }
                    FlowLayout(spacing: 8) {
                        ForEach(Array(goal.actions.filter { !narrowed || ($0.destination.section == "accounts") == (goalFilter == "quota") }.enumerated()), id: \.offset) { _, action in Button(action.title) { model.openSettings(action.destination) } }
                    }
                    if goal.id == "network" { networkHelp }
                    else if !narrowed { DisclosureGroup(L("配置步骤")) {
                        ForEach(Array(goal.steps.enumerated()), id: \.offset) { index, text in Text("\(index + 1). " + text).fixedSize(horizontal: false, vertical: true) }
                        if !goal.help.isEmpty { Text(goal.help).font(AppFont.secondary).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) }
                    } }
                }.padding(.top, 12)
            } label: {
                VStack(alignment: .leading, spacing: 8) {
                    Text(narrowed ? (goalFilter == "usage" ? L("用量记录") : L("账户额度")) : goal.title).font(AppFont.section).fixedSize(horizontal: false, vertical: true)
                    Text(status).font(AppFont.secondary).foregroundStyle(warnings > 0 ? Palette.warn : Color.secondary)
                }
            }
        }
    }
    private func destinationLabel(_ target: SettingsDestination) -> String {
        if target.accountKey != nil { return L("管理账户") }
        switch target.normalizedCategory {
        case "servers": return L("配置机器")
        case "prices": return L("设置价格")
        case "wakeups": return L("管理任务")
        default: break
        }
        return ["accounts": L("管理账户"), "machines": L("选择目录"), "api": L("配置 API"), "valuation": L("管理采样"), "appearance": L("设置外观"), "desktop": L("设置桌宠"), "network": L("设置网络"), "refresh": L("调整刷新"), "notifications": L("设置通知"), "advanced": L("高级设置"), "updates": L("检查更新")][target.section ?? ""] ?? L("接入 Agent")
    }
    private func checkRow(_ row: SetupGuide.Check) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(row.label).font(AppFont.section).fixedSize(horizontal: false, vertical: true)
            FlowLayout(spacing: 8) {
                Text(row.status.title).stateLabel(row.level == "warn" ? Palette.warn : row.level == "ok" ? Palette.ok : Palette.accent)
                Text(row.text).font(AppFont.body).fixedSize(horizontal: false, vertical: true)
            }
            if let time = row.updatedAt, time > 0 {
                Text(L("上次数据：") + Date(timeIntervalSince1970: time).formatted(Date.FormatStyle(date: .numeric, time: .standard).locale(AieyesLocale.locale))).font(AppFont.caption).foregroundStyle(.secondary)
            }
            if !row.details.isEmpty {
                DisclosureGroup(L("状态说明")) { Text(row.details).font(AppFont.secondary).foregroundStyle(.secondary) }
            }
            Button(destinationLabel(row.destination)) { model.openSettings(row.destination) }
            Divider()
        }
    }
    @ViewBuilder private var networkHelp: some View {
        if scene != "ssh" {
            Text(L("本机：检查应用代理及目录的独立代理。"))
            Button(L("网络设置")) { model.openSettings(.init(category: "general", section: "network")) }
        }
        if scene != "local" {
            Text(L("服务器：在下方选择账户与机器，按需配置前置命令。"))
            DisclosureGroup(L("服务器代理配置示例")) {
                VStack(alignment: .leading, spacing: 10) {
                    Text(L("设置服务器可访问的代理地址："))
                    command("export http_proxy=http://PROXY_HOST:PORT\nexport https_proxy=http://PROXY_HOST:PORT")
                    Text(L("或加载已有代理脚本："))
                    command("source /path/to/proxy")
                    Text(L("127.0.0.1 指服务器自身。应用代理不会自动传给远端；ProxyJump / ProxyCommand 仅用于 SSH 连接。前置命令用于账户授权、切换、额度查询和定时唤醒。"))
                }.font(AppFont.secondary).foregroundStyle(.secondary)
            }
        }
    }
    private func command(_ text: String) -> some View {
        Text(text).font(.system(size: DesignTokens.fontCaption, design: .monospaced)).textSelection(.enabled).fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading).padding(10).background(Palette.accent.opacity(0.07), in: RoundedRectangle(cornerRadius: DesignTokens.radiusControl))
    }
}

/// Keep source and keyboard order while placing the next goal in the shorter column.
private struct GuideCardLayout: Layout {
    private func frames(_ width: CGFloat, _ subviews: Subviews) -> [CGRect] {
        let gap: CGFloat = 14
        let columns = width >= 694 ? 2 : 1
        let cardWidth = columns == 1 ? width : (width - gap) / 2
        var heights = Array(repeating: CGFloat.zero, count: columns)
        return subviews.map { view in
            let column = columns == 2 && heights[1] < heights[0] ? 1 : 0
            let height = view.sizeThatFits(.init(width: cardWidth, height: nil)).height
            defer { heights[column] += height + gap }
            return CGRect(x: CGFloat(column) * (cardWidth + gap), y: heights[column], width: cardWidth, height: height)
        }
    }
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.replacingUnspecifiedDimensions(by: CGSize(width: 340, height: 0)).width
        let available = width.isFinite ? width : 694
        return CGSize(width: available, height: frames(available, subviews).map(\.maxY).max() ?? 0)
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (view, frame) in zip(subviews, frames(bounds.width, subviews)) {
            view.place(at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY), anchor: .topLeading, proposal: .init(frame.size))
        }
    }
}
