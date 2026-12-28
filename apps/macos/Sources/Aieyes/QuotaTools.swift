import SwiftUI
import Charts

struct AutomaticValuationControls: View {
    @SurfaceModel var model: AppModel
    var sources: [AgentSource]
    private var eligible: [AgentSource] { sources.filter { model.settings.supports($0.provider, "valuation") } }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        if !eligible.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                Text(L("数据源自动估值")).font(AppFont.section)
                Text(eligible.contains { $0.provider == "codex" } ? L("估算 5 小时 / 7 天额度及 credits 的 API 等价价值") : L("估算 5 小时 / 7 天额度的 API 等价价值")).font(AppFont.secondary).foregroundStyle(.secondary)
                ForEach(eligible) { source in AutomaticValuationSourceControls(model: model, source: source) }
                if eligible.contains(where: { $0.provider == "codex" }) {
                    Text(L("已暂停的机器不参与实时估值；暂停期间请勿在这些机器上使用同一账户。")).font(AppFont.secondary).foregroundStyle(.secondary)
                }
                if let error = model.automaticError { ErrorNotice(message: error).foregroundStyle(Palette.warn) }
            }
        }
    }
}
private struct AutomaticValuationSourceControls: View {
    @SurfaceModel var model: AppModel
    let source: AgentSource
    @State private var confirming = false
    private var enabled: Bool { source.autoValuation?.enabled == true }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(source.displayName)
                Spacer()
                Toggle(L("自动估值 · ") + source.displayName, isOn: Binding(get: { enabled }, set: { value in
                    if value { confirming = true }
                    else { Task { await model.configureAutomatic(source, enabled: false, confirmed: false) } }
                })).labelsHidden().toggleStyle(.switch)
            }
            Text(source.path).font(AppFont.secondary).foregroundStyle(.secondary).textSelection(.enabled)
            if enabled { Text(L(model.dashboard.sources.first { $0.id == source.id }?.autoValuationStatus?.note ?? L("等待首个实时订阅快照"))).font(AppFont.secondary).foregroundStyle(.secondary) }
        }.disabled(model.automaticSaving)
            .confirmationDialog(L("开启自动估值？"), isPresented: $confirming, titleVisibility: .visible) {
                Button(L("确认开启")) { Task { await model.configureAutomatic(source, enabled: true, confirmed: true) } }
                Button(L("取消"), role: .cancel) { }
            } message: { Text(L("我确认影响订阅额度的所有设备用量均已纳入；按日志识别 API，不确定的区间跳过。")) }
    }
}

/// Running samples, in Settings → Advanced. Sampling keeps going in the background until ended here.
struct SamplingManagementView: View {
    @SurfaceModel var model: AppModel
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        VStack(alignment: .leading, spacing: 12) {
            Text(L("采样在后台持续进行，点击“结束采样”停止。")).font(AppFont.secondary).foregroundStyle(.secondary)
            if model.runningEstimates.isEmpty { Text(L("当前没有进行中的采样")).foregroundStyle(.secondary) }
            let groups = Dictionary(grouping: model.runningEstimates, by: \.accountKey)
            ForEach(groups.keys.sorted(), id: \.self) { key in
                Label(model.settings.accounts.first { $0.key == key }?.name ?? key, systemImage:"person.crop.circle").font(AppFont.section).padding(.top,8)
                ForEach(groups[key] ?? [], id: \.recordKey) { estimate in
                VStack(alignment: .leading, spacing: 8) {
                    HStack {
                        Text(estimate.kind == "credits" ? "Credits" : L("订阅额度")).font(AppFont.section)
                        Spacer(); Text(estimate.statusLabel).stateLabel(estimate.status == "pending" ? Palette.warn : Palette.ok)
                    }
                    DisclosureGroup(L("采样依据")) {
                        VStack(alignment:.leading,spacing:10) {
                            LabeledContent(L("最近检查点"), value: estimate.checkpointAt > 0 ? Format.date(estimate.checkpointAt) : "—")
                            ForEach(Array((estimate.checkpointWindows ?? []).enumerated()),id:\.offset) { _, window in
                                LabeledContent(window.name + " · " + L("剩余")) {
                                    Text(String(format:"%.1f%%",max(0,100-window.usedPercent))).font(AppFont.section)
                                }
                            }
                            if let credits = estimate.consumedCredits { LabeledContent("Credits",value:L("已消耗 {0}",credits.formatted())) }
                            Label(estimate.hasValue ? L("已有估值") : L("尚无估值"),systemImage:estimate.hasValue ? "checkmark.circle" : "clock")
                            if let reason = estimate.calculationIssue ?? estimate.rollingExcludedReason { Text(L(reason)) }
                        }.font(AppFont.body).monospacedDigit().readingBlock()
                    }
                    Text(L(estimate.calculationNote)).font(AppFont.secondary)
                    if !estimate.reason.isEmpty { Text(L(estimate.reason)).foregroundStyle(Palette.warn) }
                    if let error = model.estimateErrors[estimate.accountKey] { ErrorNotice(message: error).foregroundStyle(Palette.warn) }
                    if model.estimateBusy.contains(estimate.accountKey) { TimelineView(.periodic(from: .now, by: 1)) { context in
                        Text((model.estimateStages[estimate.accountKey] ?? L("准备同步")) + " · " + String(Int(context.date.timeIntervalSince(model.estimateStartedAt[estimate.accountKey] ?? context.date))) + L(" 秒")).font(AppFont.secondary)
                    } }
                    HStack {
                        Button(L("查看与管理")) { Task { await model.openEstimate(estimate) } }
                        Spacer()
                        Button(estimate.kind == "credits" ? L("结束 Credits 采样") : L("结束额度采样")) { Task { _ = await model.performEstimate("stop", accountKey: estimate.accountKey, params: ["id": estimate.id], credits: estimate.kind == "credits") } }
                            .disabled(model.estimateBusy.contains(estimate.accountKey))
                    }
                }.padding(12).background(.primary.opacity(0.035), in: RoundedRectangle(cornerRadius: DesignTokens.radiusOverlay))
                }
            }
        }.frame(maxWidth: .infinity, alignment: .leading)
    }
}

