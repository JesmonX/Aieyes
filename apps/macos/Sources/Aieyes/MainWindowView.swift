import SwiftUI
import AppKit

/// The application has one retained main window. Present sign-in there, not inside an
/// auto-closing panel or status popover, so the normal draft and close guards still apply.
@MainActor final class WorkspaceSheets: ObservableObject {
    static let shared = WorkspaceSheets()
    enum Request: Identifiable {
        case shortcuts, login(AgentAccount, AgentSource?)
        var id: String {
            switch self {
            case .shortcuts: return "shortcuts"
            case .login(let account, _): return "login:" + account.key
            }
        }
    }
    var prepareWindow: (() -> Bool)?
    @Published var request: Request?
    func present(_ next: Request) {
        guard prepareWindow?() == true, request == nil else { return }
        request = next
    }
}

private struct KeyboardShortcutsSheet: View {
    @Environment(\.dismiss) private var dismiss
    @AppStorage("aieyes.language") private var language = "zh-CN"
    var body: some View {
        let _ = language
        VStack(alignment: .leading, spacing: DesignTokens.spaceCardContent) {
            Text(L("键盘快捷键")).font(AppFont.title)
            shortcut(L("总览"), "⌘1")
            shortcut(L("用量分析"), "⌘2")
            shortcut(L("服务器"), "⌘3")
            shortcut(L("会话"), "⌘4")
            Divider()
            shortcut(L("刷新本页"), "⌘R")
            shortcut(L("设置…"), "⌘,")
            shortcut(L("键盘快捷键"), "⌘/")
            shortcut(L("关闭窗口"), "⌘W")
            shortcut(L("退出 Aieyes"), "⌘Q")
            HStack { Spacer(); Button(L("完成")) { dismiss() }.keyboardShortcut(.defaultAction) }
        }.padding(DesignTokens.contentPadding).frame(width: 360).onExitCommand { dismiss() }
    }
    private func shortcut(_ action: String, _ keys: String) -> some View {
        HStack {
            Text(action).font(AppFont.secondary)
            Spacer()
            Text(verbatim: keys).font(AppFont.secondary.monospaced()).padding(.horizontal, 8).padding(.vertical, 2)
                .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: DesignTokens.radiusBadge))
        }.accessibilityElement(children: .combine)
    }
}

