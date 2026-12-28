import SwiftUI

struct WakeupsView: View {
    @SurfaceModel var model: AppModel
    @StateObject private var store = WakeupsStore()
    @State private var quickWake = false
    @State private var editing: WakeTask?
    @State private var removal: WakeRecord?
    @State private var runConfirm: WakeRecord?
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        Form {
            Section {
                DisclosureGroup(L("执行规则")) {
                    Text(L("保存草稿后需部署，修改后需更新部署。退出 Aieyes 后任务继续运行；本机 macOS / Windows 需保持用户登录。休眠、离线或错过时刻不补发。模型请求可能消耗额度。")).font(AppFont.secondary).foregroundStyle(.secondary)
                }
                HStack {
                    Button(L("新建任务")) { editing = WakeTask() }.buttonStyle(.aieyesTinted)
                    Button(L("立即唤醒")) { quickWake = true }
                    Button(L("刷新列表")) { Task { await store.load() } }.disabled(store.loading)
                    if store.loading { ProgressView().controlSize(.small) }
                }
                if let error = store.listError { ErrorNotice(message: error) }
                if store.records.isEmpty && !store.loading && store.listError == nil {
                    EmptyState(icon: "alarm", title: L("让 5 小时额度窗口提前开始计时"), message: L("在你开始工作前，按设定时刻向所选账户发一条很短的请求。窗口提前开始，也就提前重置。"), actionTitle: L("新建任务"), action: { editing = WakeTask() })
                }
            }
            if !store.records.isEmpty {
                Section {
                    DisclosureGroup(L("今日唤醒日程 · 本机时间")) {
                        SurfaceTimeline(interval: 60) { context in
                            WakeDay(records: store.records, statuses: store.statuses, now: context.date, settings: model.settings)
                        }
                    }
                }
            }
            ForEach(store.records) { record in Section { taskCard(record) } }
        }.formStyle(AdaptiveGroupedFormStyle()).background(OverlayScrollStyle()).font(AppFont.body).disabled(model.installingUpdate).task { await store.load() }
        .updateOperation(L("定时唤醒任务"), active: !store.operating.isEmpty)
        .sheet(isPresented: $quickWake) { QuickWakeView(accounts: model.settings.accounts) }
        .sheet(item: $removal) { record in
            DangerConfirmation(title: record.deployment == nil ? L("删除任务草稿？") : L("移除自动任务？"), explanation: record.deployment == nil ? L("删除「") + record.task.name + L("」的任务草稿。") : L("将从目标机器移除「") + record.task.name + L("」的定时部署，后续自动唤醒会停止。运行历史保留。"), affected: [], confirmLabel: L("确认移除"), cancel: { removal = nil }, confirm: { removal = nil; store.perform(record.deployment == nil ? "delete" : "remove", record.id) })
        }
        .confirmationDialog(L("立即运行任务？"), isPresented: Binding(get: { runConfirm != nil }, set: { if !$0 { runConfirm = nil } }), titleVisibility: .visible, presenting: runConfirm) { record in
            Button(L("确认运行")) { runConfirm = nil; store.perform("run", record.id) }
            Button(L("取消"), role: .cancel) { runConfirm = nil }
        } message: { record in Text(L("将立即调用「{0}」的模型，可能消耗订阅额度。", record.task.name)) }
        .sheet(item: $editing) { task in
            WakeEditor(model: model, task: task, deployed: store.records.first { $0.id == task.id }?.deployment != nil) { value in
                try await store.save(value); editing = nil
            }
        }
    }
    private func taskCard(_ r: WakeRecord) -> some View {
        let pending = r.deployment?.state == "settings-pending"
        let needsDeploy = pending || r.deployment == nil || r.deployment?.state == "deployment-unconfirmed" || store.statuses[r.id]?.installed == false
        let identity = r.task.identity(in: model.settings)
        let status = store.statuses[r.id]
        let health = WakeTaskHealth.resolve(r.deployment, status: status)
        return VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(r.task.name).font(AppFont.section); Spacer()
                if store.operating.contains(r.id) || store.refreshing.contains(r.id) { ProgressView().controlSize(.small) }
                Text(health.label).font(AppFont.caption).foregroundStyle(health.color)
                    .padding(.horizontal, 8).padding(.vertical, 3)
                    .background(health.color.opacity(0.12), in: Capsule())
            }
            if r.deployment != nil {
                SurfaceTimeline(interval: 60) { context in
                    WakeRunSummary(deployment: r.deployment, status: status, now: context.date)
                }
            }
            if !identity.label.isEmpty {
                HStack(spacing: 6) {
                    if let provider = identity.provider { ProviderMark(provider: provider, size: 16) }
                    Text(identity.label).textSelection(.enabled)
                }.font(AppFont.secondary).foregroundStyle(.secondary)
            }
            Text("\(r.task.times.joined(separator: "、")) · \(r.task.model) · \(r.task.effort.isEmpty ? L("默认推理强度") : r.task.effort)").textSelection(.enabled)
            if let d = r.deployment { Text(d.displayTarget + " · " + (store.statuses[r.id]?.timezone ?? d.timezone) + (d.changed ? L(" · 草稿待部署") : "")).font(AppFont.secondary).foregroundStyle(.secondary) }
            SurfaceTimeline(interval: 60) { context in
                VStack(alignment: .leading, spacing: 8) {
                    WakeTimelineView(layout: WakeTimelineLayout(times: r.task.times, timezone: status?.timezone ?? r.deployment?.timezone, history: status?.history ?? [], now: context.date))

                }
            }
            HStack {
                Button(L("编辑")) { editing = r.task }
                Button(r.deployment == nil ? L("部署") : pending ? L("同步部署") : needsDeploy ? L("重新部署") : r.deployment?.changed == true ? L("更新部署") : L("查看运行结果")) { store.perform(needsDeploy || r.deployment?.changed == true ? "deploy" : "status", r.id) }.buttonStyle(.aieyesTinted)
                Menu(L("更多操作")) {
                    if let d = r.deployment, !needsDeploy {
                        Button(d.enabled ? L("停用") : L("启用")) { store.perform(d.enabled ? "disable" : "enable", r.id) }
                        Button(L("立即运行")) { runConfirm = r }.help(L("立即调用模型，可能消耗订阅额度"))
                        Button(L("状态与记录")) { store.perform("status", r.id) }
                    }
                    Button(r.deployment == nil ? L("删除草稿") : L("移除自动任务"), role: .destructive) { removal = r }
                }
            }.disabled(store.operating.contains(r.id))
            if let notice = store.notices[r.id] { Text(L(notice)).font(AppFont.secondary).foregroundStyle(Palette.ok) }
            ForEach((store.operationErrors[r.id] ?? [:]).keys.sorted(), id: \.self) { action in
                HStack { ErrorNotice(message: store.operationErrors[r.id]?[action] ?? "").textSelection(.enabled); Button(L("重试")) { store.perform(action, r.id) }.disabled(store.operating.contains(r.id)) }.font(AppFont.secondary).foregroundStyle(Palette.warn)
            }
            if let error = store.statusErrors[r.id] {
                HStack { ErrorNotice(message: error, context: L("状态读取失败")).textSelection(.enabled); Button(L("重试状态")) { Task { await store.readStatus(r.id) } }.disabled(store.refreshing.contains(r.id)) }.font(AppFont.secondary).foregroundStyle(Palette.warn)
            }
            if let status = store.statuses[r.id] {
                DisclosureGroup(L("计划与实际运行")) {
                    WakePairs(record: r, status: status)
                }
                DisclosureGroup(L("最近运行记录（{0}）" , status.history.count)) {
                    ForEach(status.history) { run in VStack(alignment: .leading) { Text(Format.date(run.startedAt) + " · " + L(run.label)); Text(run.model + " / " + (run.effort.isEmpty ? L("默认") : run.effort)).foregroundStyle(.secondary) }.font(AppFont.secondary).frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 4) }
                }
            }
        }.padding(.vertical, 8)
    }
}

