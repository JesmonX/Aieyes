import Foundation
import SwiftUI
import Combine

// Only lifecycle metadata is retained; prompts and tool arguments are never displayed.
enum SessionPhase: String {
    var label: String { L(rawValue) }
    case idle = "空闲", working = "进行中", thinking = "思考中", tool = "执行工具", complete = "已完成", interrupted = "已中断", unknown = "状态待确认", needsInput = "等待输入", failed = "执行失败"
    var active: Bool { self == .working || self == .thinking || self == .tool || self == .needsInput }
    var color: Color {
        switch self { case .idle: return .secondary; case .working: return Palette.accent; case .thinking: return Palette.accent; case .tool: return Palette.accent; case .complete: return Palette.ok; case .interrupted: return .secondary; case .needsInput: return Palette.warn; case .failed: return Palette.danger; case .unknown: return .secondary }
    }
    var symbol: String {
        switch self { case .idle: return "circle.dotted"; case .working: return "waveform"; case .thinking: return "sparkles"; case .tool: return "gearshape.2"; case .complete: return "checkmark"; case .interrupted: return "pause.fill"; case .needsInput: return "hand.raised.fill"; case .failed: return "exclamationmark.triangle"; case .unknown: return "questionmark" }
    }
}
struct LiveSession: Identifiable, Decodable, Equatable {
    var provider = "codex", machine = L("本机"), machineId = "local", sourceId = "", turnId = ""
    var id: String, source: String, phase: SessionPhase, updatedAt: Date
    /// Working directory path; turn bounds are Unix milliseconds. All optional for older cores.
    var workspace: String? = nil, title: String? = nil, turnStartedAt: Double? = nil, turnEndedAt: Double? = nil
    var usage: SessionUsage? = nil
    /// Local agent process; absent for SSH sessions, which never focus a local window.
    var pid: Int32? = nil, processStart: Double? = nil
    var nativeSession: String? = nil, client: String? = nil, subagentCount: Int? = nil
    var inputStateKey: String? = nil
    var quotaAccountKey: String? = nil
    /// What a waiting session waits for: `approval`, `elicitation`, `question`, `notification`; nil when unknown.
    var inputKind: String? = nil
    init(id: String, source: String, phase: SessionPhase, updatedAt: Date) {
        self.id = id; self.source = source; self.phase = phase; self.updatedAt = updatedAt
    }
    enum CodingKeys: String, CodingKey { case id, source, phase, updatedAt, provider, machine, machineId, sourceId, turnId, workspace, title, turnStartedAt, turnEndedAt, usage, pid, processStart, nativeSession, client, subagentCount, inputStateKey, inputKind, quotaAccountKey }
    init(from decoder: Decoder) throws {
        let row = try decoder.container(keyedBy: CodingKeys.self)
        id = try row.decode(String.self, forKey: .id)
        source = try row.decode(String.self, forKey: .source)
        provider = try row.decodeIfPresent(String.self, forKey: .provider) ?? "codex"
        machine = try row.decodeIfPresent(String.self, forKey: .machine) ?? L("本机")
        machineId = try row.decodeIfPresent(String.self, forKey: .machineId) ?? "local"
        sourceId = try row.decodeIfPresent(String.self, forKey: .sourceId) ?? ""
        turnId = try row.decodeIfPresent(String.self, forKey: .turnId) ?? ""
        let key = try row.decode(String.self, forKey: .phase)
        phase = ["working": .working, "thinking": .thinking, "tool": .tool, "complete": .complete, "interrupted": .interrupted, "unknown": .unknown, "needsInput": .needsInput, "failed": .failed][key] ?? .unknown
        updatedAt = Date(timeIntervalSince1970: try row.decode(Double.self, forKey: .updatedAt))
        workspace = try row.decodeIfPresent(String.self, forKey: .workspace).flatMap { $0.isEmpty ? nil : $0 }
        title = (try? row.decodeIfPresent(String.self, forKey: .title)).flatMap {
            let trimmed = $0.trimmingCharacters(in: .whitespacesAndNewlines)
            return trimmed.isEmpty ? nil : trimmed
        }
        turnStartedAt = try row.decodeIfPresent(Double.self, forKey: .turnStartedAt).flatMap { $0 > 0 ? $0 : nil }
        turnEndedAt = try row.decodeIfPresent(Double.self, forKey: .turnEndedAt).flatMap { $0 > 0 ? $0 : nil }
        usage = try? row.decodeIfPresent(SessionUsage.self, forKey: .usage)
        pid = machineId == "local" ? try row.decodeIfPresent(Int32.self, forKey: .pid) : nil
        processStart = try row.decodeIfPresent(Double.self, forKey: .processStart)
        nativeSession = try row.decodeIfPresent(String.self, forKey: .nativeSession)
        client = try row.decodeIfPresent(String.self, forKey: .client)
        subagentCount = try row.decodeIfPresent(Int.self, forKey: .subagentCount)
        inputStateKey = try row.decodeIfPresent(String.self, forKey: .inputStateKey)
        quotaAccountKey = try row.decodeIfPresent(String.self, forKey: .quotaAccountKey)
        inputKind = (try? row.decodeIfPresent(String.self, forKey: .inputKind)).flatMap { $0.isEmpty ? nil : $0 }
    }
    var displayMachine: String { machineId == "local" ? L("本机") : machine }
    var focusable: Bool { machineId == "local" && ((pid ?? 0) > 0 || threadURL != nil) }
    var threadURL: URL? {
        guard machineId == "local", let nativeSession, UUID(uuidString: nativeSession) != nil,
              provider == "chatgpt-work" || provider == "codex" && ["codex_desktop", "codex_work_desktop"].contains(client ?? "") else { return nil }
        return URL(string: "codex://threads/" + nativeSession)
    }
    var shortIdentity: String? { nativeSession.flatMap { $0.isEmpty ? nil : String($0.suffix(8)) } }
    var focusHelp: String { threadURL != nil ? L("打开此会话") : L("切换到会话所在的终端或 IDE") }
    /// "Session 1.2M · Turn 8.4K · 42 tok/s"; unknown parts are omitted, never shown as zero.
    var usageText: String? {
        guard let usage else { return nil }
        let parts = [L("会话 {0}", Format.compact(usage.sessionTokens)), usage.turnTokens.map { L("本轮 {0} Token", Format.compact($0)) },
                     usage.outputTokensPerSecond.flatMap(SessionUsage.rateText)
                        ?? usage.measuredOutputTokensPerSecond.flatMap(SessionUsage.rateText).map { L("部分 {0}", $0) }].compactMap { $0 }
        return parts.joined(separator: " · ")
    }
    var usageHelp: String {
        guard let usage else { return L("尚未读取到此会话的 Token 记录；不同 Agent 的记录能力和写入时间可能不同") }
        var lines = [L("会话累计 {0} Token", SessionUsage.exact(usage.sessionTokens))]
        if let components = usage.session { lines.append(components.text) }
        if let total = usage.turnTokens {
            lines.append(L("本轮累计 {0} Token", SessionUsage.exact(total)))
            if let components = usage.turn { lines.append(components.text) }
        }
        if let count = subagentCount, count > 0 { lines.append(L("含 {0} 个子 Agent；本轮包含子 Agent 在此轮期间的用量", count)) }
        lines.append(L("输出 Token ÷ 模型请求耗时（含首字等待，不含工具执行和用户等待）"))
        if usage.measuredOutputTokensPerSecond != nil, let timed = usage.timedOutputTokens, let total = usage.turnOutputTokens, total > 0 {
            lines.append(L("部分测速：覆盖本轮 {0}% 的输出 Token；其余输出缺少完整的请求计时", SessionUsage.exact(min(100, timed / total * 100))))
        } else if usage.outputTokensPerSecond == nil {
            lines.append(L("此轮尚无完整的请求计时，暂不显示整轮速度"))
        }
        if let at = usage.updatedAtMs { lines.append(L("用量记录时间：{0}", Format.date(at / 1000))) }
        return lines.joined(separator: "\n")
    }
    /// Last path component of the working directory, shown as the project name.
    var project: String? { workspace.map { URL(fileURLWithPath: $0).lastPathComponent }.flatMap { $0.isEmpty || $0 == "/" ? nil : $0 } }
    /// Available session title, falling back to the project folder name and then the provider name.
    var displayName: String { title ?? project ?? Format.provider(provider) }
    /// Tooltip combining the full session title and working directory path when available.
    var displayHelp: String { [title, workspace].compactMap { $0 }.joined(separator: "\n") }
    /// Waiting starts at the phase transition, independently of the current turn's duration.
    func waitingText(at now: Date) -> String? {
        guard phase == .needsInput, updatedAt.timeIntervalSince1970.isFinite, updatedAt.timeIntervalSince1970 > 0 else { return nil }
        return L("已等待 {0}", Format.waited(max(0, now.timeIntervalSince(updatedAt))))
    }
    /// Elapsed time of the current turn, including tool and user waits; frozen once the turn ends.
    /// Unknown sessions show none, since their turn may have ended unobserved.
    func turnElapsed(at now: Date) -> TimeInterval? {
        guard phase != .unknown, let start = turnStartedAt else { return nil }
        let end = turnEndedAt ?? (phase.active ? now.timeIntervalSince1970 * 1000 : nil)
        guard let end, end >= start else { return nil }
        return (end - start) / 1000
    }
    static func elapsedText(_ seconds: TimeInterval) -> String {
        let total = Int(seconds.rounded(.down))
        if total < 3600 { return "\(total / 60)m" + String(format: "%02ds", total % 60) }
        return "\(total / 3600)h" + String(format: "%02dm", total % 3600 / 60)
    }
}
struct SessionUsage: Decodable, Equatable {
    var sessionTokens: Double = 0
    var turnTokens: Double?, turnOutputTokens: Double?, outputTokensPerSecond: Double?
    var measuredOutputTokensPerSecond: Double?, timedOutputTokens: Double?, timedRequests: Int?, untimedRequests: Int?
    var session: SessionTokenBreakdown?, turn: SessionTokenBreakdown?, updatedAtMs: Double?
    static func rateText(_ value: Double) -> String? { value > 0 && value.isFinite ? (value < 1 ? "<1 tok/s" : String(format: "%.0f tok/s", value)) : nil }
    static func exact(_ value: Double) -> String { value.formatted(.number.precision(.fractionLength(0)).locale(AieyesLocale.locale)) }
}
struct SessionTokenBreakdown: Decodable, Equatable {
    var input: Double, output: Double, cacheRead: Double, cacheWrite: Double
    var text: String { L("输入 {0} · 输出 {1} · 缓存读取 {2} · 缓存写入 {3}", SessionUsage.exact(input), SessionUsage.exact(output), SessionUsage.exact(cacheRead), SessionUsage.exact(cacheWrite)) }
}
struct SessionUsageLine: View {
    var session: LiveSession
    // Compact session strips already wrap the entire row in a focus button.
    var showsDetailsButton = false
    @State private var showingDetails = false