@MainActor private final class EstimateHistoryReader: ObservableObject {
    let engine = EngineClient(configurationOnly: true, idleTimeout: 60)
    deinit { engine.stop() }
}

private struct RollingEstimateSeries: Decodable, Identifiable {
    struct Point: Decodable, Identifiable {
        let day: String, value: Double
        var id: String { day }
    }
    let group: String, plan: String, period: String, samplingMode: String
    let points: [Point]
    var id: [String] { [samplingMode, period, group, plan] }
    var label: String {
        let metric = switch period {
        case "fiveHour": "5h"
        case "weekly": L("7d 直接估值")
        case "weeklyRatio": L("7d 容量推算")
        default: "1000 credits"
        }
        return [metric, group, plan]
            .filter { !$0.isEmpty }.joined(separator: " · ")
    }
}

private struct RollingEstimateChart: View {
    let series: [RollingEstimateSeries]
    @State private var selectedSeries: [String]?
    @State private var selectedDay: String?
    private static let isoDay = Date.ISO8601FormatStyle().year().month().day().dateSeparator(.dash)

    private struct PlotPoint: Identifiable {
        let point: RollingEstimateSeries.Point
        let date: Date
        let run: Int
        var id: String { point.day }
    }

    var body: some View {
        if let row = series.first(where: { $0.id == selectedSeries })
            ?? series.max(by: { ($0.points.last?.day ?? "") < ($1.points.last?.day ?? "") }) {
            VStack(alignment: .leading, spacing: 8) {
                if series.count > 1 {
                    Picker(L("估值序列"), selection: Binding(get: { row.id }, set: {
                        selectedSeries = $0
                        selectedDay = nil
                    })) {
                        ForEach(series) { Text($0.label).tag($0.id) }
                    }.labelsHidden().accessibilityLabel(L("估值序列"))
                } else {
                    Text(row.label).font(AppFont.secondary)
                }
                plot(row)
                Text(L("每天使用截至当日的近 90 天有效自动样本，样本权重每 7 天减半。"))
                    .font(AppFont.secondary).foregroundStyle(.secondary)
                if row.period == "weeklyRatio" {
                    Text(L("7d 容量推算取当日 5h 滚动估值乘以同套餐的容量倍率。"))
                        .font(AppFont.secondary).foregroundStyle(.secondary)
                }
            }
        }
    }

    @ViewBuilder private func plot(_ row: RollingEstimateSeries) -> some View {
        let points = plotPoints(row.points)
        if let first = points.first, let last = points.last {
            let gaps = zip(points, points.dropFirst()).filter { $0.run != $1.run }
            let selected = points.first(where: { $0.point.day == selectedDay }) ?? last
            let reading = selected.point.day + " · " + Format.money(selected.point.value) + " USD"
            Chart {
                ForEach(gaps, id: \.1.id) { start, end in
                    ForEach([start, end]) { entry in
                        LineMark(x: .value(L("日期"), entry.date), y: .value("USD", entry.point.value),
                                 series: .value(L("估值序列"), "gap-\(end.id)"))
                            .foregroundStyle(Palette.accent)
                            .lineStyle(StrokeStyle(lineWidth: 2, dash: [4, 3]))
                            .accessibilityHidden(true)
                    }
                }
                ForEach(points) { entry in
                    LineMark(x: .value(L("日期"), entry.date), y: .value("USD", entry.point.value),
                             series: .value(L("估值序列"), "observed-\(entry.run)"))
                        .foregroundStyle(Palette.accent)
                    if entry.id == selected.id {
                        PointMark(x: .value(L("日期"), entry.date), y: .value("USD", entry.point.value))
                            .foregroundStyle(Palette.accent)
                            .symbolSize(32)
                    }
                }
                RuleMark(x: .value(L("所选日期"), selected.date))
                    .foregroundStyle(Palette.accent.opacity(0.5))
                    .lineStyle(StrokeStyle(lineWidth: 1, dash: [3]))
            }
            .chartXScale(domain: first.date.addingTimeInterval(-43_200)...last.date.addingTimeInterval(43_200))
            .chartYScale(domain: 0...max(1, points.map(\.point.value).max() ?? 0))
            .chartXAxis {
                AxisMarks(values: first.id == last.id ? [first.date] : [first.date, last.date]) { mark in
                    if let date = mark.as(Date.self) {
                        let anchor: UnitPoint = first.id == last.id ? .top : date == first.date ? .topLeading : .topTrailing
                        AxisValueLabel(anchor: anchor) {
                            Text(date.formatted(Self.isoDay)).font(AppFont.secondary)
                        }
                    }
                }
            }
            .chartYAxis {
                AxisMarks(position: .leading, values: .automatic(desiredCount: 3)) { mark in
                    AxisGridLine()
                    AxisValueLabel {
                        if let amount = mark.as(Double.self) { Text(Format.money(amount)).font(AppFont.secondary) }
                    }
                }
            }
            .chartOverlay { proxy in
                GeometryReader { geometry in
                    Color.clear.contentShape(Rectangle()).onContinuousHover { phase in
                        guard case .active(let position) = phase, let frame = proxy.plotFrame,
                              let date = proxy.value(atX: position.x - geometry[frame].minX, as: Date.self) else { return }
                        selectedDay = points.min {
                            abs($0.date.timeIntervalSince(date)) < abs($1.date.timeIntervalSince(date))
                        }?.id
                    }
                }
            }
            .frame(height: 144)
            .focusable()
            .focusEffectDisabled()
            .onKeyPress(.leftArrow) { move(-1, from: selected, in: points); return .handled }
            .onKeyPress(.rightArrow) { move(1, from: selected, in: points); return .handled }
            .accessibilityLabel(L("滚动估值历史"))
            .accessibilityValue(reading)
            .accessibilityHint(L("左右方向键选择日期，下方提供精确读数"))
            Text(reading).font(AppFont.secondary).monospacedDigit().textSelection(.enabled)
            if !gaps.isEmpty {
                Text(L("虚线跨过没有估值的日期。")).font(AppFont.secondary).foregroundStyle(.secondary)
            }
        }
    }