private struct QuickWakeView: View {
    @Environment(\.dismiss) private var dismiss
    let accounts: [AgentAccount]
    private enum Outcome {
        case queued, running, completed(String), failed(String)
        var badge: (title: String, color: Color) {
            switch self {
            case .queued: return (L("⏳ 排队中"), Palette.warn)
            case .running: return (L("运行中"), Palette.accent)
            case .completed: return (L("✓ 已完成"), Palette.ok)
            case .failed: return (L("✗ 失败"), Palette.danger)
            }
        }
    }
    @State private var unavailable: [String: [AccountTarget]] = [:]
    @State private var groups: [[AccountTarget]] = []
    @State private var locations: [String: String] = [:]
    @State private var selected = Set<String>()
    @State private var results: [String: Outcome] = [:]
    private var eligibleKeys: Set<String> { Set(groups.map { $0[0].accountKey }) }
    private var failedKeys: Set<String> {
        Set(results.compactMap { key, outcome in
            if case .failed = outcome { return key }
            return nil
        })
    }
    @State private var loading = true
    @State private var running = false
    @State private var error: String?
    private let engine = EngineClient(configurationOnly: true, idleTimeout: 60)
    private struct Response: Decodable { let model: String }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(L("立即唤醒")).font(AppFont.title)
            Text(L("可跨 Agent 多选。每个账户自动选用模型发送一次短请求，可能消耗额度，不会创建定时任务。"))
                .font(AppFont.secondary).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            if loading { ProgressView().controlSize(.small) }
            else if let error { ErrorNotice(message: error) }
            else if groups.isEmpty { Text(L("暂无可唤醒账户，请检查登录和目录关联。")) }
            if !groups.isEmpty {
                Toggle(L("全选"), isOn: Binding(get: { selected == eligibleKeys }, set: { selected = $0 ? eligibleKeys : [] }))
                    .toggleStyle(.checkbox).disabled(running)
            }
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    ForEach(groups.indices, id: \.self) { index in
                        accountRow(groups[index])
                        Divider()
                    }
                    if !unavailable.isEmpty {
                        DisclosureGroup(L("暂不可唤醒（{0}）", unavailable.count)) {
                            ForEach(unavailable.keys.sorted(), id: \.self) { key in
                                unavailableRow(key)
                            }
                        }
                    }
                }.frame(maxWidth: .infinity, alignment: .leading)
            }
            if !running && !failedKeys.isEmpty {
                HStack {
                    Text(L("{0} 个账户唤醒失败", failedKeys.count)).foregroundStyle(Palette.danger)
                    Spacer()
                    Button(L("重试失败项（{0}）", failedKeys.count)) { run(failedKeys) }
                }
            }
            HStack {
                if running { ProgressView().controlSize(.small) }
                Spacer()
                Button(L("关闭")) { dismiss() }.disabled(running)
                Button(L("确认唤醒（{0}）", selected.count)) { run(selected) }
                    .buttonStyle(.aieyesTinted).disabled(running || selected.isEmpty)
            }
        }.padding(DesignTokens.dialogPadding).frame(width: DesignTokens.dialogWakeupWidth, height: EditorLayout.height(540))
        .interactiveDismissDisabled(running)
        .updateOperation(L("立即唤醒"), active: running)
        .task {
            defer { loading = false }
            do {
                let rows: [AccountTarget] = try await engine.call("accounts.targets", params: ["includeUnavailable": true])
                let eligible = rows.filter { $0.canWake && $0.available != false && $0.canDraft != false && $0.nativeConnectionId == nil }
                groups = Dictionary(grouping: eligible, by: \.accountKey).values.map { targets in
                    targets.sorted { $0.machineId == "local" && $1.machineId != "local" }
                }.sorted { $0[0].accountKey < $1[0].accountKey }
                // A saved account with no source has no projection, even with includeUnavailable.
                let byAccount = Dictionary(grouping: rows, by: \.accountKey)
                let ready = Set(eligible.map(\.accountKey))
                unavailable = Dictionary(uniqueKeysWithValues: accounts.compactMap { account in
                    guard account.archived != true, !ready.contains(account.key) else { return nil }
                    return (account.key, byAccount[account.key] ?? [])
                })
            } catch { self.error = error.localizedDescription }
        }
    }

    @ViewBuilder private func unavailableRow(_ key: String) -> some View {
        if let account = accounts.first(where: { $0.key == key }) {
            let rows = unavailable[key] ?? []
            let bound = rows.filter { $0.bound == true }
            VStack(alignment: .leading, spacing: 4) {
                Label {
                    Text(Format.provider(account.provider) + " · " + account.name)
                } icon: { ProviderMark(provider: account.provider, size: 16) }
                if !CoreContract.wakeupProviders.contains(account.provider) {
                    Text(L("此 Agent 不支持唤醒"))
                } else if rows.isEmpty {
                    Text(L("未找到运行位置，请先关联目录或账户档案。"))
                } else {
                    ForEach(bound.isEmpty ? rows : bound) { target in
                        let detail = target.reason ?? target.draftReason ?? (target.credential == false ? L("请重新登录账户") : L("请检查登录和目录关联。"))
                        Text(target.displayMachine + " · " + L(detail))
                    }
                }
            }.font(AppFont.secondary).foregroundStyle(.secondary).textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 5)
        }
    }

    private func accountRow(_ rows: [AccountTarget]) -> some View {
        let first = rows[0], key = first.accountKey
        return VStack(alignment: .leading, spacing: 6) {
            HStack {
                Toggle(isOn: Binding(get: { selected.contains(key) }, set: { checked in
                    if checked { selected.insert(key) } else { selected.remove(key) }
                })) {
                    HStack {
                        ProviderMark(provider: first.provider, size: 16)
                        Text(Format.provider(first.provider) + " · " + first.accountName)
                    }
                }.toggleStyle(.checkbox).disabled(running)
                Spacer()
                if let badge = results[key]?.badge {
                    Text(badge.title).font(AppFont.caption).foregroundStyle(badge.color)
                        .padding(.horizontal, 8).padding(.vertical, 3)
                        .background(badge.color.opacity(0.12), in: Capsule()).fixedSize()
                }
            }
            if rows.count > 1 {
                Picker(L("运行位置"), selection: Binding(get: { locations[key] ?? first.id }, set: {
                    locations[key] = $0
                    results[key] = nil
                })) {
                    ForEach(rows) { Text($0.wakeupLocationLabel).tag($0.id) }
                }.disabled(running)
            } else {
                Text(first.wakeupLocationLabel).font(AppFont.secondary).foregroundStyle(.secondary)
            }
            if case .completed(let model) = results[key] {
                Text(verbatim: model).font(AppFont.secondary).foregroundStyle(.secondary).textSelection(.enabled)
            } else if case .failed(let message) = results[key] {
                Text(message).font(AppFont.secondary).foregroundStyle(Palette.danger).textSelection(.enabled)
            }
        }
    }

    private func run(_ keys: Set<String>) {
        guard !running, !keys.isEmpty else { return }
        let batch = groups.filter { keys.contains($0[0].accountKey) }
        running = true
        for rows in batch { results[rows[0].accountKey] = .queued }
        Task { @MainActor in
            defer { running = false }
            for rows in batch {
                let key = rows[0].accountKey
                let target = rows.first { $0.id == locations[key] } ?? rows[0]
                var params: [String: Any] = ["accountKey": key, "sourceId": target.sourceId]
                if let profile = target.profileId { params["profileId"] = profile }
                results[key] = .running
                do {
                    let result: Response = try await engine.call("wakeups.runNow", params: params)
                    results[key] = .completed(result.model)
                    selected.remove(key)
                } catch { results[key] = .failed(error.localizedDescription) }
            }
        }
    }
}