    var body: some View {
        HStack(spacing: 3) {
            Text(session.usageText ?? L("Token 暂未记录")).font(AppFont.secondary).foregroundStyle(.secondary)
                .monospacedDigit().lineLimit(2).fixedSize(horizontal: false, vertical: true).help(session.usageHelp)
            if showsDetailsButton {
                Button { showingDetails.toggle() } label: {
                    Image(systemName: "info.circle").font(AppFont.secondary)
                        .frame(width: DesignTokens.hitTarget, height: DesignTokens.hitTarget)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.borderless)
                .accessibilityLabel(L("用量详情")).help(L("用量详情"))
                .popover(isPresented: $showingDetails) {
                    Text(session.usageHelp).font(AppFont.secondary).monospacedDigit()
                        .textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                        .frame(width: 320, alignment: .leading).padding(DesignTokens.spaceCard)
                }
            }
        }
    }
}
struct SessionSnapshot: Decodable { var sessions: [LiveSession]; var unavailable: Bool; var pet: PetState? = nil; var digimon: DigimonStatus? = nil; var summary: String? = nil; var phase: String? = nil; var sources: [SessionSourceHealth]? = nil }
struct SessionSourceHealth: Decodable, Identifiable, Equatable {
    var sourceId: String, provider: String, machineId: String, state: String
    var error: String?
    var hooks: String?
    var processRunning: Bool? = nil
    var id: String { machineId + ":" + sourceId }
    var message: String { error ?? (state == "connecting" ? L("正在连接…") : L("状态暂不可用")) }
}
struct SessionHookStatus: Decodable {
    var sourceId: String, provider: String, machineId: String, configPath: String, state: String
    var error: String?
    var label: String { ["installed":L("已接入"), "missing":L("等待监测安装"), "disabled":L("已停用"), "error":L("接入失败")][state] ?? state }
}