/// A single retained workspace; changing pages does not tear down editors or scroll views.
struct MainWindowView: View {
    let model: AppModel
    @StateObject private var navigation: WindowNavigationStore
    @MainActor init(model: AppModel) {
        self.model = model; _navigation = StateObject(wrappedValue: WindowNavigationStore(model: model))
    }
    @AppStorage("main.sidebarCollapsed") private var collapsed = false
    @AppStorage(NativePanelKey.detailPage.rawValue) private var savedPage = "agent"
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.colorSchemeContrast) private var contrast
    @Environment(\.previewAccessibleSurfaces) private var previewAccessible
    @State private var guideActive = false
    @State private var settingsQuery = ""
    @State private var sidebarReady = false
    @ObservedObject private var sheets = WorkspaceSheets.shared
    // The toolbar and native split-view changes share the persisted visibility.
    private var columnVisibility: Binding<NavigationSplitViewVisibility> {
        Binding(get: { collapsed ? .detailOnly : .all }, set: { proposed in
            // AppKit proposes .all while attaching a new split view, even when the
            // saved binding is .detailOnly. Restoration is owned by the toolbar;
            // native collapse gestures can still persist the hidden state.
            if sidebarReady && proposed == .detailOnly { collapsed = true }
        })
    }
    @State private var workspaceWidth: CGFloat = 1120
    private var monitoring: [(String, String, String)] { [("agent", L("总览"), "square.grid.2x2"), ("analysis", L("用量分析"), "chart.xyaxis.line"), ("servers", L("服务器"), "server.rack"), ("sessions", L("会话"), "terminal")] }
    private var configuration: [(String, String, String)] { [("integrations", L("接入与账户"), "person.crop.circle"), ("servers", L("机器与采集"), "desktopcomputer"), ("prices", L("模型价格"), "dollarsign.circle"), ("wakeups", L("定时唤醒"), "alarm"), ("pets", L("桌宠配置"), "pawprint")] }
    private var title: String {
        if model.detailPage == "setup" { return L("配置向导") }
        if model.detailPage != "settings" { return monitoring.first { $0.0 == model.detailPage }?.1 ?? L("总览") }
        return model.settingsTab == "general" ? L("设置") : configuration.first { $0.0 == model.settingsTab }?.1 ?? L("接入与账户")
    }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        NavigationSplitView(columnVisibility: columnVisibility) {
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    BrandMark().frame(width: 30, height: 30).frame(width: 34, height: 34).accessibilityHidden(true)
                    Text("Aieyes").font(AppFont.title); Spacer()
                }.padding(.horizontal, 12).padding(.top, 18)
                SearchField(prompt: L("搜索设置"), text: $settingsQuery, onSubmit: { if let first = SettingsIndex.search(settingsQuery).first { open(first) } }).padding(.horizontal, 12).accessibilityIdentifier("main.settingsSearch")
                if settingsQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                List(selection:Binding<String?>(get:{selectedNavigation},set:{ if let value = $0 { choose(value) } })) {
                    Section { ForEach(monitoring,id:\.0) { key,title,icon in navigationRow(title,icon:icon).tag(key) } } header: { sectionHeader(L("监测")) }
                    // Monitoring and configuration both have a "servers" key; distinct row ids keep List from reusing one row.
                    Section { ForEach(configuration.map { ("settings:" + $0.0, $0.1, $0.2) },id:\.0) { key,title,icon in navigationRow(title,icon:icon).tag(key) } } header: { sectionHeader(L("配置")) }
                    navigationRow(L("设置"),icon:"gearshape").tag("settings:general")
                    navigationRow(L("配置向导"),icon:"questionmark.circle").tag("setup")
                }.listStyle(.sidebar)
                } else {
                    // Results replace the navigation while a query is typed; clearing the field brings it back.
                    let results = SettingsIndex.search(settingsQuery)
                    List(selection: Binding<String?>(get: { nil }, set: { id in if let entry = results.first(where: { $0.id == id }) { open(entry) } })) {
                        Section {
                            ForEach(results) { entry in
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(L(entry.title)).lineLimit(1)
                                    Text(entry.path).font(AppFont.caption).foregroundStyle(.secondary).lineLimit(1)
                                }.tag(entry.id).accessibilityElement(children: .combine)
                            }
                            if results.isEmpty { Text(L("没有匹配的设置")).foregroundStyle(.secondary) }
                        } header: { sectionHeader(L("设置")) }
                    }.listStyle(.sidebar)
                }
            }.frame(width: 214).background {
                if reduceTransparency || previewAccessible || contrast == .increased { Color(nsColor: .windowBackgroundColor) }
                else { Rectangle().fill(.ultraThinMaterial) }
            }
            .navigationSplitViewColumnWidth(min: 190, ideal: 214, max: 260)
            // Remove the default toggle from the column that owns it; applying this
            // to the split view leaves the system button beside our recovery control.
            .toolbar(removing: .sidebarToggle)
        } detail: {
            VStack(alignment: .leading, spacing: 0) {
                if guideActive && model.detailPage == "settings" {
                    HStack { Button(L("配置向导")) { select("setup") }; Spacer() }.padding(.horizontal, 22).padding(.bottom, 12)
                }
                RetainedPageHost(selection: model.detailPage, active: model.isWindowVisible("detail")) { key in
                    switch key {
                    case "setup": SetupGuideView(model: model) { guideActive = false; select("agent") }
                    case "settings": SettingsView(model: model)
                    case "sessions": SessionsPage(model: model)
                    default: RootView(model: model, compact: false, page: key).equatable()
                    }
                }.frame(maxWidth: .infinity, maxHeight: .infinity)
            }.frame(minWidth: 0, maxWidth: .infinity, maxHeight: .infinity)
            .toolbar {
                // Keep the recovery control in the detail toolbar: the sidebar's
                // own toolbar disappears when its column is fully hidden.
                ToolbarItem(placement: .navigation) {
                    Button(action: toggleSidebar) { Image(systemName: "sidebar.left") }
                        .help(collapsed ? L("展开导航") : L("收起导航"))
                        .accessibilityLabel(collapsed ? L("展开导航") : L("收起导航"))
                        .accessibilityValue(collapsed ? L("已收起") : L("已展开"))
                        .accessibilityIdentifier("main.sidebarToggle")
                }
            }
        }.navigationSplitViewStyle(.balanced)
        .frame(minWidth: 760, minHeight: 480).aieyesAccent()
        .background(WindowPageTitle(title:title + " — Aieyes"))
        .background(WhatsNewPresenter(service: model.outbound))
        .sheet(item: $sheets.request) { request in
            switch request {
            case .shortcuts: KeyboardShortcutsSheet()
            case .login(let account, let source):
                if let source, account.provider == "antigravity", source.agyHomeId == nil, source.accountId == account.id {
                    AntigravityLoginView(model: model, source: source)
                } else {
                    AccountConnectionView(model: model, account: account, initialSourceID: source?.id, intent: "login") { _ in
                        Task { await model.refreshQuotas(accountID: account.id) }
                    }
                }
            }
        }
        .environment(\.workspaceCardColumns, workspaceWidth >= 1800 ? 4 : workspaceWidth >= 1390 ? 3 : workspaceWidth >= 974 ? 2 : 1)
        .background { GeometryReader { geometry in Color.clear.onChange(of: geometry.size.width, initial: true) { _, width in workspaceWidth = width } } }
        .task { await Task.yield(); sidebarReady = true }
        .onAppear { select(model.requestedDetailPage ?? model.detailPage); model.requestedDetailPage = nil }
        .onChange(of: model.requestedDetailPage) { _, page in if let page { select(page); model.requestedDetailPage = nil } }
        .onChange(of: model.detailPage) { _, page in select(page) }
        .onChange(of: model.visibleWindows) { _, _ in model.settingsWindowVisible = model.detailPage == "settings" && model.isWindowVisible("detail") }
    }
    private func toggleSidebar() { withMotion(.expand) { collapsed.toggle() } }
    private var selectedNavigation: String { model.detailPage == "settings" ? "settings:" + model.settingsTab : model.detailPage }
    private func choose(_ value:String) {
        if value.hasPrefix("settings:") { model.openSettings(.init(category:String(value.dropFirst(9))));select("settings") }
        else { select(value) }
    }
    private func open(_ entry: SettingsIndex.Entry) {
        settingsQuery = ""
        model.openSettings(entry.destination)
        model.petSettingsTarget = entry.target
        model.settingsSearchRequest = SettingsSearchRequest(entry)
        select("settings")
    }
    private func navigationRow(_ title: String, icon: String) -> some View {
        Label { Text(title).lineLimit(1) } icon: { Image(systemName: icon) }
            .accessibilityLabel(title)
    }
    private func sectionHeader(_ title: String) -> some View {
        Text(title).lineLimit(1)
    }
    private func select(_ value: String) {
        let page = ["agent", "analysis", "servers", "sessions", "settings", "setup"].contains(value) ? value : "agent"
        if model.detailPage != page { model.detailPage = page }
        if !CommandLine.arguments.contains("--render") { savedPage = page }
        if page == "setup" { guideActive = true; if !CommandLine.arguments.contains("--render") { UserDefaults.standard.set(true, forKey: "setup.seen.v1") } }
        model.settingsWindowVisible = page == "settings" && model.isWindowVisible("detail")
        model.setServerVisible(page == "servers", window: "detail")
        if page == "servers" { Task { await model.sampleHosts() } }
    }
}