struct WakeEditor: View {
    @ObservedObject var model: AppModel
    @State var task: WakeTask
    var deployed: Bool
    var save: (WakeTask) async throws -> Void
    @Environment(\.dismiss) private var dismiss
    @StateObject private var targets = AccountTargetsModel()
    @State private var selectedProvider = ""
    @State private var selectedAccount = ""
    @State private var initialDraft = ""
    @State private var confirmDiscard = false
    @State private var capabilities: WakeCapabilities?
    @State private var suggestion: WakeSuggestion?
    @State private var suggestionLoading = false
    /// Only the untouched default of a new task is replaced by a suggestion; otherwise it is added.
    @State private var timesEdited = false
    @State private var associationSource: AgentSource?
    @State private var busy = false
    @State private var error: String?
    private let engine = EngineClient(configurationOnly: true, idleTimeout: 60)
    private var sources: [AgentSource] { model.settings.sources.filter { !$0.unbound && (!$0.accountId.isEmpty || $0.managedHomeId != nil) && CoreContract.wakeupProviders.contains($0.provider) } }
    private var efforts: [String] { capabilities?.models.first { $0.id == task.model }?.efforts ?? capabilities?.efforts ?? (selectedProvider == "antigravity" ? ["none","low","medium","high","xhigh","max"] : ["low","medium","high","xhigh","max","ultra"]) }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        VStack(alignment: .leading, spacing: 16) {
            Text(task.id.isEmpty ? L("新建唤醒任务") : L("编辑唤醒任务")).font(AppFont.title)
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    if task.id.isEmpty { Label(L("1 · 执行对象"), systemImage:"person.crop.circle").font(AppFont.section).readingBlock() }
                    LabeledContent(L("名称")) { TextField(L("名称"), text: $task.name).labelsHidden() }
                    VStack(alignment: .leading, spacing: 10) {
                        if deployed {
                            Text(L("🔒 已部署，Agent、账户和运行位置已锁定。更换前请先移除部署。"))
                                .font(AppFont.secondary).foregroundStyle(.secondary)
                        }
                        Picker("Agent", selection: Binding(get: { selectedProvider }, set: {
                            selectedProvider = $0; selectedAccount = ""; task.sourceId = ""; task.codexProfileId = nil
                            task.binary = ""; task.model = ""; task.effort = ""; capabilities = nil
                        })) {
                            Text(L("请选择 Agent")).tag("")
                            ForEach(CoreContract.wakeupProviders, id: \.self) { Text(Format.provider($0)).tag($0) }
                        }.accessibilityIdentifier("wake-agent")
                        Picker(L("账户"), selection: Binding(get: { selectedAccount }, set: { selectedAccount = $0; task.sourceId = ""; task.codexProfileId = nil; task.model = ""; task.effort = ""; capabilities = nil })) {
                            Text(L("请选择账户")).tag("")
                            ForEach(model.settings.accounts.filter { a in a.archived != true && CoreContract.sameAgent(a.provider, selectedProvider) && targets.rows.contains { $0.accountKey == a.key && CoreContract.wakeupProviders.contains($0.provider) } }, id: \.key) { Text($0.name).tag($0.key) }
                        }.disabled(selectedProvider.isEmpty).accessibilityIdentifier("wake-account")
                        Picker(L("运行位置"), selection: Binding(get: { targets.rows.first { $0.accountKey == selectedAccount && $0.sourceId == task.sourceId && $0.profileId == task.codexProfileId }?.id ?? "" }, set: { id in
                            guard let target = targets.rows.first(where: { $0.id == id }) else { return }
                            task.sourceId = target.sourceId; task.codexProfileId = target.profileId; task.model = ""; task.effort = ""; capabilities = nil
                        })) {
                            Text(L("请选择位置")).tag("")
                            ForEach(targets.rows.filter { $0.accountKey == selectedAccount }) { target in
                                Text(target.wakeupLocationLabel).tag(target.id).help(target.path)
                            }
                        }
                    }
                    .padding(deployed ? 12 : 0)
                    .background(Color.secondary.opacity(deployed ? 0.07 : 0), in: RoundedRectangle(cornerRadius: DesignTokens.radiusControl))
                    .disabled(deployed)
                    if let target = targets.rows.first(where: { $0.accountKey == selectedAccount && $0.sourceId == task.sourceId && $0.profileId == task.codexProfileId }), let reason = target.draftReason ?? target.reason {
                        Text(L(reason)).font(AppFont.secondary).foregroundStyle(Palette.warn)
                    }
                    if let selected = model.settings.sources.first(where: { $0.id == task.sourceId && ["codex", "antigravity"].contains($0.provider) }) {
                        Button(L("完成账户关联 / 登录")) { associationSource = selected }
                    }
                    if !targets.checking.isEmpty { ProgressView(L("正在检查机器登录…")).controlSize(.small) }
                    ForEach(targets.errors, id: \.self) { Text($0).font(AppFont.secondary).foregroundStyle(Palette.warn) }
                    Button(L("重新检查登录")) { Task { await targets.load(model, includeUnavailable: true) } }.disabled(!targets.checking.isEmpty)
                    Text(L("离线时可先保存草稿。")).font(AppFont.secondary).foregroundStyle(.secondary)
                    if task.id.isEmpty { Label(L("2 · 时刻与模型"), systemImage:"clock").font(AppFont.section).readingBlock() }
                    ForEach(task.times.indices, id: \.self) { index in
                        timeRow(index)
                    }
                    if task.times.count > 1 {
                        WakeOverlap(times: task.times, zone: capabilities?.timezone)
                    }
                    Button(L("添加时刻")) { timesEdited = true; task.times.append("08:00") }
                    suggestionRow
                    Text(L("跟随目标机器时区，错过时刻不补发。")).font(AppFont.secondary).foregroundStyle(.secondary)
                    DisclosureGroup(L("执行选项")) { TextField(L("CLI 路径（留空使用数据源配置）"), text: $task.binary) }
                    Button(L("读取可用模型")) { probe() }.disabled(task.sourceId.isEmpty)
                    if let capabilities { Text(capabilities.timezone + " · " + L(capabilities.message)).font(AppFont.secondary).foregroundStyle(.secondary)
                        if !capabilities.models.isEmpty {
                            Picker(L("可用模型"), selection: $task.model) {
                                Text(L("自定义模型 ID")).tag("")
                                ForEach(capabilities.models) { item in Text(item.id).tag(item.id) }
                            }
                        }
                    }
                    LabeledContent(L("模型 ID")) { TextField(L("模型 ID"), text: $task.model).labelsHidden() }
                    Picker(L("推理强度"), selection: $task.effort) { Text(L("模型默认")).tag(""); ForEach(efforts, id: \.self) { Text($0).tag($0) } }
                    Text(L("提示词")).font(AppFont.section)
                    TextEditor(text: $task.prompt).font(AppFont.body).scrollContentBackground(.hidden)
                        .padding(.horizontal, DesignTokens.controlPaddingX - 5).padding(.vertical, 4)
                        .frame(height: 80).modifier(AieyesControlSurface(field: true))
                    Text(L("模型请求可能消耗订阅额度，实际消耗取决于模型和提示词。")).font(AppFont.secondary).foregroundStyle(.secondary)
                }.textFieldStyle(.aieyes)
            }.frame(maxHeight: 490)
            if let error { ErrorNotice(message: error) }
            AccountFlowNotice(model: model)
            HStack {
                if busy { ProgressView().controlSize(.small) }
                else if task.sourceId.isEmpty { Text(L("请先选择运行位置")).font(AppFont.caption).foregroundStyle(.secondary) }
                else if task.model.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { Text(L("请先点击「读取可用模型」或填写模型 ID")).font(AppFont.caption).foregroundStyle(.secondary) }
                Spacer()
                Button(L("取消")) { if initialDraft != draftSnapshot(task) { confirmDiscard = true } else { dismiss() } }.keyboardShortcut(.cancelAction)
                Button(L("保存草稿")) { submit() }.buttonStyle(.aieyesPrimary).disabled(task.sourceId.isEmpty || task.model.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }.padding(DesignTokens.dialogPadding).frame(width: DesignTokens.dialogWakeupWidth).font(AppFont.body).disabled(busy).onAppear {
            if task.sourceId.isEmpty { task.sourceId = sources.first?.id ?? "" }
            selectedProvider = model.settings.sources.first { $0.id == task.sourceId }.map { CoreContract.agentProvider($0.provider) } ?? ""
            initialDraft = draftSnapshot(task)
        }
        .interactiveDismissDisabled(busy || initialDraft != draftSnapshot(task))
        .discardDraftConfirmation($confirmDiscard) { dismiss() }
        .updateDraftGuard(L("定时唤醒"), snapshot: draftSnapshot(task), dirty: !initialDraft.isEmpty && initialDraft != draftSnapshot(task), saving: busy, save: { await saveDraft() }, discard: { dismiss() })
        .task { await targets.load(model, includeUnavailable: true) }
        .sheet(item: $associationSource, onDismiss: { Task { await targets.load(model, includeUnavailable: true) } }) { source in
            AccountConnectionView(model: model, account: model.settings.accounts.first { $0.key == selectedAccount }, initialSourceID: source.id, intent: "login")
        }
        .onChange(of: targets.rows.map(\.id)) { _, _ in
            if selectedAccount.isEmpty, let target = targets.rows.first(where: { $0.sourceId == task.sourceId && $0.profileId == task.codexProfileId }) {
                selectedAccount = target.accountKey; selectedProvider = CoreContract.agentProvider(target.provider)
            }
        }
        .onChange(of: task.sourceId, initial: true) { _, _ in capabilities = nil; loadSuggestion() }
        .onChange(of: task.codexProfileId) { _, _ in capabilities = nil; loadSuggestion() }
        .onChange(of: task.binary) { _, _ in capabilities = nil; task.model = "" }
        .onChange(of: task.model) { _, _ in if !efforts.contains(task.effort) { task.effort = efforts.contains("low") ? "low" : "" } }
    }
    @ViewBuilder private var suggestionRow: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            if suggestionLoading { ProgressView().controlSize(.small) }
            Text(WakeSuggestion.text(suggestion, loading: suggestionLoading, sharedProvider: {
                let s = model.settings.sources.first { $0.id == task.sourceId }
                return s?.managedHomeId != nil ? s?.provider : nil
            }()))
                .font(AppFont.secondary).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            if let time = suggestion?.suggested { Button(L("采用")) { task.times = WakeSuggestion.apply(time, to: task.times, edited: timesEdited || !task.id.isEmpty); timesEdited = true } }
        }
    }
    private func loadSuggestion() {
        let sourceID = task.sourceId, profile = task.codexProfileId
        suggestion = nil; suggestionLoading = false
        guard !sourceID.isEmpty else { return }
        suggestionLoading = true
        Task { @MainActor in
            var parameters: [String: Any] = ["sourceId": sourceID]
            if let profile { parameters["codexProfileId"] = profile }
            let value: WakeSuggestion? = try? await engine.call("wakeups.suggest", params: parameters)
            guard sourceID == task.sourceId && profile == task.codexProfileId else { return }
            suggestion = value; suggestionLoading = false
        }
    }
    private func timeRow(_ index: Int) -> some View {
        HStack(spacing: 8) {
            Text(L("目标时刻"))
            Picker(L("目标时间 {0}：小时", index + 1), selection: timePart(index, component: 0)) {
                ForEach(0..<24, id: \.self) { Text(String(format: "%02d", $0)).tag($0) }
            }.pickerStyle(.menu).labelsHidden().frame(width: 76)
            Text(":").accessibilityHidden(true)
            Picker(L("目标时间 {0}：分钟", index + 1), selection: timePart(index, component: 1)) {
                ForEach(0..<60, id: \.self) { Text(String(format: "%02d", $0)).tag($0) }
            }.pickerStyle(.menu).labelsHidden().frame(width: 76)
            Text(localTime(task.times[index])).font(AppFont.secondary).foregroundStyle(.secondary)
            Spacer()
            Button(L("移除")) { timesEdited = true; task.times.remove(at: index) }
                .accessibilityLabel(L("移除时刻 {0}", task.times[index]))
        }
    }
    // Select wall-clock components directly: the viewer's time zone never changes the stored time.
    private func timePart(_ index: Int, component: Int) -> Binding<Int> {
        func parts() -> [Int] {
            guard task.times.indices.contains(index) else { return [8, 0] }
            let values = task.times[index].split(separator: ":").compactMap { Int($0) }
            guard values.count == 2, (0..<24).contains(values[0]), (0..<60).contains(values[1]) else { return [8, 0] }
            return values
        }
        return Binding(get: { parts()[component] }, set: { value in
            guard task.times.indices.contains(index) else { return }
            var next = parts(); next[component] = value
            timesEdited = true
            task.times[index] = String(format: "%02d:%02d", next[0], next[1])
        })
    }
    private func localTime(_ time: String) -> String {
        WakeupTime.next(time, zone: capabilities?.timezone).label
    }
    private func probe() {
        busy = true; error = nil
        Task { @MainActor in
            defer { busy = false }
            do { var input = task; input.model = ""; input.effort = ""; let result: WakeCapabilities = try await engine.call("wakeups.probe", params: ["task":input.parameters]); guard input.sourceId == task.sourceId && input.codexProfileId == task.codexProfileId && input.binary == task.binary else { return }; capabilities = result; if task.model.isEmpty { task.model = result.recommendedModel ?? "" }; if !efforts.contains(task.effort) { task.effort = efforts.contains("low") ? "low" : "" } }
            catch { self.error = error.localizedDescription }
        }
    }
    private func submit() {
        Task { await saveDraft() }
    }
    @discardableResult private func saveDraft() async -> Bool {
        busy = true; error = nil
        defer { busy = false }
        do { guard deployed || targets.rows.contains(where: { $0.accountKey == selectedAccount && $0.sourceId == task.sourceId && $0.profileId == task.codexProfileId && ($0.canDraft ?? $0.canWake) }) else { throw ClientError.message(L("此账户与所选目录的关联或身份尚未确认，请检查账户设置")) }; try await save(task); return true } catch { self.error = error.localizedDescription; return false }
    }
}