struct ActivityIndicator: View {
    var phase: SessionPhase?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.surfaceActive) private var surfaceActive
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        Image(systemName: phase?.symbol ?? "circle.dotted")
            .font(.system(size: DesignTokens.iconSize, weight: DesignTokens.weightStrong))
            .foregroundStyle(phase?.color ?? .secondary)
            .symbolEffect(.pulse, options: .repeating, isActive: phase?.active == true && !reduceMotion && surfaceActive)
            .frame(width: 22, height: 22)
            .background((phase?.color ?? .secondary).opacity(DesignTokens.controlTintOpacity), in: Circle())
            .accessibilityLabel(phase?.label ?? L("无活跃会话"))
    }
}
// AppKit exposes the same system pulse effect without SwiftUI's per-frame body updates.
struct MenuActivityIndicator: NSViewRepresentable {
    var phase: SessionPhase?
    var enabled = true
    @Environment(\.accessibilityReduceMotion) private var reduced
    @Environment(\.surfaceActive) private var active
    func makeNSView(context: Context) -> MenuActivityImage { MenuActivityImage() }
    func updateNSView(_ view: MenuActivityImage, context: Context) { view.configure(phase: phase, playing: enabled && active && !reduced) }
    static func dismantleNSView(_ view: MenuActivityImage, coordinator: ()) { view.stop() }
}
final class MenuActivityImage: NSView {
    private let icon = NSImageView()
    private var phase: SessionPhase?
    private var accessibilityText: String?
    private var initialized = false, requested = false, playing = false
    private var visibility: AnyCancellable?
    private(set) var animationStarts = 0
    override init(frame: NSRect) {
        super.init(frame: frame)
        wantsLayer = true; layer?.cornerRadius = 11
        icon.imageScaling = .scaleNone; icon.symbolConfiguration = .init(pointSize: 14, weight: .semibold)
        addSubview(icon)
    }
    convenience init() { self.init(frame: NSRect(x: 0, y: 0, width: 22, height: 22)) }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
    override func layout() { super.layout(); icon.frame = bounds }
    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow(); visibility = nil
        if let window { visibility = NotificationCenter.default.publisher(for: NSWindow.didChangeOcclusionStateNotification, object: window).sink { [weak self] _ in self?.sync() } }
        sync()
    }
    override func viewDidChangeEffectiveAppearance() { super.viewDidChangeEffectiveAppearance(); colors() }
    func configure(phase: SessionPhase?, playing: Bool) {
        if !initialized || self.phase != phase {
            self.phase = phase; initialized = true
            icon.image = NSImage(systemSymbolName: phase?.symbol ?? "circle.dotted", accessibilityDescription: phase?.label ?? L("无活跃会话"))
            colors()
        }
        requested = playing && phase?.active == true; sync()
        let label = phase?.label ?? L("无活跃会话")
        if accessibilityText != label {
            accessibilityText = label
            setAccessibilityElement(true); setAccessibilityRole(.image); setAccessibilityLabel(label)
        }
    }
    private func colors() {
        let color = NSColor(phase?.color ?? .secondary)
        icon.contentTintColor = color; layer?.backgroundColor = color.withAlphaComponent(0.12).cgColor
    }
    private func sync() {
        let next = requested && window?.isVisible == true && window?.occlusionState.contains(.visible) == true
        guard next != playing else { return }; playing = next
        if next { icon.addSymbolEffect(.pulse, options: .repeating); animationStarts += 1 }
        else { icon.removeAllSymbolEffects(animated: false) }
    }
    func stop() { requested = false; sync() }
}
struct MenuStatusSnapshot: Equatable {
    var phase: SessionPhase?, text = "", animationEnabled = true
    var ring: MenuRingSnapshot?
}
struct SessionStripSnapshot: Equatable {
    var sessions: [LiveSession] = []
    var sources: [SessionSourceHealth] = []
    var unavailable = false
    var requestFailed = false
    /// Source issues already have their own messages. A failed request may still carry cached rows.
    var readFailed: Bool { requestFailed || (unavailable && sources.allSatisfy { $0.state == "healthy" }) }
}
@MainActor final class SessionStripStore: ObservableObject {
    @Published private(set) var snapshot: SessionStripSnapshot
    private var subscriptions = Set<AnyCancellable>()
    private var pending = false
    private let isActive: (@MainActor () -> Bool)?
    init(model: AppModel, isActive: (@MainActor () -> Bool)? = nil) {
        self.isActive = isActive
        snapshot = SessionStripSnapshot(sessions: model.sessions, sources: model.sessionSources,
                                        unavailable: model.sessionsUnavailable, requestFailed: model.live.requestFailed)
        let schedule: @MainActor () -> Void = { [weak self, weak model] in
            guard let self, let model, !self.pending else { return }
            self.pending = true
            DispatchQueue.main.async { [weak self, weak model] in
                guard let self, let model else { return }
                self.pending = false
                if let isActive = self.isActive, !isActive() { return }
                let next = SessionStripSnapshot(sessions: model.sessions, sources: model.sessionSources,
                                                unavailable: model.sessionsUnavailable, requestFailed: model.live.requestFailed)
                if self.snapshot != next { self.snapshot = next }
            }
        }
        model.live.objectWillChange.sink { _ in schedule() }.store(in: &subscriptions)
        if isActive != nil {
            model.objectWillChange.sink { _ in schedule() }.store(in: &subscriptions)
        }
    }
}
@MainActor final class MenuStatusStore: ObservableObject {
    @Published private(set) var snapshot = MenuStatusSnapshot()
    private var subscriptions = Set<AnyCancellable>()
    private var pending = false
    private func refresh(_ model: AppModel) {
        let value = MenuStatusSnapshot(phase: model.sessionPhase, text: model.menuText, animationEnabled: !model.installingUpdate,
            ring: MenuRingSnapshot.make(settings: model.settings, quotas: model.menuDashboard.quotas))
        if snapshot != value { snapshot = value }
    }
    private func schedule(_ model: AppModel) {
        guard !pending else { return }; pending = true
        DispatchQueue.main.async { [weak self, weak model] in
            guard let self, let model else { return }; self.pending = false; self.refresh(model)
        }
    }
    init(model: AppModel) {
        model.objectWillChange.sink { [weak self, weak model] _ in if let model { self?.schedule(model) } }.store(in: &subscriptions)
        model.live.objectWillChange.sink { [weak self, weak model] _ in if let model { self?.schedule(model) } }.store(in: &subscriptions)
        // Relative reset times beside the ring keep counting down between model updates.
        Timer.publish(every: 30, on: .main, in: .common).autoconnect().sink { [weak self, weak model] _ in if let model { self?.schedule(model) } }.store(in: &subscriptions)
        refresh(model)
    }
}
// Retained controls keep their local state, while hidden surfaces defer model publications.
@MainActor private final class ActiveObjectObservation<Target: ObservableObject>: ObservableObject {
    var active = true
    private weak var target: Target?
    private var subscription: AnyCancellable?
    init(_ target: Target) {
        attach(target)
    }
    func attach(_ next: Target) {
        guard target !== next else { return }
        target = next
        subscription = next.objectWillChange.sink { [weak self] _ in
            guard let self, self.active else { return }
            self.objectWillChange.send()
        }
    }
}
@MainActor @propertyWrapper struct SurfaceObserved<Target: ObservableObject>: DynamicProperty {
    let wrappedValue: Target
    @StateObject private var observation: ActiveObjectObservation<Target>
    @Environment(\.surfaceActive) private var active
    init(wrappedValue: Target) {
        self.wrappedValue = wrappedValue
        _observation = StateObject(wrappedValue: ActiveObjectObservation(wrappedValue))
    }
    nonisolated mutating func update() {
        MainActor.assumeIsolated {
            observation.attach(wrappedValue)
            observation.active = active
        }
    }
    var projectedValue: ObservedObject<Target>.Wrapper { ObservedObject(wrappedValue: wrappedValue).projectedValue }
}
@MainActor @propertyWrapper struct SurfaceModel: DynamicProperty {
    let wrappedValue: AppModel
    @StateObject private var observation: ActiveObjectObservation<AppModel>
    @Environment(\.surfaceActive) private var active
    init(wrappedValue: AppModel) { self.wrappedValue = wrappedValue; _observation = StateObject(wrappedValue: ActiveObjectObservation(wrappedValue)) }
    nonisolated mutating func update() {
        MainActor.assumeIsolated {
            observation.attach(wrappedValue)
            observation.active = active
        }
    }
    var projectedValue: ObservedObject<AppModel>.Wrapper { ObservedObject(wrappedValue: wrappedValue).projectedValue }

}
struct WindowNavigationSnapshot: Equatable {
    var page: String, category: String, section: String, requested: String?, windows: Set<String>
}
@MainActor final class WindowNavigationStore: ObservableObject {
    @Published private(set) var snapshot: WindowNavigationSnapshot
    private var subscription: AnyCancellable?
    private var pending = false
    private static func value(_ model: AppModel) -> WindowNavigationSnapshot {
        WindowNavigationSnapshot(page: model.detailPage, category: model.settingsTab, section: model.generalPage, requested: model.requestedDetailPage, windows: model.visibleWindows)
    }
    init(model: AppModel) {
        snapshot = Self.value(model)
        subscription = model.objectWillChange.sink { [weak self, weak model] _ in
            guard let self, !self.pending else { return }; self.pending = true
            DispatchQueue.main.async { [weak self, weak model] in
                guard let self, let model else { return }; self.pending = false
                let next = Self.value(model); if self.snapshot != next { self.snapshot = next }
            }
        }
    }
}
// Retain pages and their state, but do not invalidate hidden surfaces on every model publication.
@MainActor private struct SurfaceSnapshot: Equatable {
    let dashboard: Dashboard?
    let settings: Settings, hosts: [HostResult], options: [String]
    let filters: DashboardFilterPreference
    let installingUpdate: Bool, settingsLoaded: Bool, ready: Bool, panelHeight: CGFloat
    init(_ model: AppModel, compact: Bool, page: String) {
        dashboard = compact ? model.panelDashboard : page == "servers" ? nil : page == "analysis" ? model.dashboard : model.overviewDashboard
        settings = model.settings; hosts = compact || page == "servers" ? model.hosts : []
        options = !compact && page == "analysis" ? model.modelOptions : []
        filters = model.filters(for: compact ? "panel" : page == "analysis" ? "analysis" : "overview")
        ready = (compact ? model.panelDashboard : page == "analysis" ? model.dashboard : model.overviewDashboard).generatedAt > 0
        installingUpdate = model.installingUpdate; settingsLoaded = model.settingsLoaded; panelHeight = compact ? model.panelHeight : 0
    }
}
@MainActor final class SurfaceObservation: ObservableObject {
    private var subscription: AnyCancellable?
    private var pending = false
    init(model: AppModel, compact: Bool, page: String) {
        var wasActive = model.isWindowVisible(compact ? "panel" : "detail") && (compact || model.detailPage == page)
        var previous = SurfaceSnapshot(model, compact: compact, page: page)
        subscription = model.objectWillChange.sink { [weak self, weak model] _ in
            guard let self, !self.pending else { return }; self.pending = true
            DispatchQueue.main.async { [weak self, weak model] in
                guard let self, let model else { return }; self.pending = false
                let active = model.isWindowVisible(compact ? "panel" : "detail") && (compact || model.detailPage == page)
                let transitioned = wasActive != active; wasActive = active
                if active || transitioned {
                    let next = SurfaceSnapshot(model, compact: compact, page: page)
                    // Query progress/errors are observed by RefreshIndicator itself.
                    // Editor drafts and other surfaces must not invalidate the page.
                    if transitioned || next != previous { previous = next; self.objectWillChange.send() }
                }
            }
        }
    }
}
struct MenuActivityLabel: View {
    @ObservedObject private var status: MenuStatusStore
    init(model: AppModel) { status = model.menuStatus }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        let value = status.snapshot
        HStack(spacing: 5) {
            MenuRingIcon(ring: value.ring) {
                if value.phase == nil || value.phase == .idle { BrandMark(template: true) }
                else { MenuActivityIndicator(phase: value.phase, enabled: value.animationEnabled) }
            }
            if let label = value.ring?.label, !label.isEmpty { Text(label).monospacedDigit().numericTransition(value: label) }
            if !value.text.isEmpty { Text(value.text).monospacedDigit().numericTransition(value: value.text) }
        }.font(.system(size: DesignTokens.fontSecondary, weight: DesignTokens.weightMedium)).padding(.horizontal, 5)
    }
}

