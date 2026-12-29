import SwiftUI

struct AccountSwitchRequest: Equatable {
    var provider: String
    var accountKey: String? = nil
    var sourceID: String? = nil
    init(provider: String, accountKey: String? = nil, sourceID: String? = nil) {
        self.provider = provider
        self.accountKey = accountKey
        self.sourceID = sourceID
    }
    init(accountKey: String, sourceID: String? = nil) {
        self.provider = accountKey.split(separator: ":").first.map(String.init) ?? "codex"
        self.accountKey = accountKey
        self.sourceID = sourceID
    }
}

@MainActor final class AccountTargetsModel: ObservableObject {
    @Published var rows: [AccountTarget] = []
    @Published var errors: [String] = []
    @Published var sourceErrors: [String: String] = [:]
    @Published var checking = Set<String>()
    private var generation = 0
    func load(_ model: AppModel, accountKey: String? = nil, provider: String? = nil, includeUnavailable: Bool = false, onSourceReconciled: ((String) -> Void)? = nil) async {
        generation += 1
        let revision = generation, reader = EngineClient(configurationOnly: true, idleTimeout: 60)
        var params: [String: Any] = accountKey.map { ["accountKey": $0] } ?? [:]
        if includeUnavailable { params["includeUnavailable"] = true }
        errors = []
        sourceErrors = [:]
        func filterRows(_ list: [AccountTarget]) -> [AccountTarget] {
            guard let provider else { return list }
            return list.filter { $0.provider == provider && $0.nativeConnectionId == nil }
        }
        do {
            let initial: [AccountTarget] = try await reader.call("accounts.targets", params: params)
            guard revision == generation, !Task.isCancelled else { return }
            rows = filterRows(initial)
            let switchable = Set(["codex", "antigravity"])
            var sourceProviders: [String: String] = [:]
            for target in rows where switchable.contains(target.provider) && target.available != false && target.nativeConnectionId == nil && model.settings.sources.contains(where: { source in source.id == target.sourceId && model.settings.sourceEnabled(source) }) {
                sourceProviders[target.sourceId] = target.provider
            }
            checking = Set(sourceProviders.keys)
            await withTaskGroup(of: (String, String?).self) { group in
                for (source, prov) in sourceProviders {
                    group.addTask {
                        let client = EngineClient(configurationOnly: true, idleTimeout: 60)
                        do {
                            let method = prov == "antigravity" ? "agyAuth.reconcile" : "codexAuth.reconcile"
                            let prefix = prov + ":"
                            let accountId = accountKey?.hasPrefix(prefix) == true ? String(accountKey!.dropFirst(prefix.count)) : ""
                            let result: AccountTargetRefresh = try await client.call(method, params: ["sourceId": source, "accountId": accountId])
                            return (source, result.issues.isEmpty ? nil : result.issues.map(\.message).joined(separator: "；"))
                        } catch { return (source, error.localizedDescription) }
                    }
                }
                for await (source, error) in group {
                    guard revision == generation else { continue }
                    checking.remove(source)
                    if let error {
                        sourceErrors[source] = error
                        errors.append((rows.first { $0.sourceId == source }?.displayMachine ?? source) + "：" + error)
                    }
                    do {
                        let saved: Settings = try await reader.call("settings.get")
                        guard revision == generation, !Task.isCancelled else { continue }
                        model.acceptConfiguration(saved)
                        let next: [AccountTarget] = try await reader.call("accounts.targets", params: params)
                        if revision == generation && !Task.isCancelled {
                            rows = filterRows(next)
                            onSourceReconciled?(source)
                        }
                    } catch { if revision == generation && !Task.isCancelled { errors.append(error.localizedDescription) } }
                }
            }
        } catch { if revision == generation && !Task.isCancelled { errors.append(error.localizedDescription) } }
        if revision == generation { checking = []; await model.loadAccountStatuses() }
    }
}

private struct SwitchProfile {
    var id: String
    var name: String
    var email: String
    var plan: String
    var identityKey: String
    var current: Bool
}

private struct SwitchInspection {
    var profiles: [SwitchProfile]
    var apiSelectedName: String?
    var activeError: String?
}

private struct SwitchProcessItem: Identifiable {
    var pid: Int
    var name: String
    var canClose: Bool
    var parentPid: Int?
    var blockingReason: String?
    var activeTurn: Bool
    var cwd: String?
    var id: Int { pid }
}

private struct SwitchPreparedState {
    var sourceID: String
    var profileID: String
    var accountID: String
    var targetName: String
    var operationID: String
    var processes: [SwitchProcessItem]
    var preservedCount: Int
    var blocked: Bool { processes.contains { !$0.canClose } }
    var fast: Bool { processes.isEmpty }
    var activeTurnCount: Int { processes.filter(\.activeTurn).count }
}

private struct SwitchPendingVerify {
    var sourceID: String
    var profileID: String
    var accountID: String
    var targetName: String
    var settingsPending: Bool
    var warning: String?
    var revision: Int
}

private struct SwitchAccountItem: Identifiable {
    var key: String
    var accountID: String
    var name: String
    var email: String
    var plan: String
    var profileID: String
    var current: Bool
    var credential: Bool?
    var bound: Bool
    var canSwitch: Bool
    var canDraft: Bool
    var reason: String?
    var draftReason: String?
    var id: String { key }
}

private struct EmbeddedLoginTarget: Equatable {
    var sourceID: String
    var accountID: String
}

private enum SwitchPillTone { case ok, accent, warn, neutral, muted }

private struct SwitchPill: View {
    let text: String
    let tone: SwitchPillTone
    private var fg: Color {
        switch tone {
        case .ok: Palette.ok
        case .accent: Palette.accent
        case .warn: Palette.warn
        case .neutral: .secondary
        case .muted: Color.secondary.opacity(0.85)
        }
    }
    private var bg: Color {
        switch tone {
        case .ok: Palette.ok.opacity(0.13)
        case .accent: Palette.accent.opacity(0.14)
        case .warn: Palette.warn.opacity(0.14)
        case .neutral, .muted: Color.primary.opacity(0.06)
        }
    }
    var body: some View {
        HStack(spacing: 5) {
            Circle().fill(fg).frame(width: 5.5, height: 5.5)
            Text(text).lineLimit(1).truncationMode(.tail)
        }
        .font(AppFont.caption.weight(.medium))
        .foregroundStyle(fg)
        .padding(.horizontal, 7)
        .padding(.vertical, 2)
        .background(bg, in: Capsule())
    }
}

