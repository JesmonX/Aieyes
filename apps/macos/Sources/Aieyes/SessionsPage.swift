import SwiftUI

/// Detail page for sessions: what is running now and what ended recently.
/// Lifecycle metadata only — prompts, tool arguments and replies are never read or shown.
struct SessionsPage: View {
    let model: AppModel
    @StateObject private var status: SessionStripStore
    @AppStorage("detail.sessions.provider") private var provider = "all"
    /// One segment of all / waiting / working / recently ended.
    @AppStorage("detail.sessions.phase") private var phaseFilter = "all"
    @State private var focusMessage: String?
    @State private var focusGeneration = 0
    @State private var focusingID: String?
    @State private var hoveredSessionID: String?
    @Namespace private var chips
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    @MainActor init(model: AppModel) {
        self.model = model
        _status = StateObject(wrappedValue: SessionStripStore(model: model) { [weak model] in
            guard let model else { return false }
            return CommandLine.arguments.contains("--render") || (model.isWindowVisible("detail") && model.detailPage == "sessions")
        })
    }

    private static func rank(_ phase: SessionPhase) -> Int { phase == .needsInput ? 0 : phase == .unknown ? 2 : 1 }
    /// Waiting sessions lead; the rest keep a stable order within a turn so rows do not jump every second.
    private func running(_ visible: [LiveSession]) -> [LiveSession] {
        visible.filter { $0.phase.active || $0.phase == .unknown }.sorted { a, b in
            let (ra, rb) = (Self.rank(a.phase), Self.rank(b.phase))
            if ra != rb { return ra < rb }
            let (sa, sb) = (a.turnStartedAt ?? 0, b.turnStartedAt ?? 0)
            return sa != sb ? sa > sb : a.id < b.id
        }
    }
    private func ended(_ visible: [LiveSession]) -> [LiveSession] {
        visible.filter { !$0.phase.active && $0.phase != .unknown }.sorted { a, b in
            a.updatedAt != b.updatedAt ? a.updatedAt > b.updatedAt : a.id < b.id
        }
    }
    private func machineName(_ id: String) -> String {
        id == "local" ? L("本机") : model.settings.hosts.first(where: { $0.id == id })?.name ?? id
    }