struct BrandMark: View {
    var template = false
    private static let full = load(template: false)
    private static let monochrome = load(template: true)
    private static func load(template: Bool) -> NSImage {
        let name = template ? "BrandTemplate" : "Brand"
        let sourceResources = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("Resources")
        let url = Bundle.main.url(forResource: name, withExtension: "png") ?? sourceResources.appendingPathComponent(name + ".png")
        let image = NSImage(contentsOf: url) ?? NSImage(systemSymbolName: "eye", accessibilityDescription: "Aieyes") ?? NSImage()
        image.isTemplate = template
        return image
    }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage; Image(nsImage: template ? Self.monochrome : Self.full).resizable().scaledToFit().accessibilityLabel("Aieyes") }
}

private struct SurfaceActiveKey: EnvironmentKey { static let defaultValue = true }
extension EnvironmentValues {
    var surfaceActive: Bool {
        get { self[SurfaceActiveKey.self] }
        set { self[SurfaceActiveKey.self] = newValue }
    }
}
struct SurfaceTimeContext { let date: Date }
/// Auxiliary windows retain their controls when minimized or occluded, while
/// their model subscriptions and timelines sleep until the window is visible.
struct WindowActivityView<Content: View>: View {
    @State private var active = true
    @ViewBuilder var content: () -> Content
    var body: some View {
        content().environment(\.surfaceActive, active)
            .background(WindowActivityProbe { active = $0 }.allowsHitTesting(false))
    }
}
private struct WindowActivityProbe: NSViewRepresentable {
    var changed: (Bool) -> Void
    func makeNSView(context: Context) -> Probe { Probe() }
    func updateNSView(_ view: Probe, context: Context) { view.changed = changed; view.sync() }
    final class Probe: NSView {
        var changed: ((Bool) -> Void)?
        private var active: Bool?
        private var observers = Set<AnyCancellable>()
        override func hitTest(_ point: NSPoint) -> NSView? { nil }
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow(); observers.removeAll()
            if let window {
                for name in [NSWindow.didChangeOcclusionStateNotification, NSWindow.didMiniaturizeNotification, NSWindow.didDeminiaturizeNotification] {
                    NotificationCenter.default.publisher(for: name, object: window).sink { [weak self] _ in self?.sync() }.store(in: &observers)
                }
                NotificationCenter.default.publisher(for: NSWindow.willCloseNotification, object: window).sink { [weak self] _ in self?.publish(false) }.store(in: &observers)
            }
            sync()
        }
        func sync() { publish(window?.isVisible == true && window?.isMiniaturized == false && window?.occlusionState.contains(.visible) == true) }
        private func publish(_ value: Bool) {
            guard active != value else { return }; active = value
            // Representable updates and window attachment may occur during layout.
            DispatchQueue.main.async { [weak self] in
                guard let self, self.active == value else { return }; self.changed?(value)
            }
        }
    }
}
struct SurfaceTimeline<Content: View>: View {
    var interval: TimeInterval
    @ViewBuilder var content: (SurfaceTimeContext) -> Content
    @Environment(\.surfaceActive) private var active
    @State private var frozenDate = Date()
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        Group {
            if active { TimelineView(.periodic(from: .now, by: interval)) { content(SurfaceTimeContext(date: $0.date)) } }
            else { content(SurfaceTimeContext(date: frozenDate)) }
        }
        .onChange(of: active) { _, _ in frozenDate = Date() }
    }
}