private struct SwitchSelectableCard<Content: View>: View {
    let selected: Bool
    let currentAccent: Bool
    let dimmed: Bool
    let action: () -> Void
    @ViewBuilder let content: Content
    @State private var hovered = false

    private var fill: Color {
        if selected { return Palette.accent.opacity(0.10) }
        if hovered { return Color.primary.opacity(0.05) }
        return Palette.detailCard.opacity(0.85)
    }
    private var stroke: Color {
        if selected { return Palette.accent }
        if currentAccent { return Palette.ok.opacity(0.42) }
        if hovered { return Palette.cardBorder.opacity(0.65) }
        return Palette.cardBorder.opacity(DesignTokens.cardBorderOpacity)
    }

    var body: some View {
        Button(action: action) {
            content
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(11)
                .background(fill, in: RoundedRectangle(cornerRadius: DesignTokens.radiusCard))
                .overlay {
                    RoundedRectangle(cornerRadius: DesignTokens.radiusCard)
                        .strokeBorder(stroke, lineWidth: selected ? 1.5 : 1)
                }
                .contentShape(RoundedRectangle(cornerRadius: DesignTokens.radiusCard))
                .opacity(dimmed && !selected ? 0.78 : 1)
        }
        .buttonStyle(.plain)
        .onHover { hovered = $0 }
    }
}

struct AccountTargetsView: View {
    @ObservedObject var model: AppModel
    let request: AccountSwitchRequest
    var onClose: (Bool) -> Void = { _ in }

    init(model: AppModel, request: AccountSwitchRequest, onClose: @escaping (Bool) -> Void = { _ in }) {
        self.model = model
        self.request = request
        self.onClose = onClose
    }

    init(model: AppModel, accountKey: String, onClose: @escaping (Bool) -> Void = { _ in }) {
        self.init(model: model, request: AccountSwitchRequest(accountKey: accountKey), onClose: onClose)
    }

    @StateObject private var targets = AccountTargetsModel()
    @State private var selectedSourceID = ""
    @State private var selectedAccountKey = ""
    @State private var userPickedSource = false
    @State private var userPickedAccount = false
    @State private var inspections: [String: SwitchInspection] = [:]
    @State private var inspecting = false
    @State private var inspectError: String?
    @State private var preparing = false
    @State private var prepared: SwitchPreparedState?
    @State private var committing = false
    @State private var switchError: String?
    @State private var switchNotice: String?
    @State private var switchedPending: SwitchPendingVerify?
    @State private var resumeSessions: [AgyResumeSession] = []
    @State private var showProcessDetails = false
    @State private var embeddedLogin: EmbeddedLoginTarget?
    @State private var embeddedBusy = false
    @State private var revision = 0
    @State private var selectionGen = 0
    @State private var visible = false
    private let engine = EngineClient(idleTimeout: 60)

    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"

    private var provider: String { request.provider }
    private var isLocked: Bool { committing || (embeddedLogin != nil && embeddedBusy) }

    private var sources: [AgentSource] {
        let enabled = model.settings.sources.filter { $0.provider == provider && model.settings.sourceEnabled($0) }
        if provider == "antigravity" {
            return enabled.sorted { ($0.agyHomeId != nil) && ($1.agyHomeId == nil) }
        }
        return enabled
    }

    private var selectedSource: AgentSource? {
        sources.first { $0.id == selectedSourceID }
    }

    private func machineName(for source: AgentSource) -> String {
        model.machineName(source.hostId ?? "local")
    }

    private func homeID(for source: AgentSource) -> String {
        (provider == "antigravity" ? source.agyHomeId : source.codexHomeId) ?? ""
    }

    private func profileForAccount(_ account: AgentAccount, source: AgentSource, target: AccountTarget?, info: SwitchInspection?) -> SwitchProfile? {
        guard let profiles = info?.profiles, !profiles.isEmpty else { return nil }
        if let key = account.identityKey, let match = profiles.first(where: { $0.identityKey == key }) {
            return match
        }
        let home = homeID(for: source)
        if !home.isEmpty, let match = profiles.first(where: { account.profileRefs.contains(home + ":" + $0.id) }) {
            return match
        }
        if let raw = target?.profileId {
            let bare = raw.contains(":") ? String(raw.split(separator: ":", maxSplits: 1).last ?? "") : raw
            if let match = profiles.first(where: { $0.id == bare }) { return match }
        }
        return nil
    }

    private var accountItems: [SwitchAccountItem] {
        let source = selectedSource
        let info = source.flatMap { inspections[$0.id] }
        let apiActive = provider == "codex" && info?.apiSelectedName != nil
        let accounts = model.settings.accounts.filter { $0.provider == provider && $0.archived != true }
        var matchedProfileIDs = Set<String>()
        var items: [SwitchAccountItem] = accounts.map { account in
            let target = source.flatMap { src in targets.rows.first { $0.accountKey == account.key && $0.sourceId == src.id } }
            let profile = source.flatMap { profileForAccount(account, source: $0, target: target, info: info) }
            if let profile { matchedProfileIDs.insert(profile.id) }
            let quota = model.dashboard.quotas.first { $0.provider == provider && $0.accountId == account.id }
            let email = !(profile?.email.isEmpty ?? true) ? profile!.email : (quota?.identity?.email ?? "")
            let plan = !(profile?.plan.isEmpty ?? true) ? profile!.plan : (quota?.plan ?? "")
            let credential: Bool? = target?.credential == false ? false : (profile != nil ? true : target?.credential)
            let current = credential == false ? false : (profile != nil ? (profile!.current && !apiActive) : (target?.current == true))
            let bound = target != nil ? (target?.bound != false) : (profile != nil)
            let bareProfileID: String = {
                if let profile { return profile.id }
                guard let raw = target?.profileId else { return "" }
                return raw.contains(":") ? String(raw.split(separator: ":", maxSplits: 1).last ?? "") : raw
            }()
            let canSwitch = source != nil && credential == true && !current && bound && target?.available != false && target?.reason == nil && (profile != nil || target?.canSwitch == true) && !bareProfileID.isEmpty
            return SwitchAccountItem(
                key: account.key,
                accountID: account.id,
                name: account.name,
                email: email,
                plan: plan,
                profileID: bareProfileID,
                current: current,
                credential: credential,
                bound: bound,
                canSwitch: canSwitch,
                canDraft: target?.canDraft != false,
                reason: target?.reason,
                draftReason: target?.draftReason
            )
        }
        for profile in info?.profiles ?? [] where !matchedProfileIDs.contains(profile.id) {
            let current = profile.current && !apiActive
            items.append(SwitchAccountItem(
                key: "profile:" + profile.id,
                accountID: "",
                name: profile.name.isEmpty ? (profile.email.isEmpty ? profile.id : profile.email) : profile.name,
                email: profile.email,
                plan: profile.plan,
                profileID: profile.id,
                current: current,
                credential: true,
                bound: true,
                canSwitch: source != nil && !current,
                canDraft: true,
                reason: nil,
                draftReason: nil
            ))
        }
        return items
    }