// Resolve each scheduled wall-clock minute on its own date before comparing instants.
private struct WakeSlot: Identifiable {
    let date: Date, key: String
    let run: WakeRun?
    var id: String { key }
    var local: String {
        let parts = Calendar.current.dateComponents([.hour, .minute], from: date)
        return String(format:"%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
    }
    static func slots(_ times: [String], zone: TimeZone, history: [WakeRun], now: Date) -> [Self] {
        var calendar = Calendar(identifier:.gregorian)
        calendar.timeZone = zone
        var result: [Self] = []
        for delta in -1...2 {
            guard let day = calendar.date(byAdding:.day,value:delta,to:calendar.startOfDay(for:now)) else { continue }
            let d = calendar.dateComponents([.year,.month,.day],from:day)
            for time in Set(times) {
                let parts = time.split(separator:":").compactMap { Int($0) }
                guard parts.count == 2, let stamp = calendar.date(bySettingHour:parts[0],minute:parts[1],second:0,of:day,matchingPolicy:.strict,repeatedTimePolicy:.first),
                    calendar.isDate(day,inSameDayAs:stamp) else { continue }
                let key = String(format:"%04d-%02d-%02d:",d.year!,d.month!,d.day!) + time
                result.append(Self(date:stamp,key:key,run:history.first { $0.manual != true && $0.scheduledSlot == key }))
            }
        }
        return result.sorted { $0.date < $1.date }
    }
    static func today(_ record: WakeRecord, _ status: WakeStatus?, _ now: Date) -> [Self] {
        guard let d=record.deployment, d.enabled, status?.installed != false, status?.enabled != false,
              let zone = WakeupTime.timezone(status?.timezone ?? d.timezone)?.zone else { return [] }
        return slots(d.task.times,zone:zone,history:status?.history ?? [],now:now).filter { Calendar.current.isDate($0.date,inSameDayAs:now) }
    }
}
private struct WakeDay: View {
    let records: [WakeRecord], statuses: [String:WakeStatus], now: Date
    let settings: Settings