struct DigimonVfxSpec: Decodable, Equatable {
    var kind: String
    var triggerFrame: Int
    var originX: Double
    var originY: Double
    var reach: Double
    var durationMs: Double
    var scale: Double
    var accentHex: String
}

struct PetAnimationRow: Decodable, Equatable {
    var row: Int
    var frames: Int
    var frameDurationsMs: [Int]? = nil
}

// Core-selected activity and shared sprite timing; no client-side priority rules.
struct PetState: Decodable, Equatable {
    var behavior: String, label: String, row: Int, frames: Int, frameMs: Double, key: String
    var frameDurationsMs: [Int]? = nil
    var activeCount: Int?
    var phaseCounts: [String: Int]?
    var columns: Int? = nil
    var altRow: Int? = nil
    var altFrames: Int? = nil
    var altFrameDurationsMs: [Int]? = nil
    var extraRows: [PetAnimationRow]? = nil
    var skillName: String? = nil
    var vfx: DigimonVfxSpec? = nil
    var altVfx: DigimonVfxSpec? = nil
    var height: CGFloat { 168 + CGFloat(max(0, label.components(separatedBy: "\n").count - 1)) * 18 }
    static var idle: PetState { PetState(behavior: "idle", label: L("空闲"), row: 0, frames: 6, frameMs: 100, key: "idle") }
    static var unknown: PetState { PetState(behavior: "unknown", label: L("状态不可用"), row: 6, frames: 6, frameMs: 100, key: "unknown") }
    private func rowDurations(row: Int, count: Int, supplied: [Int]?) -> [Int] {
        if let supplied, supplied.count == count, supplied.allSatisfy({ $0 > 0 }) { return supplied }
        if supplied?.isEmpty != false, CoreContract.petFrameDurations.indices.contains(row), CoreContract.petFrameDurations[row].count == count { return CoreContract.petFrameDurations[row] }
        return Array(repeating: max(1, Int(frameMs.isFinite ? frameMs : 100)), count: max(1, count))
    }
    var resolvedExtraRows: [PetAnimationRow] {
        if let extraRows, !extraRows.isEmpty { return extraRows }
        if let altRow {
            return [PetAnimationRow(row: altRow, frames: max(1, altFrames ?? frames), frameDurationsMs: altFrameDurationsMs)]
        }
        return []
    }
    var isWorkTransition: Bool { behavior == "workEntry" || behavior == "workExit" }
    var primaryDurations: [Int] { rowDurations(row: row, count: frames, supplied: frameDurationsMs) }
    var extraRowDurations: [(row: Int, durations: [Int])] {
        resolvedExtraRows.map { entry in
            let count = max(1, entry.frames)
            return (entry.row, rowDurations(row: entry.row, count: count, supplied: entry.frameDurationsMs))
        }
    }
    var altDurations: [Int] { extraRowDurations.first?.durations ?? [] }
    var durations: [Int] { primaryDurations + extraRowDurations.flatMap(\.durations) }
    var animationIdentity: String {
        let base = "\(row):\(frames):\(columns ?? 8)"
        let extra = resolvedExtraRows.map { "+\($0.row):\($0.frames)" }.joined()
        return "\(base)\(extra):" + durations.map(String.init).joined(separator: ",")
    }
    func frame(elapsed: TimeInterval, reduced: Bool) -> Int {
        let cols = max(1, columns ?? 8)
        if reduced { return row * cols }
        let primary = primaryDurations, extras = extraRowDurations
        let cycle = primary.reduce(0, +) + extras.reduce(0) { $0 + $1.durations.reduce(0, +) }
        guard cycle > 0 else { return row * cols }
        var position = max(0, elapsed.isFinite ? elapsed * 1000 : 0).truncatingRemainder(dividingBy: Double(cycle))
        for (index, duration) in primary.enumerated() {
            if position < Double(duration) { return row * cols + index }
            position -= Double(duration)
        }
        for seg in extras {
            for (index, duration) in seg.durations.enumerated() {
                if position < Double(duration) { return seg.row * cols + index }
                position -= Double(duration)
            }
        }
        return row * cols
    }
    func animationCursor(elapsed: TimeInterval) -> (cycle: Int, isAlt: Bool, frameInRow: Int) {
        let primary = primaryDurations, extras = extraRowDurations
        let cycleMs = primary.reduce(0, +) + extras.reduce(0) { $0 + $1.durations.reduce(0, +) }
        guard cycleMs > 0 else { return (0, false, 0) }
        let totalMs = max(0, elapsed.isFinite ? elapsed * 1000 : 0)
        let cycle = Int(totalMs / Double(cycleMs))
        var position = totalMs.truncatingRemainder(dividingBy: Double(cycleMs))
        for (index, duration) in primary.enumerated() {
            if position < Double(duration) { return (cycle, false, index) }
            position -= Double(duration)
        }
        for seg in extras {
            for (index, duration) in seg.durations.enumerated() {
                if position < Double(duration) { return (cycle, true, index) }
                position -= Double(duration)
            }
        }
        return (cycle, false, 0)
    }
}