    private var selectedAccountItem: SwitchAccountItem? {
        accountItems.first { $0.key == selectedAccountKey }
    }

    private func activeAccountName(for source: AgentSource) -> String? {
        if let info = inspections[source.id] {
            if provider == "codex", let api = info.apiSelectedName { return api }
            if let current = info.profiles.first(where: \.current) {
                let home = homeID(for: source)
                if let matched = model.settings.accounts.first(where: { a in
                    a.provider == provider && a.archived != true && (
                        (a.identityKey != nil && a.identityKey == current.identityKey) ||
                        (!home.isEmpty && a.profileRefs.contains(home + ":" + current.id))
                    )
                }) {
                    return matched.name
                }
                return current.name
            }
        }
        return targets.rows.first { $0.sourceId == source.id && $0.current == true }?.accountName
    }

    private func loggedCount(for source: AgentSource) -> Int {
        if let info = inspections[source.id] { return info.profiles.count }
        return Set(targets.rows.filter { $0.sourceId == source.id && $0.credential == true }.map(\.accountKey)).count
    }

    private func resolveSelection() {
        let list = sources
        if list.isEmpty {
            selectedSourceID = ""
        } else if selectedSourceID.isEmpty || !list.contains(where: { $0.id == selectedSourceID }) || (!userPickedSource && request.sourceID == nil && !targets.rows.isEmpty) {
            if let requested = request.sourceID, list.contains(where: { $0.id == requested }) {
                selectedSourceID = requested
            } else if let key = request.accountKey {
                let ready = list.first { src in targets.rows.contains { $0.accountKey == key && $0.sourceId == src.id && $0.canSwitch } }
                let signed = list.first { src in targets.rows.contains { $0.accountKey == key && $0.sourceId == src.id && $0.credential == true } }
                let local = list.first { $0.hostId == nil }
                selectedSourceID = (ready ?? signed ?? local ?? list[0]).id
            } else {
                selectedSourceID = (list.first { $0.hostId == nil } ?? list[0]).id
            }
        }
        let items = accountItems
        if items.isEmpty {
            selectedAccountKey = request.accountKey ?? ""
        } else if selectedAccountKey.isEmpty || !items.contains(where: { $0.key == selectedAccountKey }) || (!userPickedAccount && request.accountKey == nil && (!targets.rows.isEmpty || inspections[selectedSourceID] != nil)) {
            if let key = request.accountKey, items.contains(where: { $0.key == key }) {
                selectedAccountKey = key
            } else {
                let switchable = items.first(where: \.canSwitch)
                let nonCurrent = items.first { !$0.current }
                selectedAccountKey = (switchable ?? nonCurrent ?? items[0]).key
            }
        }
    }

    private func resetSwitchState() {
        preparing = false
        prepared = nil
        switchError = nil
        switchNotice = nil
        switchedPending = nil
        resumeSessions = []
        showProcessDetails = false
    }

    var body: some View {
        let _ = interfaceLanguage
        VStack(spacing: 0) {
            headerBar
            Divider()
            if let login = embeddedLogin {
                embeddedLoginBody(login)
            } else {
                splitSwitcherBody
            }
            Divider()
            footerBar
        }
        .frame(minWidth: 620, idealWidth: DesignTokens.dialogTargetsWidth, minHeight: 460, idealHeight: 560)
        .aieyesAccent()
        .onAppear { visible = true }
        .onDisappear { visible = false; revision += 1; selectionGen += 1 }
        .task(id: request) {
            selectedSourceID = request.sourceID ?? ""
            selectedAccountKey = request.accountKey ?? ""
            userPickedSource = request.sourceID != nil
            userPickedAccount = request.accountKey != nil
            embeddedLogin = nil
            inspections = [:]
            await reload(forceInspect: true)
        }
    }

    private var headerBar: some View {
        HStack(spacing: 10) {
            ProviderMark(provider: provider, size: 28)
            VStack(alignment: .leading, spacing: 2) {
                Text(L("{0} 切换账户", Format.provider(provider))).font(AppFont.section)
                if embeddedLogin == nil {
                    Text(L("选择运行机器与目标账户，确认后直接切换")).font(AppFont.caption).foregroundStyle(.secondary)
                }
            }
            Spacer()
            if embeddedLogin != nil {
                Button {
                    embeddedLogin = nil
                    Task { await reload(forceInspect: true) }
                } label: {
                    Label(L("返回切换"), systemImage: "chevron.left")
                }
                .disabled(embeddedBusy)
            } else {
                Button {
                    Task { await reload(forceInspect: true) }
                } label: {
                    Label(L("重新检查"), systemImage: "arrow.clockwise")
                }
                .disabled(!targets.checking.isEmpty || committing || inspecting || preparing)
            }
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 14)
    }