    private func identity(_ record: WakeRecord) -> some View {
        let task = record.deployment?.task ?? record.task
        let owner = task.identity(in: settings)
        let machine = record.deployment?.displayTarget
        let name = owner.accountName ?? task.name
        let details = [owner.accountName == nil ? nil : task.name, machine, task.model.isEmpty ? nil : task.model]
            .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
        return HStack(spacing: 7) {
            if let provider = owner.provider { ProviderMark(provider: provider, size: 18) }
            VStack(alignment: .leading, spacing: 2) {
                Text(name).fontWeight(.semibold)
                if !details.isEmpty { Text(details).font(AppFont.secondary).foregroundStyle(.secondary) }
            }
        }.frame(minWidth: 120, maxWidth: .infinity, alignment: .leading)
    }

    private func result(_ point: WakeSlot) -> some View {
        let done = point.run?.status == "success"
        let future = point.date > now && point.run == nil
        let label: String
        if done {
            label = L("已完成")
        } else if point.run?.status == "failed" {
            label = L("运行失败")
        } else {
            label = point.run?.label ?? (future ? L("计划") : L("暂无记录"))
        }
        let tint: Color = done ? Palette.ok : future ? Palette.accent : Palette.warn
        let help: String = L("目标时刻") + " " + String(point.key.prefix(10)) + " " + String(point.key.suffix(5))
        return Text(label).stateLabel(tint).help(help)
    }