struct ImportedPet: Decodable, Equatable, Identifiable {
    var id: String, displayName: String, contentHash: String, spritePath: String
    var spriteVersionNumber: Int, rows: Int, cellWidth: Int, cellHeight: Int
    var anchorWidth: Int? = nil
    var anchorHeight: Int? = nil
    var anchorX: Int? = nil
    var anchorY: Int? = nil
    var columns: Int? = nil
    var dragAnimation: PetState? = nil
    var alternateDragAnimation: PetState? = nil
    var workEntryAnimation: PetState? = nil
    var workExitAnimation: PetState? = nil
    var rowFrames: [Int]? = nil
    var rowDurationsMs: [[Int]]? = nil
    var libraryId: String? = nil, importedAt: String? = nil, source: String? = nil, creator: String? = nil
    var libraryKey: String { libraryId ?? contentHash }
    var effectiveColumns: Int { max(1, columns ?? 8) }
    var effectiveAnchorWidth: Int {
        guard let w = anchorWidth, w > 0, w <= cellWidth else { return cellWidth }
        return w
    }
    var effectiveAnchorHeight: Int {
        guard let h = anchorHeight, h > 0, h <= cellHeight else { return cellHeight }
        return h
    }
    var effectiveAnchorX: Int {
        let maxX = max(0, cellWidth - effectiveAnchorWidth)
        return min(max(0, anchorX ?? 0), maxX)
    }
    var effectiveAnchorY: Int {
        let maxY = max(0, cellHeight - effectiveAnchorHeight)
        return min(max(0, anchorY ?? 0), maxY)
    }
    var isWideSprite: Bool {
        effectiveAnchorWidth < cellWidth || effectiveAnchorHeight < cellHeight
    }
    /// Logical extension reach beyond the standard 132x143 body box at scale 1.0 (for auto-flip detection).
    var wideForwardReach: CGFloat {
        guard isWideSprite, effectiveAnchorWidth > 0 else { return 0 }
        let rightPx = max(0, cellWidth - effectiveAnchorX - effectiveAnchorWidth)
        let leftPx = max(0, effectiveAnchorX)
        return CGFloat(max(rightPx, leftPx)) * (132.0 / CGFloat(effectiveAnchorWidth))
    }
}
struct PetSelection: Decodable { var pet: ImportedPet?; var error: String?; var digimon: DigimonStatus? = nil }
struct PetLibraryWarning: Decodable, Identifiable { var path: String, error: String; var id: String { path } }
struct PetLibrary: Decodable { var pets: [ImportedPet]; var selectedLibraryId: String?; var warnings: [PetLibraryWarning] }