    private func plotPoints(_ points: [RollingEstimateSeries.Point]) -> [PlotPoint] {
        var run = 0
        var previous: Date?
        return points.compactMap { point in
            guard let date = try? Self.isoDay.parse(point.day) else { return nil }
            if let previous, date.timeIntervalSince(previous) > 86_400 { run += 1 }
            previous = date
            return PlotPoint(point: point, date: date, run: run)
        }
    }

    private func move(_ offset: Int, from selected: PlotPoint, in points: [PlotPoint]) {
        let index = points.firstIndex(where: { $0.id == selected.id }) ?? 0
        selectedDay = points[min(points.count - 1, max(0, index + offset))].id
    }
}

struct AgentValuationView: View {
    @StateObject private var historyReader = EstimateHistoryReader()
    @Environment(\.dismiss) private var dismiss
    @SurfaceModel var model: AppModel
    let provider: String
    @State private var snapshot: Dashboard?
    @State private var error: String?
    @State private var loading = false
    @State private var manualExpanded = false
    private var sources: [AgentSource] { model.settings.sources.filter { $0.provider == provider } }
    private var accounts: [AgentAccount] { model.settings.accounts.filter { $0.provider == provider && $0.archived != true } }
    private var records: [QuotaEstimate] {
        let data = snapshot ?? model.dashboard
        return ((data.quotaEstimates ?? []) + (data.creditEstimates ?? [])).filter { $0.accountKey.hasPrefix(provider + ":") }.sorted { $0.checkpointAt > $1.checkpointAt }
    }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        VStack(alignment: .leading, spacing: 16) {
            Text(Format.provider(provider) + L(" · 估值与采样")).font(AppFont.title)
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    AutomaticValuationControls(model: model, sources: sources)
                    if sources.isEmpty { Text(L("添加数据目录后可配置自动估值。")).foregroundStyle(.secondary) }
                    DisclosureGroup(L("手动采样（进行中 {0}）" , records.filter { $0.status != "completed" && $0.samplingMode != "automatic" }.count), isExpanded: $manualExpanded) {
                        if manualExpanded {
                    ForEach(accounts, id: \.key) { account in
                        VStack(alignment: .leading, spacing: 6) {
                            HStack {
                                Text(account.name); Spacer()
                                Button(L("额度采样")) { Task { await model.openEstimate(accountKey: account.key) } }
                                if provider == "codex" { Button(L("credits 采样")) { Task { await model.openEstimate(accountKey: account.key, credits: true) } } }
                            }
                            if let error = model.estimateErrors[account.key] { ErrorNotice(message: error).font(AppFont.secondary).foregroundStyle(Palette.warn) }
                        }
                    }
                    if accounts.isEmpty { Text(L("添加账户后可开始手动采样。")).foregroundStyle(.secondary) }
                    recordSection(L("进行中的手动采样"), records.filter { $0.status != "completed" && $0.samplingMode != "automatic" })
                    recordSection(L("手动采样历史"), records.filter { $0.status == "completed" && $0.samplingMode != "automatic" })
                        }
                    }
                    recordSection(L("自动采样历史"), records.filter { $0.samplingMode == "automatic" })
                    if loading { ProgressView(L("正在读取采样记录…")) }
                    if let error { HStack { ErrorNotice(message: error).foregroundStyle(Palette.warn); Button(L("重试读取")) { Task { await load() } } } }
                }.frame(maxWidth: .infinity, alignment: .leading)
            }
            HStack { Spacer(); Button(L("完成")) { dismiss() }.buttonStyle(.aieyesPrimary).keyboardShortcut(.defaultAction).disabled(model.automaticSaving) }
        }.padding(DesignTokens.dialogPadding).frame(width: DesignTokens.dialogValuationWidth, height: 650).aieyesAccent()
            .interactiveDismissDisabled(model.automaticSaving)
            .updateOperation(L("估值与采样"), active: model.automaticSaving)
            .task(id: recordsRevision) { await load() }
    }
    private var recordsRevision: String {
        ((model.dashboard.quotaEstimates ?? []) + (model.dashboard.creditEstimates ?? [])).filter { $0.accountKey.hasPrefix(provider + ":") }.map { $0.recordKey + ":" + $0.status + ":" + String($0.checkpointAt) }.joined(separator: "|")
    }
    private func recordSection(_ title: String, _ values: [QuotaEstimate]) -> some View {
        LazyVStack(alignment: .leading, spacing: 12) {
            Text(title).font(AppFont.section)
            if values.isEmpty { Text(L("暂无记录")).font(AppFont.secondary).foregroundStyle(.secondary) }
            ForEach(values, id: \.recordKey) { record in
                VStack(alignment: .leading, spacing: 6) {
                    HStack { Text(model.settings.historicalAccounts.first { $0.key == record.accountKey }?.name ?? record.accountKey); Spacer(); Button(L("查看与管理")) { Task { await model.openEstimate(record) } } }
                    Text((record.kind == "credits" ? L("credits 估值") : (EstimatePresentation.visibility((snapshot ?? model.dashboard).quotas.first { $0.id == record.accountKey }, records: [record], group: record.groupId).periods + L(" 额度估值")).trimmingCharacters(in: .whitespaces)) + " · " + record.statusLabel).font(AppFont.secondary).foregroundStyle(.secondary)
                    Text(Format.date(record.startedAt) + " → " + Format.date(record.checkpointAt)).font(AppFont.secondary).foregroundStyle(.secondary)
                    if let reason = record.rollingExcludedReason { Text(L(reason)).font(AppFont.secondary).foregroundStyle(Palette.warn) }
                    if let error = model.estimateErrors[record.accountKey] { ErrorNotice(message: error).font(AppFont.secondary).foregroundStyle(Palette.warn) }
                }.padding(12).background(.primary.opacity(0.035), in: RoundedRectangle(cornerRadius: DesignTokens.radiusOverlay))
            }
        }
    }
    private func load() async {
        loading = true; error = nil; defer { loading = false }
        do {
            var value: Dashboard = try await model.engine.call("dashboard.summary", params: ["estimateHistory":"display"])
            async let quotaRows: [QuotaEstimate] = historyReader.engine.call("quotaEstimates.list", params: ["provider":provider])
            async let creditRows: [QuotaEstimate] = historyReader.engine.call("creditEstimates.list", params: ["provider":provider])
            let rows = try await (quotaRows, creditRows); value.quotaEstimates = rows.0; value.creditEstimates = rows.1; snapshot = value
        }
        catch { self.error = error.localizedDescription }
    }
}