    @ViewBuilder
    private func embeddedLoginBody(_ target: EmbeddedLoginTarget) -> some View {
        let account = model.settings.accounts.first { $0.id == target.accountID && $0.provider == provider }
        Group {
            if provider == "antigravity" {
                AntigravityAccountsView(
                    model: model,
                    targetAccountID: account?.id,
                    initialSourceID: target.sourceID,
                    intent: "login",
                    onBusyChanged: { embeddedBusy = $0 },
                    onCompleted: { _ in guard visible else { return }; onClose(true) }
                )
            } else {
                CodexAccountsView(
                    model: model,
                    targetAccountID: account?.id,
                    initialSourceID: target.sourceID,
                    intent: "login",
                    onBusyChanged: { embeddedBusy = $0 },
                    onCompleted: { _ in guard visible else { return }; onClose(true) }
                )
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var splitSwitcherBody: some View {
        VStack(alignment: .leading, spacing: 12) {
            if !targets.errors.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(targets.errors, id: \.self) { msg in
                        Text(msg).font(AppFont.caption).foregroundStyle(Palette.warn).textSelection(.enabled)
                    }
                }
                .padding(.horizontal, 20)
                .padding(.top, 12)
            }

            if sources.isEmpty {
                VStack(alignment: .leading, spacing: 10) {
                    Text(L("暂无可登录或切换的机器。请启用 Agent、选择机器并开启目录采集。")).foregroundStyle(.secondary)
                    Button(L("打开机器与采集设置")) {
                        model.openSettings(.init(provider: provider, section: "machines"))
                        onClose(false)
                    }
                }
                .padding(20)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            } else {
                HStack(alignment: .top, spacing: 0) {
                    VStack(alignment: .leading, spacing: 8) {
                        HStack {
                            Text(L("运行的机器")).font(AppFont.caption.weight(.semibold)).foregroundStyle(.secondary)
                            Spacer()
                            Text(L("{0} 台已启用", sources.count)).font(AppFont.caption).foregroundStyle(.tertiary)
                        }
                        ScrollView {
                            LazyVStack(spacing: 8) {
                                ForEach(sources) { source in
                                    machineCard(source)
                                }
                            }
                            .padding(.vertical, 1)
                        }
                    }
                    .frame(width: 256)
                    .padding(.leading, 20)
                    .padding(.trailing, 14)

                    Divider()

                    VStack(alignment: .leading, spacing: 8) {
                        HStack {
                            Text(L("切换的账户")).font(AppFont.caption.weight(.semibold)).foregroundStyle(.secondary)
                            Spacer()
                            if let source = selectedSource {
                                Text(L("当前机器：{0}", machineName(for: source))).font(AppFont.caption).foregroundStyle(.tertiary).lineLimit(1)
                            }
                        }
                        if accountItems.isEmpty {
                            VStack(alignment: .leading, spacing: 10) {
                                Text(L("暂无可切换的账户")).foregroundStyle(.secondary)
                                if let source = selectedSource {
                                    Button(L("添加 / 登录账户")) {
                                        embeddedLogin = EmbeddedLoginTarget(sourceID: source.id, accountID: "")
                                    }
                                }
                            }
                            .padding(14)
                            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                        } else {
                            ScrollView {
                                LazyVStack(spacing: 8) {
                                    ForEach(accountItems) { item in
                                        accountCard(item)
                                    }
                                }
                                .padding(.vertical, 1)
                            }
                        }
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.leading, 14)
                    .padding(.trailing, 20)
                }
                .padding(.top, targets.errors.isEmpty ? 14 : 4)
                .frame(maxWidth: .infinity, maxHeight: .infinity)

                preflightBox
                    .padding(.horizontal, 20)
                    .padding(.bottom, 14)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func machineCard(_ source: AgentSource) -> some View {
        let selected = source.id == selectedSourceID
        let isChecking = targets.checking.contains(source.id)
        let err = targets.sourceErrors[source.id]
        let activeName = activeAccountName(for: source)
        let count = loggedCount(for: source)
        let pill: (String, SwitchPillTone) = {
            if isChecking { return (L("检查中…"), .neutral) }
            if err != nil { return (L("异常 · 可重试"), .warn) }
            if let activeName { return (L("当前：{0}", activeName), .ok) }
            if count > 0 { return (L("已登录 · 未选用"), .neutral) }
            return (L("未登录"), .muted)
        }()
        let meta = count > 0 ? L("已登录 {0} 个账户", count) : (isChecking ? L("等待检查") : "")

        return SwitchSelectableCard(selected: selected, currentAccent: false, dimmed: err != nil) {
            guard !committing, source.id != selectedSourceID else { return }
            userPickedSource = true
            selectedSourceID = source.id
            resetSwitchState()
            Task { await syncSelectionPreflight(forceInspect: false, forcePrepare: false) }
        } content: {
            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .top, spacing: 9) {
                    ZStack {
                        RoundedRectangle(cornerRadius: 7)
                            .fill(selected ? Palette.accent.opacity(0.16) : Color.primary.opacity(0.06))
                        Image(systemName: source.hostId != nil ? "server.rack" : "desktopcomputer")
                            .font(.system(size: 14, weight: .medium))
                            .foregroundStyle(selected ? Palette.accent : .secondary)
                    }
                    .frame(width: 30, height: 30)

                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 6) {
                            Text(machineName(for: source))
                                .font(AppFont.secondary.weight(.semibold))
                                .lineLimit(1)
                            Spacer(minLength: 0)
                            if selected {
                                Image(systemName: "checkmark.circle.fill")
                                    .font(.system(size: 16))
                                    .foregroundStyle(Palette.accent)
                            }
                        }
                        Text(source.path)
                            .font(.system(size: DesignTokens.fontCaption, design: .monospaced))
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                            .help(source.path)
                    }
                }
                Divider().opacity(0.45)
                HStack(spacing: 6) {
                    SwitchPill(text: pill.0, tone: pill.1)
                    Spacer(minLength: 4)
                    if !meta.isEmpty {
                        Text(meta).font(AppFont.caption).foregroundStyle(.tertiary).lineLimit(1)
                    }
                }
            }
        }
    }