// High-frequency lifecycle updates only invalidate the views that display them.
@MainActor final class LiveSessionState: ObservableObject {
    @Published var sessions: [LiveSession] = []
    /// True once core has returned a session list; until then `sessions` is only the empty placeholder.
    @Published var loaded = false
    @Published var sources: [SessionSourceHealth] = []
    @Published var unavailable = false
    @Published var requestFailed = false
    @Published var petVisible = true {
        didSet { if oldValue != petVisible { updateWorkPlayback() } }
    }
    @Published var suspended = false {
        didSet { if oldValue != suspended { updateWorkPlayback() } }
    }
    @Published var asset: ImportedPet? {
        didSet { if oldValue?.contentHash != asset?.contentHash { updateWorkPlayback() } }
    }
    @Published var pet = PetState.idle {
        didSet {
            if oldValue.behavior != pet.behavior || oldValue.animationIdentity != pet.animationIdentity {
                updateWorkPlayback(from: oldValue.behavior)
            }
        }
    }
    // Both the wide overlay and its hit mask consume the same choice. Session
    // refreshes must never draw again in the middle of a skill.
    @Published private(set) var workClip: PetState?
    private var workTask: Task<Void, Never>?
    var chooseSkill: (Range<Int>) -> Int = { Int.random(in: $0) }

    func refreshWorkTiming() {
        guard let clip = workClip else { return }
        updateWorkPlayback(resuming: clip)
    }

    private func updateWorkPlayback(from previous: String? = nil, resuming clip: PetState? = nil) {
        workTask?.cancel()
        workTask = nil
        if clip == nil && workClip != nil { workClip = nil }
        guard petVisible, !suspended, !Motion.reduced else { return }
        if alternateDrag == nil {
            switch (previous, pet.behavior) {
            case ("idle", "running"): workClip = asset?.workEntryAnimation
            case ("running", "idle"): workClip = asset?.workExitAnimation
            default: break
            }
        }
        let extras = pet.resolvedExtraRows
        let randomize = pet.behavior == "running" && !extras.isEmpty
        guard workClip != nil || randomize else { return }
        let rows = [PetAnimationRow(row: pet.row, frames: pet.frames, frameDurationsMs: pet.frameDurationsMs)] + extras
        let entryDuration = workClip.map(clipDuration) ?? 0
        let first = entryDuration == 0 ? selectWorkSkill(rows) : entryDuration
        workTask = Task { [weak self] in
            var delay = first
            while !Task.isCancelled {
                do { try await Task.sleep(for: .milliseconds(delay)) } catch { return }
                guard let self, !Task.isCancelled else { return }
                guard randomize, !Motion.reduced else { self.workClip = nil; return }
                delay = self.selectWorkSkill(rows)
            }
        }
    }