/// Account order, in Settings → Panel. Each move is saved at once and applies to every quota surface.
struct QuotaOrderView: View {
    @SurfaceModel var model: AppModel
    @State private var keys: [String] = []
    @State private var saving = false
    @State private var error: String?
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    private var current: [String] { model.dashboard.quotaOrder ?? model.quotaAccounts.map(\.key) }
    private var ringSource: String? {
        let quotas = model.menuDashboard.quotas.sorted {
            (keys.firstIndex(of: $0.id) ?? Int.max) < (keys.firstIndex(of: $1.id) ?? Int.max)
        }
        guard let source = MenuRingSnapshot.source(settings: model.settings, quotas: quotas),
              let item = QuotaRingModel.items(source, accessory: true).first, item.kind != .empty else { return nil }
        return source.id
    }
    private var listHeight: CGFloat { CGFloat(keys.count) * 36 + 8 }
    var body: some View {
        let _ = interfaceLanguage
        let source = ringSource
        VStack(alignment: .leading, spacing: 10) {
            Text(L("拖动账户或使用上下按钮排序，应用于所有额度面板。")).font(AppFont.secondary).foregroundStyle(.secondary)
            if keys.isEmpty { Text(L("尚无可显示额度的账户")).foregroundStyle(.secondary) }
            else {
                List {
                    ForEach(keys, id: \.self) { key in
                        HStack {
                            Image(systemName: "line.3.horizontal").foregroundStyle(.secondary)
                            ProviderMark(provider: key.components(separatedBy: ":").first ?? "custom")
                            Text(model.settings.accounts.first { $0.key == key }?.name ?? key).lineLimit(1).truncationMode(.middle)
                            if key == source { Label(L("圆环来源"),systemImage:"circle.dotted").stateLabel(Palette.accent) }
                            Spacer()
                            Button { move(key, -1) } label: { Image(systemName: "arrow.up") }.disabled(keys.first == key).accessibilityLabel(L("上移账户"))
                            Button { move(key, 1) } label: { Image(systemName: "arrow.down") }.disabled(keys.last == key).accessibilityLabel(L("下移账户"))
                        }.buttonStyle(.borderless).padding(.vertical, 4)
                    }.onMove { from, to in apply { $0.move(fromOffsets: from, toOffset: to) } }
                }
                .frame(height: min(324, listHeight)).scrollDisabled(listHeight <= 324).disabled(saving)
            }
            if let error { ErrorNotice(message: error).foregroundStyle(Palette.warn) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .onAppear { keys = current }
        .onChange(of: current) { _, value in if !saving { keys = value } }
    }
    private func move(_ key: String, _ offset: Int) {
        guard let i = keys.firstIndex(of: key), keys.indices.contains(i + offset) else { return }
        apply { $0.swapAt(i, i + offset) }
    }
    private func apply(_ change: (inout [String]) -> Void) {
        var next = keys; change(&next)
        guard next != keys else { return }
        withMotion(.spring) { keys = next }
        Haptics.step()
        Task { await save(next) }
    }
    private func save(_ order: [String]) async {
        saving = true; error = nil; defer { saving = false }
        do { try await model.saveQuotaOrder(order) } catch { self.error = error.localizedDescription; withMotion(.spring) { keys = current } }
    }
}

/// Accounts shown in the menu bar panel, in Settings → Panel. Choices apply at once and stay on this Mac.
struct PanelAccountsView: View {
    @SurfaceModel var model: AppModel
    @AppStorage(NativePanelKey.accounts.rawValue) private var stored = "{}"
    /// Free accounts hidden in Settings → Advanced are not offered here.
    private var accounts: [AgentAccount] { model.quotaCardAccounts(model.panelDashboard.quotas) }
    private var candidates: [AgentAccount] { model.panelCandidates(model.panelDashboard.quotas) }
    private var order: [String] { model.dashboard.quotaOrder ?? [] }
    private var selected: [String: [String]] {
        var value = PanelAccountPreference.selections(stored, accounts: candidates, order: order)
        for (provider, choice) in PanelAccountPreference.decode(stored).providers where choice.mode == "custom" { value[provider] = choice.keys }
        return value
    }
    private var automatic: Set<String> { Set(accounts.map(\.provider).filter { PanelAccountPreference.automatic(stored, provider: $0) }) }
    private func members(_ provider: String) -> [String] { Array(Set(accounts.map(\.provider))).filter { CoreContract.sameAgent($0, provider) } }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        let selected = selected, automatic = automatic
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 6) {
                Text(L("自动显示每类前 5 个账户；手动选择仅影响本机面板。")).font(AppFont.secondary).foregroundStyle(.secondary)
                HelpNote(title: L("面板账户"), text: L("自动显示每类前 5 个账户；新增账户默认加入。手动选择可留空、不限数量，仅影响本机面板。"))
            }
            ForEach(Array(Set(accounts.map { CoreContract.agentProvider($0.provider) })).sorted(), id: \.self) { provider in
                VStack(alignment: .leading, spacing: 8) {
                    HStack {
                        ProviderIdentity(provider: provider).font(AppFont.section)
                        Text("\(members(provider).reduce(0) { $0 + (selected[$1]?.count ?? 0) }) / \(accounts.filter { CoreContract.sameAgent($0.provider, provider) }.count)").font(AppFont.secondary).foregroundStyle(.secondary)
                        Spacer()
                        if members(provider).allSatisfy({ automatic.contains($0) }) { Label(L("自动选择"),systemImage:"sparkles").stateLabel(Palette.ok) }
                        else {
                            Label(L("手动选择"),systemImage:"checklist").stateLabel(Palette.accent)
                            Button(L("恢复自动选择")) {
                                let defaults = PanelAccountPreference.selections("{}", accounts: candidates, order: order)
                                var selection = selected, auto = automatic
                                for member in members(provider) { auto.insert(member); selection[member] = defaults[member] }
                                stored = PanelAccountPreference.encode(selection, automatic: auto)
                            }.font(AppFont.secondary)
                        }
                    }
                    ForEach(accounts.filter { CoreContract.sameAgent($0.provider, provider) }, id: \.key) { account in
                        Toggle(account.name, isOn: Binding(get: { selected[account.provider]?.contains(account.key) == true }, set: { enabled in
                            var selection = selected, auto = automatic
                            for member in members(provider) { auto.remove(member) }
                            var keys = selection[account.provider] ?? []
                            if enabled && !keys.contains(account.key) { keys.append(account.key) } else if !enabled { keys.removeAll { $0 == account.key } }
                            selection[account.provider] = keys
                            stored = PanelAccountPreference.encode(selection, automatic: auto)
                        })).toggleStyle(.checkbox).fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
            }
            if accounts.isEmpty { Text(L("尚无可显示额度的账户")).foregroundStyle(.secondary) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .onAppear { if stored == "{}" { stored = PanelAccountPreference.migrated(UserDefaults.standard.string(forKey: NativePanelKey.accountsLegacy.rawValue) ?? "{}") } }
    }
}

struct QuotaEstimateView: View {
    let model: AppModel
    let quota: Quota
    var onClose: (() -> Void)?
    var credits = false
    var initialGroup: String? = nil
    var body: some View {
        WindowActivityView {
            QuotaEstimateContent(model: model, quota: quota, onClose: onClose, credits: credits, initialGroup: initialGroup)
        }
    }
}
private struct QuotaEstimateContent: View {
    @StateObject private var historyReader = EstimateHistoryReader()
    @SurfaceModel var model: AppModel
    @Environment(\.surfaceActive) private var active
    let quota: Quota
    var onClose: (() -> Void)?
    @Environment(\.dismiss) private var dismiss
    @State private var fullQuotaRecords: [QuotaEstimate]?
    @State private var fullCreditRecords: [QuotaEstimate]?
    @State private var historyError: String?
    @State private var rollingHistory: [RollingEstimateSeries]?
    @State private var rollingHistoryError = false
    @State private var selected = Set<String>()
    @State private var window = ""
    @State private var confirmed = false
    @State var credits = false
    @State private var expandedCalculations = Set<String>()
    var initialGroup: String? = nil
    private var busy: Bool { model.estimateBusy.contains(quota.id) }
    private var error: String? { model.estimateErrors[quota.id] }
    private var sources: [AgentSource] {
        guard let account = model.settings.accounts.first(where: { $0.provider == quota.provider && $0.id == quota.accountId }) else { return [] }
        return model.settings.usageSources.filter { account.uses($0) }
    }
    private var currentQuota: Quota { model.dashboard.quotas.first { $0.id == quota.id && $0.updatedAt >= quota.updatedAt } ?? quota }
    private var windows: [QuotaWindow] { EstimatePresentation.windows(currentQuota) }
    private var visibility: EstimatePresentation.Visibility { EstimatePresentation.visibility(currentQuota, records: records, group: initialGroup) }
    private var records: [QuotaEstimate] { (credits ? (fullCreditRecords ?? model.dashboard.creditEstimates ?? []) : (fullQuotaRecords ?? model.dashboard.quotaEstimates ?? [])).filter { $0.accountKey == quota.id } }
    private var current: QuotaEstimate? { records.first { $0.status != "completed" } }
    private var eligible: Bool { if credits { return quota.credits?.balance != nil && quota.credits?.unlimited == false }; return windows.contains { initialGroup == nil || $0.estimateGroup == initialGroup } }
    private var title: String {
        credits ? L("credit 价值") : (visibility.periods + L(" 额度价值")).trimmingCharacters(in: .whitespaces)
    }
    private var historyRevision: String {
        let rows = (model.dashboard.quotaEstimates ?? []) + (model.dashboard.creditEstimates ?? [])
        return rows.filter { $0.accountKey == quota.id }
            .map { $0.recordKey + ":" + $0.status + ":" + String($0.checkpointAt) }
            .joined(separator: "|")
    }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        VStack(alignment: .leading, spacing: 16) {
            header
            if quota.provider == "codex" {
                Picker(L("采样口径"), selection: $credits) {
                    Text(L("额度价值")).tag(false)
                    Text(L("credit 价值")).tag(true)
                }.pickerStyle(.segmented).disabled(busy)
            }
            ScrollView { content }.frame(maxHeight: 480)
        }
        .aieyesAccent().font(AppFont.body).disabled(model.installingUpdate)
        .padding(DesignTokens.dialogPadding)
        .frame(minWidth: DesignTokens.dialogEstimateMinWidth, idealWidth: DesignTokens.dialogEstimateWidth)
        .task(id: active ? historyRevision : nil) {
            if active {
                async let records: () = loadHistory()
                async let rolling: () = loadRollingHistory()
                _ = await (records, rolling)
            }
        }
        .onChange(of: credits) { _, _ in confirmed = false }
        .onAppear {
            selected = Set(sources.map(\.id))
            window = windows.first { ($0.groupId ?? $0.groupName) == initialGroup }?.id ?? windows.first?.id ?? ""
        }
    }
    private var header: some View {
        HStack {
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(AppFont.title)
                Text(quota.name).foregroundStyle(.secondary)
            }
            Spacer()
            Button(L("关闭")) { close() }.keyboardShortcut(.cancelAction)
        }
    }
    private var content: some View {
        LazyVStack(alignment: .leading, spacing: 16) {
            Text(credits ? L("按 credits 消耗与样本成本估算 API 等价价值，金额不可兑换。") : L("按样本成本与额度消耗比例估算 API 等价价值，金额不可兑换。") + visibility.help).foregroundStyle(.secondary)
            rollingHistorySection
            AutomaticValuationControls(model: model, sources: sources)
            sampling
            if busy { progress }
            if let error { ErrorNotice(message: error) }
            if let historyError {
                HStack {
                    ErrorNotice(message: historyError)
                    Button(L("重试")) { Task { await loadHistory() } }
                }
            }
            ForEach((model.dashboard.automaticEstimateSummaries ?? []).filter { $0.accountKey == quota.id && ($0.kind == "credits") == credits && (initialGroup == nil || $0.groupId == initialGroup) }) { estimate in result(estimate) }
            history
        }.frame(maxWidth: .infinity, alignment: .leading)
    }

    private var rollingHistorySection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(L("滚动估值历史")).font(AppFont.section)
            if rollingHistoryError {
                HStack {
                    Text(L("估值记录读取失败")).foregroundStyle(.secondary)
                    Button(L("重试读取")) { Task { await loadRollingHistory() } }
                }
            } else if let rollingHistory {
                let rawGroup = (initialGroup ?? "").lowercased()
                let aliases = ["gemini models": "gemini", "gemini 4 argon": "gemini-4-argon",
                               "claude and gpt models": "claude-gpt", "claudes & gpts": "claude-gpt"]
                let group = aliases[rawGroup] ?? rawGroup
                let rows = rollingHistory.filter {
                    $0.samplingMode == "rolling" && ($0.period == "credits") == credits
                        && (group.isEmpty || group == $0.group)
                }
                if rows.isEmpty { Text(L("暂无可绘制的估值历史")).foregroundStyle(.secondary) }
                else { RollingEstimateChart(series: rows).id(credits) }
            } else {
                ProgressView(L("正在读取估值历史…"))
            }
        }.frame(maxWidth: .infinity, alignment: .leading)
    }

    private func loadRollingHistory() async {
        rollingHistoryError = false
        do {
            let rows: [RollingEstimateSeries] = try await historyReader.engine.call(
                "estimates.history",
                params: ["accountKey": quota.id, "includeRolling": true, "includeDaily": false]
            )
            if !Task.isCancelled { rollingHistory = rows }
        } catch {
            if !Task.isCancelled { rollingHistoryError = true }
        }
    }
    @ViewBuilder private var sampling: some View {
        if let current {
            activeSampling(current)
        } else if sources.contains(where: { $0.autoValuation?.enabled == true }) {
            Text(L("自动估值正在等待有效样本。关闭来源的自动估值后可开始手动采样。")).foregroundStyle(.secondary)
        } else if eligible && !sources.isEmpty {
            newSampling
        } else {
            Text(sources.isEmpty ? L("需要可采集 Token 的关联数据源，请检查数据目录和账户关联。") : credits ? L("需要明确且有限的 credits 余额；请刷新账户额度。") : L("此额度池缺少可靠的模型映射，暂不支持估值。")).foregroundStyle(.secondary)
        }
    }
    @ViewBuilder private func activeSampling(_ current: QuotaEstimate) -> some View {
        if let group = current.groupId, let initialGroup, group != initialGroup {
            Text(L("此账户正在采样其他模型组，请先结束当前采样。")).foregroundStyle(.secondary)
        }
        result(current)
        if current.status == "pending" {
            Text(L(current.reason)).foregroundStyle(Palette.warn)
            confirmation
            Button(L("确认并开始新一段")) {
                perform("restart", ["id": current.id, "confirmed": confirmed])
            }.disabled(!confirmed || busy)
        }
        Button(current.status == "pending" ? L("结束并保留有效段") : L("结束并保存本段结果")) {
            perform("stop", ["id": current.id])
        }.buttonStyle(.aieyesPrimary).disabled(busy)
    }
    @ViewBuilder private var newSampling: some View {
        if !credits {
            Picker(L("主要额度池"), selection: $window) {
                ForEach(windows) { Text(L($0.name)).tag($0.id) }
            }
        }
        Text(L("纳入的用量来源")).font(AppFont.section)
        ForEach(sources) { source in
            Toggle(source.displayName, isOn: Binding(get: { selected.contains(source.id) }, set: {
                if $0 { selected.insert(source.id) } else { selected.remove(source.id) }
            })).disabled(busy)
        }
        confirmation
        if sources.contains(where: { $0.managedHomeId != nil }) {
            Text(L("共享目录仅统计本次采样时段。切换账户前请结束采样，切换后重新开始。")).font(AppFont.secondary).foregroundStyle(.secondary)
        }
        Text(credits ? L("开始后请新建会话。有可确认的 credits 消耗且价格完整时显示估值；充值或订阅额度恢复后请重新采样。") : L("开始后请新建会话。有可确认的额度消耗且价格完整时显示估值；跨采样边界的累计用量不计入。")).font(AppFont.secondary).foregroundStyle(.secondary)
        Button(L("开始采样")) {
            perform("start", ["accountKey": quota.id, "windowId": credits ? "credits" : window, "sourceIds": Array(selected), "confirmed": confirmed])
        }.buttonStyle(.aieyesPrimary).disabled(!confirmed || selected.isEmpty || (!credits && window.isEmpty) || busy)
    }
    private var progress: some View {
        SurfaceTimeline(interval: 1) { context in
            let elapsed = Int(context.date.timeIntervalSince(model.estimateStartedAt[quota.id] ?? context.date))
            HStack {
                ProgressView().controlSize(.small)
                Text((model.estimateStages[quota.id] ?? L("准备同步")) + " · " + String(elapsed) + L(" 秒"))
            }.font(AppFont.secondary)
        }
    }
    @ViewBuilder private var history: some View {
        if records.contains(where: { $0.status == "completed" }) {
            Divider()
            Text(L("采样历史")).font(AppFont.section)
            ForEach(records.filter { $0.status == "completed" && (initialGroup == nil || $0.groupId == nil || $0.groupId == initialGroup) }) { result($0) }
        }
    }
    private func loadHistory() async {
        do {
            async let quotaRows: [QuotaEstimate] = historyReader.engine.call("quotaEstimates.list", params: ["accountKey":quota.id])
            async let creditRows: [QuotaEstimate] = historyReader.engine.call("creditEstimates.list", params: ["accountKey":quota.id])
            let values = try await (quotaRows, creditRows)
            guard !Task.isCancelled else { return }; fullQuotaRecords = values.0; fullCreditRecords = values.1; historyError = nil
        } catch { historyError = L("历史读取失败：") + L(error.localizedDescription) }
    }
    private var confirmation: some View {
        Toggle(credits ? L("我确认本段仅消耗 credits，所有设备用量均已纳入；不混用包含额度、API 或中转。") : L("我确认采样期间只使用目标订阅，所有设备的用量均已纳入所选来源；不混用 API / 中转。"), isOn: $confirmed).fixedSize(horizontal: false, vertical: true)
    }
    private func result(_ e: QuotaEstimate) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if let group = e.groupId { Text(quota.windows.first { $0.estimateGroup == group }?.groupLabel ?? group).font(AppFont.section) }
            else if quota.provider == "antigravity" { Text(L("账户总体 · 旧记录")).font(AppFont.section) }
            resultHeader(e)
            if e.kind != "credits" { quotaValues(e) }
            if let reason = e.rollingExcludedReason { Text(L(reason)).font(AppFont.secondary).foregroundStyle(Palette.warn) }
            if e.originalEstimateId == nil && e.samplingMode != "automatic" && e.status == "completed" && !e.hasValue {
                Button(L("按原记录修复估值")) { perform("repair", ["id": e.id]) }.disabled(busy)
            }
            DisclosureGroup(L("计算依据"), isExpanded: Binding(
                get: { expandedCalculations.contains(e.recordKey) },
                set: { if $0 { expandedCalculations.insert(e.recordKey) } else { expandedCalculations.remove(e.recordKey) } }
            )) {
                if expandedCalculations.contains(e.recordKey) { calculationDetails(e) }
            }
        }.padding(14).background(.regularMaterial, in: RoundedRectangle(cornerRadius: DesignTokens.radiusOverlay))
    }
    private func resultHeader(_ e: QuotaEstimate) -> some View {
        HStack {
            Text(estimateStatus(e)).foregroundStyle(e.status == "pending" ? Palette.warn : Palette.accent)
            Spacer()
            Text(resultValue(e)).font(AppFont.section).monospacedDigit()
        }
    }
    private func estimateStatus(_ e: QuotaEstimate) -> String {
        if let live = EstimatePresentation.automaticState(e, settings: model.settings, sources: model.dashboard.sources) {
            return (e.samplingMode == "rolling" ? L("滚动估值") + " · " : L("自动估值 · ")) + live.label
        }
        if e.samplingMode == "automatic" { return L("自动估值 · 已封存") }
        return e.status == "active" ? (e.hasValue ? L("可输出估值 · 采样继续") : L("正在积累样本")) : e.statusLabel
    }
    private func resultValue(_ e: QuotaEstimate) -> String {
        if e.kind == "credits" { return Format.creditValue(e) }
        let periods = EstimatePresentation.visibility(currentQuota, records: [e], group: e.groupId).periods
        return periods.isEmpty ? L("额度估值") : periods
    }
    private func amount(_ value: Double?) -> String {
        guard let value else { return "—" }
        return Format.money(value) + " USD"
    }
    private func quotaValues(_ e: QuotaEstimate) -> some View {
        let visible = EstimatePresentation.visibility(currentQuota, records: [e], group: e.groupId)
        var values: [(String, Double?)] = []
        if visible.five { values.append((L("本段 5h API 等价值"), e.fiveHourValue)) }
        if visible.direct { values.append((e.valuationMode == "fiveHour" ? L("7d 推算 · 同期消耗比例") : L("7d 直接估值"), e.weeklyDirectValue ?? e.weeklyValue)) }
        if visible.ratio { values.append((L("7d 推算 · 近期容量倍率"), e.weeklyRatioValue)) }
        return VStack(alignment: .leading, spacing: 8) {
            ForEach(values, id: \.0) { label, value in
                HStack { Text(label); Spacer(); Text(amount(value)).monospacedDigit() }.font(label.hasPrefix(L("本段")) ? AppFont.section : AppFont.secondary)
            }
        }
    }
    private func capacityDescription(_ capacity: CapacityInfo?) -> String {
        guard let capacity, let ratio = capacity.ratio else { return L("倍率学习中") }
        let value = L("容量倍率 ") + String(format: "%.2f", ratio)
        let samples = String(capacity.samples) + L(" 个样本")
        return [value, capacity.note, samples, Format.date(capacity.updatedAt)].joined(separator: " · ")
    }
    private func calculationDetails(_ e: QuotaEstimate) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            if !e.calculationNote.isEmpty { Text(L(e.calculationNote)) }
            if e.originalEstimateId != nil { Text(L("已修正 · 原采样记录保留")) }
            if e.kind != "credits", EstimatePresentation.visibility(currentQuota, records: [e], group: e.groupId).ratio {
                Text(capacityDescription(e.capacity))
            }
            Text("\(Format.date(e.startedAt)) → \(Format.date(e.checkpointAt))")
            Text(L("{0} · 消耗 {1} · 样本成本 {2} USD" , L(e.windowName), consumption(e), Format.money(e.cost)))
            Text(L("计价 Token：{0} / {1}" , Format.compact(e.pricedTokens), Format.compact(e.totalTokens)))
            if let live = EstimatePresentation.automaticState(e, settings: model.settings, sources: model.dashboard.sources) {
                if !live.note.isEmpty { Text(live.note) }
                Text(L("当前参与来源：{0}", live.sourceNames.isEmpty ? "—" : live.sourceNames.joined(separator: AieyesLocale.language == "en" ? ", " : "、")))
            }
            let historicalNames = e.sourceNames.enumerated().map { index, name in
                guard e.sourceIds.indices.contains(index),
                      let source = model.settings.sources.first(where: { $0.id == e.sourceIds[index] && $0.name == name }) else { return name }
                return source.displayName
            }
            Text(L("历史样本来源：{0}", historicalNames.joined(separator: AieyesLocale.language == "en" ? ", " : "、")))
            if let segments = e.segments, !segments.isEmpty {
                Text(L("已保存 {0} 个有效片段" , segments.count))
                ForEach(Array(segments.enumerated()), id: \.offset) { _, segment in
                    Text(L("{0} → {1} · 5h 消耗 {2} · {3}" , Format.date(segment.startedAt), Format.date(segment.endedAt), Format.percent(segment.fivePercent), Format.money(segment.cost)))
                }
            }
            Text(calculationRule(e))
            ForEach(e.prices ?? []) { price in priceDetails(price) }
            if !e.reason.isEmpty { Text(L(e.reason)).foregroundStyle(Palette.warn) }
        }.font(AppFont.secondary).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)
    }
    private func consumption(_ e: QuotaEstimate) -> String {
        if e.kind == "credits" { return Format.credits(e.consumedCredits.map { String($0) }) + " credit" }
        return Format.percent(e.consumedPercent)
    }
    private func calculationRule(_ e: QuotaEstimate) -> String {
        if e.kind == "credits" { return L("1000 credit 估值 = 样本成本 × 1000 ÷ 消耗 credit；结束后价格依据固定。") }
        let visible = EstimatePresentation.visibility(currentQuota, records: [e], group: e.groupId)
        let rules = [
            visible.five ? L("5h 价值 = 有效成本 × 100 ÷ 5h 消耗百分点") : "",
            visible.direct ? L("7d 直接估值 = 样本 API 等价成本 × 100 ÷ 周额度消耗百分点") : "",
            visible.ratio ? L("7d 倍率估算 = 5h 价值 × 近期容量倍率") : ""
        ].filter { !$0.isEmpty }
        return (rules.isEmpty ? L("按采样时段的 API 等价成本与对应额度消耗比例计算") : rules.joined(separator: "；")) + L("；结束后价格与倍率固定。")
    }
    private func priceDetails(_ price: ModelPrice) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(L("缓存读取 {0} · 缓存写入 {1} / 百万 Token" , price.cacheRead.map { Format.money($0 * 1_000_000) } ?? "—", price.cacheWrite.map { Format.money($0 * 1_000_000) } ?? "—"))
            Text(L("价格依据：") + price.id + " · " + Format.date(price.fetchedAt))
            Text(L("每百万 Token USD：输入 {0} · 输出 {1}" , price.input.map { Format.money($0 * 1_000_000) } ?? "—", price.output.map { Format.money($0 * 1_000_000) } ?? "—"))
        }
    }
    private func close() { if let onClose { onClose() } else { dismiss() } }
    private func perform(_ action: String, _ params: [String: Any]) {
        Task { @MainActor in
            if await model.performEstimate(action, accountKey: quota.id, params: params, credits: credits) {
                confirmed = false
                if action == "start" || action == "restart" { close() }
            }
        }
    }
}