private struct WindowPageTitle: NSViewRepresentable {
    var title:String
    final class TitleView:NSView {
        var title = ""
        override func viewDidMoveToWindow() { super.viewDidMoveToWindow(); apply() }
        func apply() { if window?.title != title { window?.title = title } }
    }
    func makeNSView(context:Context) -> TitleView { TitleView() }
    func updateNSView(_ view:TitleView,context:Context) { view.title = title;view.apply() }
}

/// Keep a page's SwiftUI identity and native controls, without laying out hidden pages.
/// The owner retains editors/sheets; only the selected hosting view belongs to the window.
struct RetainedPageHost<Content: View>: NSViewRepresentable {
    let selection: String
    var active = true
    @ViewBuilder var content: (String) -> Content
    func makeNSView(context: Context) -> Container { let view = Container(); view.wantsLayer = true; return view }
    func updateNSView(_ view: Container, context: Context) {
        // Reduce Motion keeps a short cross-fade (a dissolve, no movement); snapshots swap directly.
        let transition: Motion? = CommandLine.arguments.contains("--render") ? nil : context.environment.accessibilityReduceMotion ? .fast : .standard
        view.show(selection, active: active, environment: context.environment, content: content(selection), transition: transition)
    }
    static func dismantleNSView(_ view: Container, coordinator: ()) { view.deactivate() }
    struct Page: View {
        let content: Content, environment: EnvironmentValues
        var active: Bool
        // A hosting view is a new SwiftUI root. Copy only public presentation
        // values: the parent's private render/accessibility context belongs to
        // its original graph and must never be installed in another host.
        private var presentation: some View {
            content.environment(\.workspaceCardColumns, environment.workspaceCardColumns)
                .environment(\.previewAccessibleSurfaces, environment.previewAccessibleSurfaces)
                .environment(\.translucentPanel, environment.translucentPanel)
                .environment(\.surfaceActive, active)
                .environment(\.colorScheme, environment.colorScheme)
            // Read-only accessibility values are supplied by AppKit to each host.
        }
        var body: some View {
            presentation.environment(\.layoutDirection, environment.layoutDirection)
                .environment(\.locale, environment.locale)
                .environment(\.calendar, environment.calendar)
                .environment(\.timeZone, environment.timeZone)
                .environment(\.displayScale, environment.displayScale)
                .font(environment.font).controlSize(environment.controlSize)
                .disabled(!environment.isEnabled)
        }
    }
    @MainActor final class Container: NSView {
        @MainActor final class Entry {
            let host: NSHostingView<Page>
            weak var responder: NSView?
            init(_ content: Content, environment: EnvironmentValues) {
                host = NSHostingView(rootView: Page(content: content, environment: environment, active: false))
                host.sizingOptions = []
                host.autoresizingMask = [.width, .height]
            }
        }
        private(set) var entries: [String: Entry] = [:]
        private(set) var selected: String?
        override var isFlipped: Bool { true }
        /// `transition`: `.standard` cross-fades and lets the incoming page rise a few points;
        /// `.fast` is the dissolve-only form for Reduce Motion; nil swaps directly.
        func show(_ key: String, active: Bool, environment: EnvironmentValues, content: Content, transition motion: Motion? = nil) {
            let changed = selected != key
            // The first page appears directly; later switches share the motion tokens with the rest of the app.
            let animated = changed && selected != nil ? motion : nil
            if let animated, let layer {
                let transition = CATransition()
                transition.type = .fade
                transition.duration = animated.duration
                transition.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
                layer.add(transition, forKey: "page")
            }
            if changed, let old = selected.flatMap({ entries[$0] }) {
                // Detachment can defer SwiftUI's representable update. Persist
                // the latest position before taking the old graph off-window.
                ScrollPositionStore.shared.flushAll()
                let responder = (window?.firstResponder as? NSTextView).flatMap { $0.isFieldEditor ? $0.delegate as? NSView : $0 } ?? window?.firstResponder as? NSView
                if let responder, responder === old.host || responder.isDescendant(of: old.host) { old.responder = responder; window?.makeFirstResponder(nil) }
                if old.host.rootView.active { old.host.rootView.active = false }
                old.host.removeFromSuperview()
            }
            let entry: Entry
            if let known = entries[key] {
                entry = known
                if changed || active || known.host.rootView.active {
                    entry.host.rootView = Page(content: content, environment: environment, active: active)
                }
            } else { entry = Entry(content, environment: environment); entries[key] = entry }
            selected = key
            if entry.host.rootView.active != active { entry.host.rootView.active = active }
            if entry.host.superview !== self { entry.host.frame = bounds; addSubview(entry.host) }
            if animated == .standard, let incoming = entry.host.layer {
                let rise = CABasicAnimation(keyPath: "transform.translation.y")
                rise.fromValue = 6; rise.toValue = 0
                rise.duration = Motion.standard.duration
                rise.timingFunction = CAMediaTimingFunction(name: .easeOut)
                incoming.add(rise, forKey: "page.rise")
            }
            if changed, let responder = entry.responder {
                DispatchQueue.main.async { [weak self, weak responder] in
                    guard let self, self.selected == key, let responder, responder.window === self.window else { return }
                    self.window?.makeFirstResponder(responder)
                }
            }
        }
        func deactivate() {
            for entry in entries.values where entry.host.rootView.active { entry.host.rootView.active = false }
            ScrollPositionStore.shared.flushAll()
        }
    }
}