    var body: some View {
        let plans = records.map { WakeSlot.today($0, statuses[$0.id], now) }
        let times = Dictionary(grouping: plans.flatMap { $0 }, by: \.date)
        let stamps = times.keys.sorted()
        let inactive = records.indices.filter { plans[$0].isEmpty }
        VStack(alignment: .leading, spacing: 9) {
            ForEach(Array(stride(from: 0, to: stamps.count, by: 4)), id: \.self) { base in
                let columns = Array(stamps.dropFirst(base).prefix(4))
                let counts = Set(columns.map { times[$0]?.count ?? 0 })
                Grid(alignment: .center, horizontalSpacing: 14, verticalSpacing: 7) {
                    GridRow {
                        HStack {
                            Text(L("账户")).fontWeight(.medium)
                            if counts.count == 1, let count = counts.first, count > 1 {
                                Text(L("{0} 项同时执行", count)).font(AppFont.secondary).foregroundStyle(Palette.warn)
                            }
                        }.frame(maxWidth: .infinity, alignment: .leading)
                        ForEach(columns, id: \.self) { date in
                            let slots = times[date] ?? []
                            VStack(spacing: 2) {
                                Text(slots.first?.local ?? "").font(AppFont.section)
                                if counts.count > 1 && slots.count > 1 {
                                    Text(L("{0} 项同时执行", slots.count)).font(AppFont.secondary).foregroundStyle(Palette.warn)
                                }
                            }.frame(minWidth: 72, maxWidth: 140)
                        }
                    }
                    ForEach(records.indices, id: \.self) { i in
                        if plans[i].contains(where: { columns.contains($0.date) }) {
                            Divider().gridCellUnsizedAxes(.horizontal)
                            GridRow {
                                identity(records[i])
                                ForEach(columns, id: \.self) { date in
                                    if let point = plans[i].first(where: { $0.date == date }) { result(point) }
                                    else { Text("—").foregroundStyle(.secondary) }
                                }
                            }
                        }
                    }
                }
            }
            if !inactive.isEmpty {
                DisclosureGroup(L("无可确认日程 · {0} 项", inactive.count)) {
                    ForEach(inactive, id: \.self) { i in
                        let r = records[i], s = statuses[r.id]
                        let health = WakeTaskHealth.resolve(r.deployment, status: s)
                        HStack {
                            identity(r)
                            Text(s?.enabled == false ? L("已停用") : health == .deployed ? L("待确认") : health.label)
                        }
                    }
                }.font(AppFont.secondary)
            }
        }.font(AppFont.body).monospacedDigit().padding(.vertical, 6)
    }
}

private struct WakePairs: View {
    let record: WakeRecord, status: WakeStatus
    private func row(_ source: String, _ time: String, _ run: WakeRun?, future: Bool = false) -> some View {
        let started: String = run.map { Format.date($0.startedAt) } ?? "—"
        let label: String = run?.label ?? (future ? L("尚未到时") : L("暂无记录"))
        let tint: Color = run == nil ? Color.secondary : run?.status == "success" ? Palette.ok : Palette.warn
        return GridRow {
            Text(source).fontWeight(.medium).frame(maxWidth:.infinity,alignment:.leading)
            Text(time).frame(minWidth:128,maxWidth:.infinity,alignment:.leading)
            Text(started).frame(minWidth:104,maxWidth:.infinity,alignment:.leading)
            Text(label).stateLabel(tint).frame(maxWidth:.infinity,alignment:.leading)
        }
    }
    private func historyRow(_ run: WakeRun) -> some View {
        let source: String = run.manual == true ? L("手动") : run.scheduledSlot == nil ? L("未匹配") : L("定时")
        let time: String = run.scheduledSlot.map { String($0.prefix(10)) + "  " + String($0.suffix(5)) } ?? "—"
        return row(source, time, run)
    }
    var body: some View {
        let now = Date()
        let plan: [WakeSlot] = WakeSlot.today(record, status, now)
        let plannedIDs = Set(plan.compactMap { $0.run?.id })
        let extraRuns: [WakeRun] = status.history.filter { !plannedIDs.contains($0.id) }
        return Grid(alignment: .leading, horizontalSpacing: 16, verticalSpacing: 10) {
            GridRow {
                Text(L("触发方式")); Text(L("目标时刻")); Text(L("实际启动")); Text(L("结果"))
            }.font(AppFont.secondary.weight(.semibold))
            Divider().gridCellUnsizedAxes(.horizontal)
            ForEach(plan) { p in
                row(L("定时"), String(p.key.prefix(10)) + "  " + String(p.key.suffix(5)), p.run, future: p.date > now)
            }
            ForEach(extraRuns) { run in
                historyRow(run)
            }
        }.font(AppFont.body).monospacedDigit().frame(maxWidth:.infinity, alignment:.leading).padding(.vertical,8)
    }
}

private struct WakeOverlap: View {
    let times: [String], zone: String?
    var body: some View {
        let now = Date()
        let resolved = WakeupTime.timezone(zone)?.zone
        let list = WakeSlot.slots(times,zone:resolved ?? .current,history:[],now:now)
        let layout = WakeTimelineLayout(times:times,timezone:zone,history:[],now:now)
        let current = list.indices.filter { list[$0].key.hasPrefix(layout.day + ":") }
        let start = current.first.map { list[$0].date } ?? now
        let span = max(18000, (current.last.map { list[$0].date } ?? now).timeIntervalSince(start) + 18000)
        let clock = Date.FormatStyle(date: .omitted, time: .shortened, timeZone: resolved ?? .current)
        VStack(alignment:.leading, spacing:10) {
            HStack { Text(L("约 5 小时参考窗口")).font(AppFont.section); Spacer(); Text(resolved == nil ? L("暂按本机时间估算") : zone ?? "") }
            ForEach(current, id:\.self) { i in
                let date = list[i].date
                let color = i.isMultiple(of:2) ? Palette.accent : Palette.ok
                Text(String(list[i].key.suffix(5)) + "  →  " + date.addingTimeInterval(18000).formatted(clock)).fontWeight(.medium)
                GeometryReader { g in
                    Capsule().fill(color.opacity(0.85)).frame(width:g.size.width * 18000/span)
                        .offset(x:g.size.width * date.timeIntervalSince(start)/span)
                }.frame(height: 9).background(Color.primary.opacity(0.07), in: Capsule())
                if i+1 < list.count {
                    let overlap = 300 - Int(list[i+1].date.timeIntervalSince(date)/60)
                    if overlap > 0 {
                        Label(L("{0} → {1} · 重叠 {2} 分钟",String(list[i].key.suffix(5)),String(list[i+1].key.suffix(5)),overlap), systemImage:"clock.badge.exclamationmark").stateLabel(Palette.warn)
                    }
                }
            }
        }.font(AppFont.secondary).monospacedDigit().readingBlock()
    }
}