    var body: some View {
        let _ = interfaceLanguage
        let sessions = status.snapshot.sessions.filter { $0.phase != .idle }
        let providers = Array(Set(sessions.map { CoreContract.agentProvider($0.provider) })).sorted()
        let selection = providers.count > 1 && providers.contains(provider) ? provider : "all"
        let matches: (String) -> Bool = { selection == "all" || CoreContract.sameAgent($0, selection) }
        let visible = sessions.filter { matches($0.provider) }
        let running = running(visible), ended = ended(visible)
        let waiting = running.filter { $0.phase == .needsInput }, working = running.filter { $0.phase != .needsInput }
        let filter = ["all", "needsInput", "working", "ended"].contains(phaseFilter) ? phaseFilter : "all"
        let sources = status.snapshot.sources.filter { matches($0.provider) }
        let failures = sources.filter { $0.state != "healthy" }
        var seen = Set<String>()
        let processSources = sources.filter { $0.processRunning != nil && seen.insert($0.machineId + ":" + $0.provider).inserted }
        ScrollView {
            VStack(alignment: .leading, spacing: DesignTokens.spaceSection) {
                if !sessions.isEmpty {
                    filterBar(filter: filter, counts: [visible.count, waiting.count, working.count, ended.count], providers: providers, selection: selection)
                }
                if let focusMessage {
                    Text(focusMessage).font(AppFont.secondary).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading).transition(.opacity)
                        .accessibilityIdentifier("session-focus-result")
                }
                if status.snapshot.readFailed {
                    Surface { Label(L("会话读取失败"), systemImage: "exclamationmark.triangle").foregroundStyle(Palette.warn) }
                }
                if !visible.isEmpty {
                    if filter != "ended" { list(L("当前会话"), filter == "needsInput" ? waiting : filter == "working" ? working : running, empty: filter == "needsInput" ? L("没有等待输入的会话") : L("当前没有会话")) }
                    if filter == "all" || filter == "ended" { list(L("最近结束"), ended, empty: L("暂无最近结束的会话")) }
                } else if !status.snapshot.readFailed && failures.isEmpty && processSources.isEmpty {
                    Surface {
                        EmptyState(icon: "terminal", title: L("暂无会话动态"), message: L("在终端或 IDE 中启动 Agent 后，会话会显示在这里"),
                                   actionTitle: model.settings.sources.isEmpty ? L("接入账户") : nil,
                                   action: { model.openSettings(.init(category: "integrations")) })
                    }
                }
                if !processSources.isEmpty {
                    Surface(title: L("IDE 运行状态")) {
                        ForEach(processSources) { source in
                            HStack(spacing: 10) {
                                Image(systemName: "desktopcomputer").foregroundStyle(.secondary).frame(width: 22)
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(Format.provider(source.provider) + " · " + machineName(source.machineId))
                                    Text(L("对话已加密，仅显示 IDE 运行状态，无法统计会话数量")).font(AppFont.secondary).foregroundStyle(.secondary)
                                }
                                Spacer()
                                Text(source.processRunning == true ? L("IDE 正在运行") : L("IDE 未运行")).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
                if !failures.isEmpty {
                    Surface(title: L("{0} 个来源异常", failures.count)) {
                        ForEach(failures) { source in
                            Label(Format.provider(source.provider) + " · " + machineName(source.machineId) + ": " + L(source.message), systemImage: "exclamationmark.triangle")
                                .font(AppFont.secondary).foregroundStyle(Palette.warn).frame(maxWidth: .infinity, alignment: .leading).textSelection(.enabled)
                        }
                    }
                }
            }
            .padding(DesignTokens.contentPadding).background(OverlayScrollStyle()).background(ScrollMemory(key: "detail.sessions"))
        }
        .accessibilityIdentifier("sessions-overview")
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background { ZStack { Rectangle().fill(.ultraThinMaterial); Color(nsColor: .windowBackgroundColor).opacity(0.5) } }
        .font(AppFont.body).aieyesAccent()
    }

    /// The phase counts are the filter: one segment each for all, waiting, working and recently ended.
    /// The Agent choice is a menu on the right.
    private func filterBar(filter: String, counts: [Int], providers: [String], selection: String) -> some View {
        let segments = HStack(spacing: 4) {
            ForEach(Array(zip(["all", "needsInput", "working", "ended"], [L("全部"), L("等待输入"), L("进行中"), L("最近结束")]).enumerated()), id: \.offset) { index, segment in
                Button { phaseFilter = segment.0 } label: {
                    HStack(spacing: 6) {
                        Text(segment.1)
                        // The waiting count is the one that asks for action.
                        Text("\(counts[index])").monospacedDigit()
                            .foregroundStyle(segment.0 == "needsInput" && counts[index] > 0 ? Palette.warn : Color.secondary)
                    }
                }.buttonStyle(.chip(selected: filter == segment.0, in: chips, font: AppFont.body)).id(segment.0)
                    .accessibilityLabel(segment.1 + " " + String(counts[index]))
            }
        }.motion(.spring, value: filter)
        let agents = Picker("Agent", selection: Binding(get: { selection }, set: { provider = $0 })) {
            Text(L("全部 Agent")).tag("all")
            ForEach(providers, id: \.self) { Text(Format.provider($0)).tag($0) }
        }.labelsHidden().fixedSize()
        // One row, so the sliding selection has a single matched source; narrow windows scroll the segments.
        return HStack(spacing: 12) {
            EdgeFadingScroller(selection: filter) { segments }
            if providers.count > 1 { agents }
        }
    }

    private func list(_ title: String, _ sessions: [LiveSession], empty: String) -> some View {
        Surface(title: title, spacing: 0) {
            if sessions.isEmpty { Text(empty).font(AppFont.secondary).foregroundStyle(.secondary).padding(.top, DesignTokens.spaceCardContent) }
            ForEach(Array(sessions.enumerated()), id: \.element.id) { index, session in
                if index > 0 { Divider().opacity(0.5) }
                row(session)
            }
        }
    }

    private func row(_ session: LiveSession) -> some View {
        HStack(alignment: .center, spacing: 12) {
            ActivityIndicator(phase: session.phase)
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(session.displayName).font(AppFont.section).lineLimit(1).truncationMode(session.title == nil ? .middle : .tail)
                        .help(session.displayHelp)
                    Label(session.displayMachine, systemImage: session.machineId == "local" ? "desktopcomputer" : "server.rack")
                        .lineLimit(1).truncationMode(.middle).stateLabel(Palette.accent).layoutPriority(1)
                        .help(session.displayMachine)
                }
                Text([Format.provider(session.provider), session.title != nil ? session.project : nil, session.shortIdentity.map { "#" + $0 }].compactMap { $0 }.joined(separator: " · ")).font(AppFont.secondary).foregroundStyle(.secondary).lineLimit(1).help(session.nativeSession ?? "")
                SessionUsageLine(session: session, showsDetailsButton: true)
            }
            Spacer(minLength: 12)
            VStack(alignment: .trailing, spacing: 3) {
                Text(session.phase.label).foregroundStyle(.primary)
                SurfaceTimeline(interval: session.phase == .needsInput || session.turnEndedAt == nil && session.phase.active ? 1 : 60) { context in
                    Text(timing(session, now: context.date)).font(AppFont.secondary)
                        .foregroundStyle(session.phase == .needsInput ? Palette.warn : Color.secondary)
                        .monospacedDigit().lineLimit(1)
                }
            }
            // SSH sessions are information only: no local window owns them.
            if session.focusable {
                Button { focus(session) } label: {
                    Label(session.threadURL == nil ? L("切换到终端") : L("打开此会话"), systemImage: "arrow.up.forward.app")
                        .labelStyle(.titleAndIcon).font(AppFont.caption).fixedSize()
                }
                .buttonStyle(.borderless).help(session.focusHelp).accessibilityLabel(session.focusHelp)
                .disabled(focusingID == session.id)
            } else if session.machineId != "local" {
                Text(L("SSH · 仅监控")).font(AppFont.caption).foregroundStyle(.secondary)
                    .padding(.horizontal, DesignTokens.spaceControl).padding(.vertical, 3)
                    .background(Color.secondary.opacity(DesignTokens.controlTintOpacity), in: Capsule())
                    .fixedSize()
            }
        }
        .padding(.vertical, 10).contentShape(Rectangle())
        .background {
            if session.focusable && hoveredSessionID == session.id {
                RoundedRectangle(cornerRadius: DesignTokens.radiusControl)
                    .fill(Color.primary.opacity(DesignTokens.controlHoverOpacity))
                    .padding(.horizontal, -DesignTokens.spaceControl)
            }
        }
        .onHover { inside in
            if inside && session.focusable { hoveredSessionID = session.id }
            else if hoveredSessionID == session.id { hoveredSessionID = nil }
        }
    }

    /// "Turn 3m12s", or the last update time when no turn timing is known.
    private func timing(_ session: LiveSession, now: Date) -> String {
        if let waiting = session.waitingText(at: now) { return waiting }
        let updated = session.updatedAt.formatted(Date.FormatStyle(date: .omitted, time: .shortened).locale(AieyesLocale.locale))
        guard let elapsed = session.turnElapsed(at: now) else { return L("最后更新 ") + updated }
        let turn = L("本轮 {0}", LiveSession.elapsedText(elapsed))
        return session.phase.active ? turn : turn + " · " + updated
    }

    private func focus(_ session: LiveSession) {
        guard focusingID == nil else { return }
        focusingID = session.id
        focusGeneration += 1
        let generation = focusGeneration
        Task { @MainActor in
            let outcome = await SessionFocus.focus(session, engine: SessionFocus.engine)
            focusingID = nil
            guard generation == focusGeneration else { return }
            withMotion(.expand) { focusMessage = SessionFocus.message(outcome) }
            try? await Task.sleep(for: .seconds(5))
            if generation == focusGeneration { withMotion(.expand) { focusMessage = nil } }
        }
    }
}