struct PersistentSection<Content: View>: View {
    let title: String, detail: String
    var tint: Color
    @AppStorage private var expanded: Bool
    @ViewBuilder var content: Content
    init(key: String, title: String, detail: String = "", tint: Color = .secondary, initiallyExpanded: Bool = true, @ViewBuilder content: () -> Content) {
        self.title = title; self.detail = detail; self.tint = tint; self.content = content()
        _expanded = AppStorage(wrappedValue: initiallyExpanded, key)
    }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        DisclosureGroup(isExpanded: $expanded) { content.padding(.top, 8) } label: {
            HStack(spacing: 7) { Circle().fill(tint).frame(width: 7, height: 7); Text(title).font(AppFont.secondary.weight(.medium)).layoutPriority(1); Spacer(minLength: 8); Text(detail).font(AppFont.caption).foregroundStyle(detail.contains("⚠") ? Palette.warn : Color.secondary).lineLimit(1).truncationMode(.middle).help(detail) }
        }.motion(.expand, value: expanded)
    }
}

/// Records the native clip view, so refreshes never reset the reading position.
struct ScrollMemory: NSViewRepresentable {
    let key: String
    var ready = true
    @Environment(\.surfaceActive) private var active
    func makeCoordinator() -> Coordinator { Coordinator() }
    func makeNSView(context: Context) -> NSView { NSView() }
    func updateNSView(_ view: NSView, context: Context) {
        context.coordinator.setActive(active)
        if !active && context.coordinator.isAttached(key: key, ready: ready) { return }
        DispatchQueue.main.async { context.coordinator.attach(view.enclosingScrollView, key: key, ready: ready) }
    }
    static func dismantleNSView(_ view: NSView, coordinator: Coordinator) { coordinator.detach() }
    @MainActor final class Coordinator {
        private weak var scroll: NSScrollView?
        private var observer: NSObjectProtocol?
        private var key = ""
        private var restorePoint: NSPoint?
        private var lastPoint: NSPoint?
        private var active = true
        private var ready = false
        func isAttached(key: String, ready: Bool) -> Bool {
            scroll != nil && self.key == key && self.ready == ready
        }
        func setActive(_ value: Bool) {
            if active && !value { ScrollPositionStore.shared.flush(key) }
            if !active && value && !key.isEmpty { restorePoint = ScrollPositionStore.shared.position(for: key) }
            active = value
        }
        func attach(_ next: NSScrollView?, key: String, ready: Bool) {
            self.ready = ready
            guard let next else { return }
            if scroll === next, self.key == key { if ready && active { restore() }; return }
            detach(); scroll = next; self.key = key
            if !CommandLine.arguments.contains("--render") {
                restorePoint = ScrollPositionStore.shared.position(for: key)
            }
            if ready && active { restore() }
            next.contentView.postsBoundsChangedNotifications = true
            observer = NotificationCenter.default.addObserver(forName: NSView.boundsDidChangeNotification, object: next.contentView, queue: .main) { [weak self, weak next] _ in
                MainActor.assumeIsolated {
                    guard let self, let next, self.active, self.ready, self.restorePoint == nil, !CommandLine.arguments.contains("--render"), next.window?.isVisible == true else { return }
                    let point = next.contentView.bounds.origin
                    guard self.lastPoint != point else { return }; self.lastPoint = point
                    ScrollPositionStore.shared.record(point, for: self.key)
                }
            }
        }
        private func restore() {
            guard let next = scroll, let point = restorePoint, let document = next.documentView else { return }
            let size = next.contentView.bounds.size
            next.contentView.scroll(to: NSPoint(x: max(0, min(point.x, document.bounds.width - size.width)), y: max(0, min(point.y, document.bounds.height - size.height))))
            next.reflectScrolledClipView(next.contentView); lastPoint = next.contentView.bounds.origin; restorePoint = nil
        }
        func detach() { ScrollPositionStore.shared.flush(key); if let observer { NotificationCenter.default.removeObserver(observer) }; observer = nil; scroll = nil; restorePoint = nil; lastPoint = nil }
        deinit { if let observer { NotificationCenter.default.removeObserver(observer) } }
    }
}