    private func accountCard(_ item: SwitchAccountItem) -> some View {
        let selected = item.key == selectedAccountKey
        let initial = String((item.name.isEmpty ? item.email : item.name).prefix(1)).uppercased()
        let pill: (String, SwitchPillTone, String) = {
            if item.current && item.bound { return (L("当前使用"), .ok, L("正在使用")) }
            if !item.bound { return (L("待完成关联"), .warn, L("需关联")) }
            if item.canSwitch { return (L("已登录 · 可切换"), selected ? .accent : .neutral, selected ? L("已选中") : L("点击选中")) }
            if item.credential == false { return (L("此机器未登录"), .muted, L("需先登录")) }
            return (L("状态待确认"), .muted, L("点击选中"))
        }()
        let avatarTint: Color = {
            switch pill.1 {
            case .ok: Palette.ok
            case .accent: Palette.accent
            case .warn: Palette.warn
            case .neutral, .muted: .secondary
            }
        }()

        return SwitchSelectableCard(selected: selected, currentAccent: item.current && item.bound, dimmed: !item.canSwitch && !item.current) {
            guard !committing, item.key != selectedAccountKey else { return }
            userPickedAccount = true
            selectedAccountKey = item.key
            resetSwitchState()
            Task { await syncSelectionPreflight(forceInspect: false, forcePrepare: false) }
        } content: {
            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .top, spacing: 9) {
                    ZStack {
                        RoundedRectangle(cornerRadius: 7)
                            .fill(avatarTint.opacity(pill.1 == .neutral || pill.1 == .muted ? 0.08 : 0.14))
                        Text(initial.isEmpty ? "?" : initial)
                            .font(AppFont.secondary.weight(.bold))
                            .foregroundStyle(avatarTint)
                    }
                    .frame(width: 30, height: 30)

                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 6) {
                            Text(item.name)
                                .font(AppFont.secondary.weight(.semibold))
                                .lineLimit(1)
                            if !item.plan.isEmpty, !Format.subscription(item.plan).isEmpty {
                                SubscriptionBadge(plan: item.plan).frame(maxWidth: 96).fixedSize()
                            }
                            Spacer(minLength: 0)
                            if selected {
                                Image(systemName: "checkmark.circle.fill")
                                    .font(.system(size: 16))
                                    .foregroundStyle(Palette.accent)
                            }
                        }
                        if !item.email.isEmpty {
                            Text(item.email)
                                .font(AppFont.caption)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                                .truncationMode(.middle)
                                .help(item.email)
                        }
                    }
                }
                Divider().opacity(0.45)
                HStack(spacing: 6) {
                    SwitchPill(text: pill.0, tone: pill.1)
                    Spacer(minLength: 4)
                    Text(pill.2).font(AppFont.caption).foregroundStyle(.tertiary).lineLimit(1)
                }
            }
        }
    }

    @ViewBuilder
    private var preflightBox: some View {
        if !resumeSessions.isEmpty {
            preflightContainer(tone: .ok) {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 8) {
                        Image(systemName: "checkmark.circle.fill").foregroundStyle(Palette.ok)
                        Text(switchNotice ?? L("Antigravity 账户已切换，可直接复制下方命令恢复先前会话"))
                            .font(AppFont.secondary.weight(.medium))
                    }
                    ScrollView {
                        VStack(alignment: .leading, spacing: 6) {
                            ForEach(resumeSessions) { session in
                                HStack(spacing: 8) {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(session.command)
                                            .font(.system(size: DesignTokens.fontCaption, design: .monospaced))
                                            .textSelection(.enabled)
                                        if let cwd = session.cwd, !cwd.isEmpty {
                                            Text(cwd).font(AppFont.caption).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
                                        }
                                    }
                                    Spacer()
                                    Button(L("复制恢复命令")) {
                                        if Pasteboard.copy(session.command) { switchNotice = L("已复制恢复命令") }
                                    }.controlSize(.small)
                                }
                                .padding(7)
                                .background(Palette.detailCard.opacity(0.75), in: RoundedRectangle(cornerRadius: 6))
                            }
                        }
                    }
                    .frame(maxHeight: 110)
                }
            }
        } else if let pending = switchedPending {
            preflightContainer(tone: .warn) {
                HStack(alignment: .top, spacing: 8) {
                    Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(Palette.warn)
                    VStack(alignment: .leading, spacing: 3) {
                        if let switchNotice { Text(switchNotice).font(AppFont.secondary.weight(.medium)) }
                        if let switchError { Text(L(switchError)).font(AppFont.caption).foregroundStyle(Palette.danger).textSelection(.enabled) }
                    }
                    Spacer()
                    Button(L("重试读取")) { Task { await refreshAfterSwitch(pending) } }.disabled(committing)
                }
            }
        } else if let source = selectedSource, let item = selectedAccountItem {
            let machine = machineName(for: source)
            let fromName = activeAccountName(for: source) ?? L("当前登录")

            if item.current && item.bound && item.canDraft {
                preflightContainer(tone: .ok) {
                    HStack(alignment: .top, spacing: 8) {
                        Image(systemName: "checkmark.circle.fill").foregroundStyle(Palette.ok)
                        VStack(alignment: .leading, spacing: 2) {
                            Text("\(item.name) · \(machine)").font(AppFont.secondary.weight(.semibold))
                            Text(L("「{0}」正在「{1}」上使用中，请选择其他账户或切换其他机器。", item.name, machine))
                                .font(AppFont.caption).foregroundStyle(.secondary)
                        }
                    }
                }
            } else if !item.canSwitch {
                let reason = item.reason ?? item.draftReason ?? inspectError ?? targets.sourceErrors[source.id]
                let message = !item.bound
                    ? L("「{0}」在「{1}」上尚未完成关联，点击下方按钮完成后即可切换。", item.name, machine)
                    : item.credential == false
                        ? L("「{0}」在「{1}」上尚未登录，点击下方按钮登录后即可切换。", item.name, machine)
                        : L("「{0}」在「{1}」上的登录状态待确认，可点击重新检查或前往登录检查。", item.name, machine)
                preflightContainer(tone: (!item.bound || reason != nil) ? .warn : .neutral) {
                    HStack(alignment: .top, spacing: 8) {
                        Image(systemName: (!item.bound || reason != nil) ? "exclamationmark.triangle.fill" : "info.circle")
                            .foregroundStyle((!item.bound || reason != nil) ? Palette.warn : .secondary)
                        VStack(alignment: .leading, spacing: 2) {
                            Text("\(item.name) · \(machine)" + (item.current ? " · " + L("正在使用") : ""))
                                .font(AppFont.secondary.weight(.semibold))
                            Text(message).font(AppFont.caption).foregroundStyle(.secondary)
                            if let reason, !reason.isEmpty {
                                Text(L(reason)).font(AppFont.caption).foregroundStyle(Palette.danger).textSelection(.enabled)
                            }
                        }
                    }
                }
            } else if committing {
                preflightContainer(tone: .neutral) {
                    HStack(spacing: 8) {
                        ProgressView().controlSize(.small)
                        VStack(alignment: .leading, spacing: 2) {
                            Text("\(fromName) → \(item.name) · \(machine)").font(AppFont.secondary.weight(.semibold))
                            Text(L("正在切换…")).font(AppFont.caption).foregroundStyle(.secondary)
                        }
                    }
                }
            } else if inspecting || preparing {
                preflightContainer(tone: .neutral) {
                    HStack(spacing: 8) {
                        ProgressView().controlSize(.small)
                        VStack(alignment: .leading, spacing: 2) {
                            Text("\(fromName) → \(item.name) · \(machine)").font(AppFont.secondary.weight(.semibold))
                            Text(L("正在检查运行中进程…")).font(AppFont.caption).foregroundStyle(.secondary)
                        }
                    }
                }
            } else if let switchError {
                preflightContainer(tone: .warn) {
                    HStack(alignment: .top, spacing: 8) {
                        Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(Palette.warn)
                        VStack(alignment: .leading, spacing: 3) {
                            Text("\(fromName) → \(item.name) · \(machine)").font(AppFont.secondary.weight(.semibold))
                            Text(L(switchError)).font(AppFont.caption).foregroundStyle(Palette.danger).textSelection(.enabled)
                        }
                        Spacer()
                        Button(L("重新检查")) { Task { await syncSelectionPreflight(forceInspect: true, forcePrepare: true) } }
                    }
                }
            } else if let prepared {
                let tone: SwitchPillTone = (prepared.blocked || !prepared.fast) ? .warn : .ok
                preflightContainer(tone: tone) {
                    VStack(alignment: .leading, spacing: 8) {
                        HStack(alignment: .top, spacing: 8) {
                            Image(systemName: tone == .ok ? "checkmark.circle.fill" : "exclamationmark.triangle.fill")
                                .foregroundStyle(tone == .ok ? Palette.ok : Palette.warn)
                            VStack(alignment: .leading, spacing: 3) {
                                Text("\(fromName) → \(item.name) · \(machine)").font(AppFont.secondary.weight(.semibold))
                                if prepared.blocked {
                                    Text(L("暂时无法切换，请先处理受影响进程后再重新检查。"))
                                        .font(AppFont.caption).foregroundStyle(Palette.danger)
                                } else if prepared.fast {
                                    Text(provider == "antigravity"
                                         ? L("没有需要关闭的 Antigravity 进程，可立即原地切换。")
                                         : L("没有需要关闭的 Codex 或 ChatGPT 进程，可立即切换。"))
                                        .font(AppFont.caption).foregroundStyle(.secondary)
                                } else {
                                    Text(L("确认后将关闭 {0} 个进程及应用，已确认通过 API 启动的进程会保留，但仍存在误杀可能。切换后需手动重启应用。", prepared.processes.count))
                                        .font(AppFont.caption).foregroundStyle(.secondary)
                                }
                                if prepared.activeTurnCount > 0 {
                                    Text(L("检测到 {0} 个正在执行任务的 agy 会话，建议等待本轮完成后再切换。", prepared.activeTurnCount))
                                        .font(AppFont.caption).foregroundStyle(Palette.danger)
                                }
                                if prepared.fast && prepared.preservedCount > 0 {
                                    Text(L("将保留 {0} 个通过 API 启动的进程。", prepared.preservedCount))
                                        .font(AppFont.caption).foregroundStyle(.secondary)
                                }
                            }
                        }
                        if !prepared.processes.isEmpty {
                            Divider().opacity(0.45)
                            HStack(spacing: 8) {
                                Text(L("受影响进程：{0} 个", prepared.processes.count) + (prepared.preservedCount > 0 ? L(" · 保留 {0} 个 API 进程", prepared.preservedCount) : ""))
                                    .font(AppFont.caption.weight(.medium))
                                Spacer()
                                Button {
                                    withMotion(.expand) { showProcessDetails.toggle() }
                                } label: {
                                    HStack(spacing: 4) {
                                        Text(showProcessDetails ? L("收起详情") : L("详情"))
                                        Image(systemName: showProcessDetails ? "chevron.up" : "chevron.down")
                                            .font(.system(size: 10, weight: .semibold))
                                    }
                                    .font(AppFont.caption.weight(.medium))
                                }
                                .controlSize(.small)
                            }
                            if showProcessDetails {
                                Divider().opacity(0.35)
                                ScrollView {
                                    VStack(alignment: .leading, spacing: 6) {
                                        ForEach(prepared.processes) { proc in
                                            VStack(alignment: .leading, spacing: 2) {
                                                HStack(spacing: 6) {
                                                    Text("\(proc.name) · PID \(String(proc.pid))").font(AppFont.caption.weight(.medium))
                                                    if proc.activeTurn {
                                                        SwitchPill(text: L("执行中"), tone: .warn)
                                                    }
                                                    Spacer(minLength: 0)
                                                    if let cwd = proc.cwd, !cwd.isEmpty {
                                                        Text(cwd).font(.system(size: DesignTokens.fontCaption, design: .monospaced)).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
                                                    }
                                                }
                                                if let parent = proc.parentPid {
                                                    Text(L("父进程 PID {0}", parent)).font(AppFont.caption).foregroundStyle(.secondary)
                                                }
                                                if !proc.canClose {
                                                    Text(proc.blockingReason ?? L("无法确认归属，请手动关闭后重新检查"))
                                                        .font(AppFont.caption).foregroundStyle(Palette.danger)
                                                }
                                            }
                                        }
                                    }.frame(maxWidth: .infinity, alignment: .leading)
                                }.frame(maxHeight: 110)
                            }
                        }
                    }
                }
            } else {
                preflightContainer(tone: .neutral) {
                    HStack(spacing: 8) {
                        ProgressView().controlSize(.small)
                        Text(L("正在检查运行中进程…")).font(AppFont.caption).foregroundStyle(.secondary)
                    }
                }
            }
        } else {
            preflightContainer(tone: .neutral) {
                Text(selectedSource == nil ? L("请先在左侧选择运行机器。") : L("请在右侧选择要切换的账户。"))
                    .font(AppFont.caption).foregroundStyle(.secondary)
            }
        }
    }

    private func preflightContainer<Content: View>(tone: SwitchPillTone, @ViewBuilder content: () -> Content) -> some View {
        let bg: Color = {
            switch tone {
            case .ok: Palette.ok.opacity(0.09)
            case .warn: Palette.warn.opacity(0.10)
            case .accent: Palette.accent.opacity(0.09)
            case .neutral, .muted: Color.primary.opacity(0.04)
            }
        }()
        let border: Color = {
            switch tone {
            case .ok: Palette.ok.opacity(0.28)
            case .warn: Palette.warn.opacity(0.32)
            case .accent: Palette.accent.opacity(0.32)
            case .neutral, .muted: Palette.cardBorder.opacity(DesignTokens.cardBorderOpacity)
            }
        }()
        return content()
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(11)
            .background(bg, in: RoundedRectangle(cornerRadius: DesignTokens.radiusCard))
            .overlay { RoundedRectangle(cornerRadius: DesignTokens.radiusCard).strokeBorder(border, lineWidth: 1) }
    }

    private var footerBar: some View {
        HStack(spacing: 10) {
            if embeddedLogin != nil && embeddedBusy {
                Text(L("授权或账户操作进行中，请先完成当前步骤或点击「取消登录」"))
                    .font(AppFont.caption).foregroundStyle(.secondary)
            } else {
                Text(L("凭据保留在运行机器本地")).font(AppFont.caption).foregroundStyle(.tertiary)
            }
            Spacer()
            if embeddedLogin != nil {
                Button(L("完成")) { onClose(false) }
                    .keyboardShortcut(.cancelAction)
                    .disabled(embeddedBusy)
            } else {
                Button(resumeSessions.isEmpty ? L("取消") : L("完成")) { onClose(!resumeSessions.isEmpty) }
                    .keyboardShortcut(.cancelAction)
                    .disabled(isLocked)
                if resumeSessions.isEmpty, let source = selectedSource, let item = selectedAccountItem, !(item.current && item.bound && item.canDraft) {
                    if item.canSwitch {
                        let fast = prepared?.fast == true
                        let blocked = prepared?.blocked == true
                        Button {
                            Task { await commitSwitch() }
                        } label: {
                            Label(fast ? L("立即切换") : L("关闭并切换"), systemImage: "arrow.left.arrow.right")
                        }
                        .buttonStyle(.aieyesPrimary)
                        .keyboardShortcut(.defaultAction)
                        .disabled(committing || preparing || inspecting || prepared == nil || blocked || switchedPending != nil)
                    } else {
                        let label = !item.bound ? L("完成关联") : item.credential == false ? L("登录此账户") : L("检查 / 登录")
                        Button(label) {
                            embeddedLogin = EmbeddedLoginTarget(sourceID: source.id, accountID: item.accountID)
                        }
                        .buttonStyle(.aieyesPrimary)
                        .disabled(targets.checking.contains(source.id) && item.bound && item.credential != false)
                    }
                }
            }
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 12)
    }

    // MARK: - RPC Operations

    private func reload(forceInspect: Bool) async {
        revision += 1
        let rev = revision
        if forceInspect { inspections = [:] }
        resetSwitchState()
        resolveSelection()
        await targets.load(model, provider: provider, onSourceReconciled: { sourceID in
            guard rev == revision else { return }
            inspections.removeValue(forKey: sourceID)
            resolveSelection()
            if embeddedLogin == nil && !committing && selectedSourceID == sourceID {
                Task { await syncSelectionPreflight(forceInspect: true, forcePrepare: false) }
            }
        })
        guard rev == revision, !Task.isCancelled else { return }
        resolveSelection()
        if embeddedLogin == nil && !committing && !selectedSourceID.isEmpty {
            let alreadyReady = prepared != nil && prepared?.sourceID == selectedSourceID && prepared?.profileID == selectedAccountItem?.profileID
            if !alreadyReady && !preparing {
                await syncSelectionPreflight(forceInspect: inspections[selectedSourceID] == nil, forcePrepare: false)
            }
        }
    }

    private func inspectSource(_ sourceID: String, rev: Int, selRev: Int, force: Bool) async -> SwitchInspection? {
        if !force, let cached = inspections[sourceID] { return cached }
        inspecting = true
        inspectError = nil
        do {
            let loaded: SwitchInspection
            if provider == "antigravity" {
                let raw: AgyInspection = try await engine.call("agyAuth.profiles.inspect", params: ["sourceId": sourceID, "accountId": ""])
                loaded = SwitchInspection(
                    profiles: raw.profiles.map { SwitchProfile(id: $0.id, name: $0.name, email: $0.identity.email, plan: $0.identity.plan, identityKey: $0.identity.key, current: $0.current == true) },
                    apiSelectedName: nil,
                    activeError: raw.activeError
                )
            } else {
                let raw: CodexInspection = try await engine.call("codexAuth.inspect", params: ["sourceId": sourceID, "accountId": ""])
                loaded = SwitchInspection(
                    profiles: raw.profiles.map { SwitchProfile(id: $0.id, name: $0.name, email: $0.identity.email, plan: $0.identity.plan, identityKey: $0.identity.key, current: $0.current == true) },
                    apiSelectedName: raw.selected?.kind == "api" ? (raw.selected?.name ?? L("当前 API")) : nil,
                    activeError: nil
                )
            }
            guard rev == revision else { return nil }
            inspections[sourceID] = loaded
            if selRev == selectionGen {
                inspecting = false
                resolveSelection()
            }
            return loaded
        } catch {
            if rev == revision && selRev == selectionGen {
                inspecting = false
                inspectError = error.localizedDescription
            }
            return nil
        }
    }

    private func ensureManaged(_ source: AgentSource) async throws {
        if provider == "antigravity", source.agyHomeId == nil {
            let _: Acknowledgement = try await engine.call("agyAuth.enable", params: ["sourceId": source.id, "accountId": ""])
            let saved: Settings = try await engine.call("settings.get")
            model.acceptConfiguration(saved)
        } else if provider == "codex", source.codexHomeId == nil {
            let _: Acknowledgement = try await engine.call("codexAuth.enable", params: ["sourceId": source.id, "accountId": ""])
            let saved: Settings = try await engine.call("settings.get")
            model.acceptConfiguration(saved)
        }
    }

    private func syncSelectionPreflight(forceInspect: Bool, forcePrepare: Bool) async {
        guard embeddedLogin == nil, !committing, switchedPending == nil, resumeSessions.isEmpty else { return }
        let rev = revision
        selectionGen += 1
        let selRev = selectionGen
        guard let source = selectedSource else {
            inspecting = false; preparing = false; prepared = nil
            return
        }
        _ = await inspectSource(source.id, rev: rev, selRev: selRev, force: forceInspect)
        guard rev == revision, selRev == selectionGen, embeddedLogin == nil, !committing else { return }
        guard let item = selectedAccountItem, item.canSwitch, !item.profileID.isEmpty else {
            preparing = false; prepared = nil; switchError = nil
            return
        }
        if !forcePrepare, let existing = prepared, existing.sourceID == source.id, existing.profileID == item.profileID {
            return
        }
        preparing = true
        prepared = nil
        switchError = nil
        switchNotice = nil
        do {
            try await ensureManaged(source)
            guard rev == revision, selRev == selectionGen else { return }
            if provider == "antigravity" {
                let op: AgyOperation = try await engine.call("agyAuth.switch.prepare", params: ["sourceId": source.id, "accountId": item.accountID, "profileId": item.profileID])
                guard rev == revision, selRev == selectionGen else { return }
                prepared = SwitchPreparedState(
                    sourceID: source.id,
                    profileID: item.profileID,
                    accountID: item.accountID,
                    targetName: item.name,
                    operationID: op.operationId,
                    processes: (op.processes ?? []).map { SwitchProcessItem(pid: $0.pid, name: $0.name, canClose: $0.canClose, parentPid: $0.parentPid, blockingReason: $0.blockingReason, activeTurn: $0.activeTurn == true, cwd: $0.cwd) },
                    preservedCount: op.preservedProcesses?.count ?? 0
                )
            } else {
                let op: CodexOperation = try await engine.call("codexAuth.switch.prepare", params: ["sourceId": source.id, "accountId": item.accountID, "profileId": item.profileID])
                guard rev == revision, selRev == selectionGen else { return }
                prepared = SwitchPreparedState(
                    sourceID: source.id,
                    profileID: item.profileID,
                    accountID: item.accountID,
                    targetName: item.name,
                    operationID: op.operationId,
                    processes: (op.processes ?? []).map { SwitchProcessItem(pid: $0.pid, name: $0.name, canClose: $0.canClose, parentPid: $0.parentPid, blockingReason: $0.blockingReason, activeTurn: false, cwd: nil) },
                    preservedCount: op.preservedProcesses?.count ?? 0
                )
            }
            preparing = false
        } catch {
            guard rev == revision, selRev == selectionGen else { return }
            preparing = false
            prepared = nil
            switchError = error.localizedDescription
        }
    }

    private func commitSwitch() async {
        guard !committing, !preparing, let currentPrepared = prepared, !currentPrepared.blocked, selectedSource?.id == currentPrepared.sourceID else { return }
        let rev = revision
        committing = true
        switchError = nil
        switchNotice = nil
        do {
            var settingsPending = false
            var statusWarning: String?
            if provider == "antigravity" {
                let result: AgyOperation = try await engine.call("agyAuth.switch.commit", params: [
                    "sourceId": currentPrepared.sourceID,
                    "accountId": currentPrepared.accountID,
                    "operationId": currentPrepared.operationID,
                    "closeProcesses": true
                ])
                guard rev == revision else { return }
                guard result.status == "succeeded" else { throw ClientError.message(result.error ?? L("切换尚未完成，请重新检查")) }
                resumeSessions = result.resumeSessions ?? []
                settingsPending = result.accountId != nil
                statusWarning = result.statusWarning
            } else {
                let result: CodexOperation = try await engine.call("codexAuth.switch.commit", params: [
                    "sourceId": currentPrepared.sourceID,
                    "accountId": currentPrepared.accountID,
                    "operationId": currentPrepared.operationID,
                    "closeProcesses": true
                ])
                guard rev == revision else { return }
                guard result.status == "succeeded" else { throw ClientError.message(result.error ?? L("切换尚未完成，请重新检查")) }
                resumeSessions = []
                settingsPending = result.accountId != nil
                statusWarning = result.statusWarning
            }
            prepared = nil
            await refreshAfterSwitch(SwitchPendingVerify(
                sourceID: currentPrepared.sourceID,
                profileID: currentPrepared.profileID,
                accountID: currentPrepared.accountID,
                targetName: currentPrepared.targetName,
                settingsPending: settingsPending,
                warning: statusWarning,
                revision: rev
            ))
        } catch {
            guard rev == revision else { return }
            prepared = nil
            committing = false
            switchError = error.localizedDescription
        }
    }

    private func refreshAfterSwitch(_ pending: SwitchPendingVerify) async {
        var pending = pending
        switchedPending = pending
        committing = true
        switchError = nil
        do {
            if pending.settingsPending {
                let saved: Settings = try await engine.call("settings.get")
                model.acceptConfiguration(saved)
                pending.settingsPending = false
            }
            let loaded: SwitchInspection
            if provider == "antigravity" {
                let raw: AgyInspection = try await engine.call("agyAuth.profiles.inspect", params: ["sourceId": pending.sourceID, "accountId": ""])
                loaded = SwitchInspection(
                    profiles: raw.profiles.map { SwitchProfile(id: $0.id, name: $0.name, email: $0.identity.email, plan: $0.identity.plan, identityKey: $0.identity.key, current: $0.current == true) },
                    apiSelectedName: nil,
                    activeError: raw.activeError
                )
            } else {
                let raw: CodexInspection = try await engine.call("codexAuth.inspect", params: ["sourceId": pending.sourceID, "accountId": ""])
                loaded = SwitchInspection(
                    profiles: raw.profiles.map { SwitchProfile(id: $0.id, name: $0.name, email: $0.identity.email, plan: $0.identity.plan, identityKey: $0.identity.key, current: $0.current == true) },
                    apiSelectedName: raw.selected?.kind == "api" ? (raw.selected?.name ?? L("当前 API")) : nil,
                    activeError: nil
                )
            }
            guard pending.revision == revision else { return }
            inspections[pending.sourceID] = loaded
            let isCurrent = loaded.profiles.first { $0.id == pending.profileID }?.current == true
            let updated: Bool
            if provider == "antigravity" {
                updated = await model.refreshAgyAccountStatuses(sourceID: pending.sourceID, using: engine)
            } else {
                updated = await model.refreshCodexAccountStatuses(sourceID: pending.sourceID, using: engine)
            }
            guard pending.revision == revision else { return }
            if isCurrent {
                Task { await model.reload() }
                let msg = provider == "antigravity"
                    ? (resumeSessions.isEmpty
                       ? L("Antigravity 账户已切换")
                       : L("Antigravity 账户已切换，可直接复制下方命令恢复先前会话"))
                    : L("账户已切换，请按需重新打开 Codex 或 ChatGPT 并恢复会话")
                switchNotice = msg
                if !updated {
                    switchedPending = pending
                    switchError = L("账户已切换，设备状态刷新失败，请重试读取。")
                    committing = false
                } else if let warning = pending.warning, !warning.isEmpty {
                    switchedPending = nil
                    switchError = warning
                    committing = false
                } else if provider == "antigravity" && !resumeSessions.isEmpty {
                    switchedPending = nil
                    committing = false
                } else {
                    switchedPending = nil
                    committing = false
                    let machine = sources.first(where: { $0.id == pending.sourceID }).map(machineName(for:))
                    let label = [pending.targetName, machine].compactMap { $0 }.joined(separator: " · ")
                    model.showAccountNotice(label.isEmpty ? msg : label + "：" + msg)
                    if visible { onClose(true) }
                }
            } else {
                switchedPending = nil
                switchNotice = nil
                switchError = L("当前登录与目标账户不一致，请重新检查。")
                committing = false
            }
        } catch {
            guard pending.revision == revision else { return }
            switchedPending = pending
            switchNotice = L("切换已提交，当前账户待确认。")
            switchError = L("状态读取失败：") + L(error.localizedDescription)
            committing = false
        }
    }
}

extension AppModel {
    func canSwitchAccount(_ key: String) -> Bool {
        guard let account = settings.accounts.first(where: { $0.key == key && ["codex", "antigravity"].contains($0.provider) && $0.archived != true }) else { return false }
        return !accountMachineIDs(account.provider).isEmpty
    }
}