    private func selectWorkSkill(_ rows: [PetAnimationRow]) -> Int {
        let selected = rows[chooseSkill(rows.indices)]
        var clip = pet
        clip.row = selected.row
        clip.frames = selected.frames
        clip.frameDurationsMs = selected.frameDurationsMs
        clip.extraRows = nil
        clip.altRow = nil
        clip.altFrames = nil
        clip.altFrameDurationsMs = nil
        workClip = clip
        return clipDuration(clip)
    }

    private func clipDuration(_ clip: PetState) -> Int {
        let defaults = UserDefaults.standard
        let uniform = defaults.bool(forKey: "aieyes.pet.uniformTiming") && !clip.isWorkTransition
        let timing = uniform ? Array(repeating: 100, count: clip.frames) : clip.primaryDurations
        return PetWideGeometry.playbackDurations(timing, wide: asset?.isWideSprite == true,
            speed: PetPlaybackSpeed.current(for: asset)).reduce(0, +)
    }
    @Published var digimon: DigimonStatus?
    @Published var digimonEvolutions = 0
    @Published var digimonEvolutionSequence: DigimonEvolutionSequence? = nil
    // nil outside a drag. Both the hit mask and overlay read the same choice.
    @Published private var alternateDrag: Bool?
    func beginPetDrag(alternate: Bool = Bool.random()) {
        guard alternateDrag == nil else { return }
        alternateDrag = alternate
        if workClip?.isWorkTransition == true { updateWorkPlayback() }
    }
    func endPetDrag() { alternateDrag = nil }
    var spriteState: PetState {
        guard let alternateDrag, let primary = asset?.dragAnimation else { return workClip ?? pet }
        return alternateDrag ? (asset?.alternateDragAnimation ?? primary) : primary
    }
    @Published var digimonFlippedLeft = false
    @Published var summary: String?
}

// Exactly one instance belongs to AppModel, independently of visible surfaces.
@MainActor final class SessionSoundService {
    private var initialized = false
    private var startedAt = Date.distantFuture
    private var seen: [String: LiveSession] = [:]
    private var unhealthy = Set<String>()
    private var sounds: [String: NSSound] = [:]
    private let player: ((String, String, Float) -> Void)?
    init(player: ((String, String, Float) -> Void)? = nil) { self.player = player }
    func consume(_ snapshot: SessionSnapshot, preferences: SessionSoundSettings?, now: Date = Date()) {
        if !initialized { startedAt = Date(timeIntervalSince1970: floor(now.timeIntervalSince1970)) }
        let blocked = Set((snapshot.sources ?? []).filter { $0.state != "healthy" }.map { $0.machineId + ":" + $0.sourceId })
        var kinds = Set<String>()
        for session in snapshot.sessions {
            let source = session.machineId + ":" + session.sourceId
            let key = session.provider + ":" + source + ":" + session.id
            let prior = seen[key]
            let changed = prior == nil || ((prior!.phase != session.phase || prior!.turnId != session.turnId) && session.updatedAt >= prior!.updatedAt)
            let fresh = session.updatedAt >= startedAt && session.updatedAt <= now && now.timeIntervalSince(session.updatedAt) <= 10
            if initialized && changed && fresh && !blocked.contains(source) && !unhealthy.contains(source) {
                if session.phase == .needsInput && preferences?.needsInput != false { kinds.insert("needsInput") }
                if session.phase == .complete && preferences?.complete != false { kinds.insert("complete") }
            }
            if prior == nil || session.updatedAt >= prior!.updatedAt { seen[key] = session }
        }
        seen = seen.filter { now.timeIntervalSince($0.value.updatedAt) <= 86400 }
        unhealthy = blocked; initialized = true
        let preferences = preferences ?? SessionSoundSettings()
        for kind in ["needsInput", "complete"] where kinds.contains(kind) && preferences.playbackVolume > 0 {
            if let player { player(kind, preferences.tone(for: kind), preferences.playbackVolume) }
            else { _ = play(kind, preferences: preferences, stopOthers: false) }
        }
    }
    @discardableResult func preview(_ kind: String, preferences: SessionSoundSettings? = nil) -> String? {
        play(kind, preferences: preferences ?? SessionSoundSettings(), stopOthers: true)
    }
    private func play(_ kind: String, preferences: SessionSoundSettings, stopOthers: Bool) -> String? {
        guard let name = preferences.file(for: kind) else { return L("无效提示音") }
        let key = kind + ":" + name
        if stopOthers { for sound in sounds.values { sound.stop() } }
        else { sounds[key]?.stop() }
        guard preferences.playbackVolume > 0 else { return nil }
        if sounds[key] == nil {
            guard let url = Bundle.main.url(forResource: name, withExtension: "wav"), let sound = NSSound(contentsOf: url, byReference: false) else { return L("无法读取提示音资源") }
            sounds[key] = sound
        }
        sounds[key]?.volume = preferences.playbackVolume
        return sounds[key]?.play() == true ? nil : L("无法播放提示音，请检查系统音频输出")
    }
}
