import SwiftUI
import AppKit
import Combine

@main struct AieyesApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    init() { AieyesLocale.alignSystemLanguage() }
    var body: some Scene { SwiftUI.Settings { EmptyView() }.commands { AieyesCommands(delegate: delegate) } }
}

/// Main-menu commands use the same entry points as the status item and the pet, so
/// "Settings…" never opens the empty SwiftUI settings scene.
struct AieyesCommands: Commands {
    let delegate: AppDelegate
    @AppStorage("aieyes.language") private var language = "zh-CN"
    var body: some Commands {
        let _ = language
        CommandGroup(replacing: .appSettings) {
            Button(L("设置…")) { delegate.menuOpenSettings() }.keyboardShortcut(",")
        }
        CommandGroup(replacing: .newItem) {
            Button(L("关闭窗口")) { NSApp.keyWindow?.performClose(nil) }.keyboardShortcut("w")
        }
        CommandGroup(before: .toolbar) {
            Button(L("总览")) { delegate.menuShowPage("agent") }.keyboardShortcut("1")
            Button(L("用量分析")) { delegate.menuShowPage("analysis") }.keyboardShortcut("2")
            Button(L("服务器")) { delegate.menuShowPage("servers") }.keyboardShortcut("3")
            Button(L("会话")) { delegate.menuShowPage("sessions") }.keyboardShortcut("4")
            Divider()
            Button(L("刷新")) { delegate.menuRefresh() }.keyboardShortcut("r")
            Divider()
        }
        CommandGroup(replacing: .help) {
            Button(L("键盘快捷键")) { WorkspaceSheets.shared.present(.shortcuts) }.keyboardShortcut("/")
            Button(L("配置向导")) { delegate.menuShowPage("setup") }
            if ReleaseNotes.bundled != nil { Button(L("查看本次更新")) { delegate.menuWhatsNew() } }
            Divider()
            Link(L("使用文档"), destination: URL(string: "https://github.com/JesmonX/Aieyes#readme")!)
            Link(L("反馈问题"), destination: URL(string: "https://github.com/JesmonX/Aieyes/issues")!)
        }
    }
}

@MainActor final class AppDelegate: NSObject, NSApplicationDelegate, NSPopoverDelegate, NSWindowDelegate, NSToolbarDelegate, NSMenuItemValidation {
    private var statusItem: NSStatusItem!
    private var statusLabel: NSHostingView<MenuActivityLabel>?
    private let popover = PanelPopover()
    private let orbitPopover = PanelPopover()
    private var activeOrbitProvider: String?
    private var orbitAutoOpened = false
    /// The agent the open orbit popover was opened for; read only while `activeOrbitProvider` matches it.
    private var activeOrbitAgent: PetOrbitAgent?
    private var petWindow: PetWindowController?
    private let dockPresence = DockPresence()
    private var appearanceController: AppAppearanceController?
    private var detailWindow: NSWindow?
    private var accountSwitchWindow: NSWindow?
    private var digimonIntroWindow: NSWindow?
    private var digimonIntroIsPreview = false
    private var globalClickMonitor: Any?
    private var localEventMonitor: Any?
    private var estimateWindows: [String: NSWindow] = [:]
    private var approvingSettingsClose = false
    private var quitWaitCancelled = false
    private var accountSwitchFlow = UUID()
    private var accountSwitchRequest: AccountSwitchRequest?
    // Links that arrive before the status item exists are opened once launch finishes.
    private var pendingLinks: [URL] = []
    private var appliedPanelWidth = PanelWidth.current
    private static let estimateSizeKey = "window.estimate.contentSize"
    private var cancellables = Set<AnyCancellable>()
    private var model: AppModel!
    private var titleUpdatePending = false
    private var measuredMenu: MenuStatusSnapshot?
    private var measuredShowCount: Bool?
    private var measuredScale: CGFloat?

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        if let index = CommandLine.arguments.firstIndex(of: "--render"), CommandLine.arguments.count > index + 1 {
            UserDefaults.standard.setVolatileDomain(NativePanelKey.snapshotOverrides(), forName: UserDefaults.argumentDomain)
            model = AppModel(autostart: false)
            Task { await renderSnapshots(to: CommandLine.arguments[index + 1]) }
            return
        }
        model = AppModel()
        appearanceController = AppAppearanceController(popover: popover)
        model.$settings.map(\.appearance).removeDuplicates().sink { [weak self] appearance in
            AieyesLocale.apply(appearance?.language)
            self?.appearanceController?.apply(theme: appearance?.theme ?? "system", accent: appearance?.accent ?? "indigo", chartPalette: appearance?.chartPalette ?? "classic", chartContrast: appearance?.chartContrast ?? "high")
            self?.refreshLanguage()
        }.store(in: &cancellables)
        AppUpdater.shared.prepareInstallation = { [weak self] _ in
            guard let self else { return false }
            return await self.prepareUpdate()
        }
        AppUpdater.shared.finishedInstallationAttempt = { [weak self] in Task { _ = await EngineClient.coordinateUpdate("operations.resume"); self?.model.installingUpdate = false } }
        AppUpdater.shared.start()
        WorkspaceSheets.shared.prepareWindow = { [weak self] in
            guard let self else { return false }
            // Bring an existing editor forward instead of replacing its draft with another sheet.
            self.openDetail()
            return self.detailWindow?.attachedSheet == nil
        }
        model.showSettings = { [weak self] in self?.openSettings() }
        model.showDetailPage = { [weak self] page in self?.openDetail(page: page) }
        model.$settingsLoaded.filter { $0 }.prefix(1).sink { [weak self] _ in
            guard let self, !UserDefaults.standard.bool(forKey: "setup.seen.v1") else { return }
            UserDefaults.standard.set(true, forKey: "setup.seen.v1")
            if SetupGuide.needsSetup(self.model.settings) { self.openDetail(page: "setup") }
        }.store(in: &cancellables)
        model.showEstimate = { [weak self] quota, credits, group in self?.openEstimate(quota, credits: credits, group: group) }
        model.showAccountSwitch = { [weak self] request in self?.openAccountSwitch(request) }
        model.showDigimonIntro = { [weak self] isPreview in self?.openDigimonIntro(isPreview: isPreview) }
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        if let button = statusItem.button {
            button.target = self; button.action = #selector(togglePopover)
            button.sendAction(on: [.leftMouseUp, .rightMouseUp])
        }
        if let button = statusItem.button {
            button.image = nil
            let label = StatusHostingView(rootView: MenuActivityLabel(model: model))
            button.addSubview(label); statusLabel = label
            updateTitle()
        }
        // Own dismissal explicitly: transient popovers can lose outside dismissal
        // after a sheet, and can close on status mouse-down then reopen on mouse-up.
        popover.behavior = .applicationDefined; popover.animates = true; popover.delegate = self
        popover.contentViewController = PanelContainer(model: model)
        appearanceController?.updatePanel()
        popover.contentSize = NSSize(width: PanelWidth.current.points, height: 720)
        orbitPopover.behavior = .applicationDefined
        orbitPopover.animates = true
        orbitPopover.delegate = self
        petWindow = PetWindowController(
            model: model,
            checkUpdates: { AppUpdater.shared.check() },
            openOrbit: { [weak self] anchor, agent, rect, edge in
                self?.toggleOrbitPopover(agent: agent, anchorView: anchor, anchorRect: rect, preferredEdge: edge, autoTriggered: false, preferredSessionID: nil)
            },
            onDragStart: { [weak self] in
                self?.closeOrbitPopover(.petDrag)
            },
            // Requests refused during the drag get their turn once the pet is put down.
            onDragEnd: { [weak self] in
                self?.offerQueuedAutoPopup()
            },
            open: { [weak self] anchor, toggle in
                guard let self else { return }
                self.closeOrbitPopover(.panelOpened)
                if self.popover.isShown { if toggle { self.popover.performClose(nil) }; return }
                NSApp.activate(ignoringOtherApps: true)
                self.preparePopover(screen: anchor.window?.screen)
                self.popover.show(relativeTo: anchor.bounds, of: anchor, preferredEdge: .minY)
                self.model.setWindowVisible(true, window: "panel")
            }
        )
        // Returning false keeps the request queued; the store offers it again after a popover closes,
        // when a pet drag ends, when the pet becomes visible again and when the session list changes.
        model.interaction.onAutoPopupRequested = { [weak self] session in
            guard let self else { return false }
            guard !self.popover.isShown,
                  !self.orbitPopover.isShown,
                  let pet = self.petWindow,
                  pet.isVisibleOnDesktop,
                  !pet.isDraggingPet else { return false }
            // A just-activated session can need a new badge before it has an anchor.
            pet.orbit.refresh()
            guard let anchor = pet.orbitAnchor(for: session.provider) else { return false }
            self.toggleOrbitPopover(
                agent: anchor.agent,
                anchorView: anchor.view,
                anchorRect: anchor.rect,
                preferredEdge: anchor.edge,
                autoTriggered: true,
                preferredSessionID: session.id
            )
            return self.orbitPopover.isShown
        }
        // Runs before the store offers queued requests; the close notice offers them again in case
        // the popover is still on its way out.
        model.interaction.onSessionsObserved = { [weak self] in
            self?.closeOrbitPopover(.resolved)
        }
        model.live.objectWillChange.sink { [weak self] _ in self?.scheduleTitleUpdate() }.store(in: &cancellables)
        model.objectWillChange.sink { [weak self] _ in self?.scheduleTitleUpdate() }.store(in: &cancellables)
        model.menuStatus.$snapshot.dropFirst().sink { [weak self] _ in self?.scheduleTitleUpdate() }.store(in: &cancellables)
        Publishers.MergeMany([
            model.$settings.map { _ in () }.eraseToAnyPublisher(),
            model.$settingsDraft.map { _ in () }.eraseToAnyPublisher(),
            model.$mappingModel.map { _ in () }.eraseToAnyPublisher(),
            model.$mappingID.map { _ in () }.eraseToAnyPublisher(),
        ]).sink { [weak self] _ in self?.scheduleDocumentEditedUpdate() }.store(in: &cancellables)
        NotificationCenter.default.publisher(for: UserDefaults.didChangeNotification).sink { [weak self] _ in self?.scheduleTitleUpdate() }.store(in: &cancellables)
        for name in [NSWindow.didChangeBackingPropertiesNotification, NSApplication.didChangeScreenParametersNotification] {
            NotificationCenter.default.publisher(for: name).sink { [weak self] _ in
                self?.measuredMenu = nil; self?.scheduleTitleUpdate()
            }.store(in: &cancellables)
        }
        NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification).sink { [weak self] _ in
            self?.measuredMenu = nil; self?.scheduleTitleUpdate()
        }.store(in: &cancellables)
        NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(wake), name: NSWorkspace.didWakeNotification, object: nil)
        globalClickMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown, .otherMouseDown]) { [weak self] _ in
            Task { @MainActor in
                self?.dismissOutsidePanel()
                // Global monitors only see clicks delivered to other apps.
                self?.closeOrbitPopover(.otherAppClick)
            }
        }
        localEventMonitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown, .otherMouseDown, .keyDown]) { [weak self] event in
            guard let self else { return event }
            // The popover-only (accessory) state has no visible main menu; keep ⌘, there too.
            if event.type == .keyDown, event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command, event.charactersIgnoringModifiers == "," {
                self.menuOpenSettings(); return nil
            }
            if self.orbitPopover.isShown {
                if event.type == .keyDown {
                    // Keys typed in another window (settings, detail) are not for the card.
                    if event.window === self.orbitPopover.contentViewController?.view.window {
                        switch self.model.interaction.handleKey(event) {
                        case .close: self.closeOrbitPopover(.explicit); return nil
                        case .handled: return nil
                        case .passThrough: break
                        }
                    }
                } else if let window = event.window,
                          window !== self.orbitPopover.contentViewController?.view.window,
                          window !== self.petWindow?.window,
                          window.level.rawValue < NSWindow.Level.popUpMenu.rawValue {
                    self.closeOrbitPopover(.ownWindowClick)
                }
            }
            guard self.popover.isShown else { return event }
            if event.type == .keyDown {
                if event.window === self.popover.contentViewController?.view.window {
                    if event.keyCode == 53 { self.popover.performClose(nil); return nil }
                    if event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command {
                        switch event.charactersIgnoringModifiers {
                        case "r": self.menuRefresh(); return nil
                        case "/": WorkspaceSheets.shared.present(.shortcuts); return nil
                        default: break
                        }
                    }
                }
            } else if let window = event.window,
                      window !== self.popover.contentViewController?.view.window,
                      window.parent !== self.popover.contentViewController?.view.window,
                      window.sheetParent !== self.popover.contentViewController?.view.window,
                      window !== self.statusItem.button?.window,
                      window !== self.petWindow?.window,
                      window.level.rawValue < NSWindow.Level.popUpMenu.rawValue {
                // A popup menu tracks in its own window; selecting an item must
                // not tear down its parent popover before the action is delivered.
                self.dismissOutsidePanel()
            }
            return event
        }
        NotificationCenter.default.addObserver(self, selector: #selector(applicationDeactivated), name: NSApplication.didResignActiveNotification, object: nil)
        if CommandLine.arguments.contains("--show-detail") { openDetail() }
        let links = pendingLinks; pendingLinks = []
        for url in links { open(url) }
    }
    /// `aieyes://` links only navigate: the panel, a page or a settings page.
    func application(_ application: NSApplication, open urls: [URL]) {
        guard !CommandLine.arguments.contains("--render") else { return }
        guard statusItem != nil else { pendingLinks += urls; return }
        for url in urls { open(url) }
    }
    private func open(_ url: URL) {
        guard let link = AieyesLink(url) else { return }
        switch link {
        case .panel: if !popover.isShown { showPopover() }
        case .page(let page): openDetail(page: page)
        case .settings(let category, let section): model.openSettings(.init(category: category, section: section))
        }
    }
    @objc private func togglePopover() {
        guard let button = statusItem.button else { return }
        // Control-click is a right click on macOS: it opens the menu, not the panel.
        if NSApp.currentEvent?.type == .rightMouseUp || NSApp.currentEvent?.modifierFlags.contains(.control) == true {
            popover.performClose(nil)
            let menu = NSMenu()
            menu.autoenablesItems = false
            let visible = UserDefaults.standard.object(forKey: "aieyes.pet.enabled") as? Bool ?? true
            for (title, action) in NativeContextMenu.entries(pet: false, visible: visible, sampling: !model.runningEstimates.isEmpty) {
                if action == "separator" { menu.addItem(.separator()); continue }
                let selector: Selector = switch action {
                case "open-panel": #selector(showPopover)
                case "open": #selector(detailAction)
                case "settings": #selector(settingsAction)
                case "sampling": #selector(samplingAction)
                case "check-updates": #selector(updateAction)
                case "hide": #selector(togglePetAction)
                default: #selector(quitAction)
                }
                let item = menu.addItem(withTitle: title, action: selector, keyEquivalent: action == "settings" ? "," : action == "quit" ? "q" : "")
                item.target = self
            }
            statusItem.menu = menu; button.performClick(nil); statusItem.menu = nil; return
        }
        if popover.isShown { popover.performClose(nil) }
        else { showPopover() }
    }
    private func preparePopover(screen: NSScreen?) {
        let area = (screen ?? NSScreen.main)?.visibleFrame.size ?? NSSize(width: 1024, height: 800)
        let size = NSSize(width: min(PanelWidth.current.points, max(1, area.width - 24)), height: min(720, max(1, area.height - 34)))
        (popover.contentViewController as? PanelContainer)?.prepare(size: size)
        popover.contentSize = size
    }
    @objc private func showPopover() {
        closeOrbitPopover(.panelOpened)
        guard let button = statusItem.button else { return }
        preparePopover(screen: button.window?.screen)
        appearanceController?.updatePanel()
        popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
        model.setWindowVisible(true, window: "panel")
        NSApp.activate(ignoringOtherApps: true)
        // Stays highlighted while its panel is open, like system menu bar extras; set after the click's own tracking.
        DispatchQueue.main.async { [weak self] in if self?.popover.isShown == true { button.highlight(true) } }
    }
    private func toggleOrbitPopover(
        agent: PetOrbitAgent,
        anchorView: NSView,
        anchorRect: NSRect,
        preferredEdge: NSRectEdge,
        autoTriggered: Bool = false,
        preferredSessionID: String? = nil
    ) {
        if !autoTriggered && orbitPopover.isShown && activeOrbitProvider == agent.provider {
            closeOrbitPopover(.explicit)
            return
        }
        popover.performClose(nil)
        if orbitPopover.isShown { orbitPopover.performClose(nil) }
        guard let orbit = petWindow?.orbit else { return }
        let view = PetAgentSessionPopoverView(
            model: model,
            agent: agent,
            orbit: orbit,
            autoOpened: autoTriggered,
            preferredSessionID: preferredSessionID,
            onOpenSessions: { [weak self] in
                self?.closeOrbitPopover(.panelOpened)
                self?.openDetail(page: "sessions")
            },
            // The Close button marks its own sessions dismissed; finishing a request needs no mark.
            onClose: { [weak self] in
                self?.closeOrbitPopover(.panelOpened)
            }
        )
        let hosting = NSHostingController(rootView: view)
        hosting.sizingOptions = [.preferredContentSize]
        orbitPopover.contentViewController = hosting
        orbitPopover.appearance = NSApp.appearance
        if !InteractionPopoverPolicy.keepsFollowUp(shownProvider: activeOrbitProvider, nextProvider: agent.provider) {
            model.interaction.followUpSessionID = nil
        }
        activeOrbitProvider = agent.provider
        activeOrbitAgent = agent
        orbitAutoOpened = autoTriggered
        petWindow?.selectedOrbitProvider = agent.provider
        if !autoTriggered {
            NSApp.activate(ignoringOtherApps: true)
        }
        orbitPopover.show(relativeTo: anchorRect, of: anchorView, preferredEdge: preferredEdge)
    }
    /// Waiting sessions of the agent whose popover is open. Like the popover view, this falls back to
    /// the agent the popover was opened for while the orbit does not list it.
    private var orbitWaitingSessions: [LiveSession] {
        guard let provider = activeOrbitProvider, let orbit = petWindow?.orbit,
              let agent = orbit.agents.first(where: { $0.provider == provider })
                ?? activeOrbitAgent.flatMap({ $0.provider == provider ? $0 : nil }) else { return [] }
        return PetOrbitStore.activeSessions(for: agent, in: model.live.sessions).filter { $0.phase == .needsInput }
    }
    private func closeOrbitPopover(_ cause: InteractionPopoverPolicy.Cause) {
        // A session update only ever closes a popover that is on screen.
        if cause == .resolved && !orbitPopover.isShown { return }
        let waiting = orbitWaitingSessions
        guard InteractionPopoverPolicy.shouldClose(
            cause,
            autoOpened: orbitAutoOpened,
            // An unsent follow-up instruction protects the popover just like an unsent answer.
            hasDraft: orbitPopover.isShown && (model.interaction.hasActiveDraft(in: waiting)
                || model.interaction.followUpSessionID.map(model.interaction.hasActiveDraft(for:)) == true),
            hasWaiting: !waiting.isEmpty
        ) else { return }
        if InteractionPopoverPolicy.marksDismissed(cause) {
            model.interaction.markDismissed(sessions: waiting)
        }
        if orbitPopover.isShown { orbitPopover.performClose(nil) }
        model.interaction.followUpSessionID = nil
        activeOrbitProvider = nil
        orbitAutoOpened = false
        petWindow?.selectedOrbitProvider = nil
    }
    private func dismissOutsidePanel() { if popover.isShown && !model.isPinned { popover.performClose(nil) } }
    @objc private func applicationDeactivated() {
        dismissOutsidePanel()
        closeOrbitPopover(.appDeactivated)
    }
    func popoverDidShow(_ notification: Notification) {
        let target = (notification.object as? NSPopover) ?? popover
        if let window = target.contentViewController?.view.window {
            PanelContainer.keepAboveApplications(window)
            window.orderFrontRegardless()
        }
    }
    func popoverDidClose(_ notification: Notification) {
        if (notification.object as? NSPopover) === orbitPopover {
            // Switching badges closes and reopens the same popover; the late close notice
            // of the old content must not clear the state of the new one.
            guard !orbitPopover.isShown else { return }
            activeOrbitProvider = nil
            orbitAutoOpened = false
            petWindow?.selectedOrbitProvider = nil
            offerQueuedAutoPopup()
            return
        }
        statusItem.button?.highlight(false); model.setWindowVisible(false, window: "panel")
        offerQueuedAutoPopup()
    }
    /// Requests that arrived behind an open popover or during a pet drag get their turn once that is over.
    private func offerQueuedAutoPopup() {
        DispatchQueue.main.async { [weak self] in self?.model.interaction.drainAutoPopup() }
    }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        let windows = [detailWindow, accountSwitchWindow, digimonIntroWindow].compactMap { $0 } + Array(estimateWindows.values)
        if let window = windows.first(where: { $0.isKeyWindow }) ?? windows.first(where: { $0.isVisible || $0.isMiniaturized }) {
            showWindow(window)
        } else { showPopover() }
        return false
    }
    private func showWindow(_ window: NSWindow) {
        dockPresence.open(window)
        window.deminiaturize(nil)
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }
    @objc private func detailAction() { openDetail() }
    func menuOpenSettings() { model.openSettings(.init(category: "general")) }
    func menuShowPage(_ page: String) { openDetail(page: page) }
    func menuWhatsNew() { model.openWhatsNew() }
    func menuRefresh() {
        let panel = popover.isShown && popover.contentViewController?.view.window?.isKeyWindow == true
        let page = panel ? (UserDefaults.standard.string(forKey: NativePanelKey.panelPage.rawValue) ?? "agent") : model.detailPage
        model.refreshPage(page, compact: panel)
    }
    private func refreshVisibleServers() {
        let ids = model.detailPage == "servers" ? model.serverRefreshTargets(compact: false) : nil
        Task { await model.sampleHosts(hostIDs: ids) }
    }
    @objc private func settingsAction() { model.openSettings(.init(category: "general")) }
    @objc private func updateAction() { AppUpdater.shared.check() }
    @objc private func togglePetAction() {
        let visible = UserDefaults.standard.object(forKey: "aieyes.pet.enabled") as? Bool ?? true
        UserDefaults.standard.set(!visible, forKey: "aieyes.pet.enabled")
    }
    @objc private func quitAction() { NSApp.terminate(nil) }
    @objc private func samplingAction() { model.openSettings(.init(category: "general", section: "advanced")) }
    @objc private func wake() { model.resumeAfterWake() }
    private func scheduleTitleUpdate() {
        guard !titleUpdatePending else { return }
        titleUpdatePending = true
        DispatchQueue.main.async { [weak self] in
            self?.titleUpdatePending = false; self?.updateTitle()
        }
    }
    private func refreshLanguage() {
        measuredMenu = nil
        scheduleTitleUpdate()
        accountSwitchWindow?.title = L("切换账户")
        digimonIntroWindow?.title = L("数码兽桌宠")
        for (key, window) in estimateWindows {
            if let quota = model.dashboard.quotas.first(where: { key == $0.id + ":credits" || key == $0.id + ":quota" }) {
                window.title = quota.name + (key.hasSuffix(":credits") ? L(" · credit 价值") : L(" · 额度估值"))
            }
        }
        for case let item as NSMenuToolbarItem in detailWindow?.toolbar?.items ?? [] {
            for entry in item.menu.items where entry.tag < refreshTitles().count { entry.title = refreshTitles()[entry.tag] }
            item.label = L("刷新"); item.toolTip = L("刷新选项"); item.image = NSImage(systemSymbolName: "arrow.clockwise", accessibilityDescription: L("刷新选项"))
        }
    }
    private var documentEditedPending = false
    private func scheduleDocumentEditedUpdate() {
        guard detailWindow != nil, !documentEditedPending else { return }
        documentEditedPending = true
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.documentEditedPending = false
            self.syncDocumentEdited()
        }
    }
    private func syncDocumentEdited() {
        if let window = detailWindow, window.isDocumentEdited != model.settingsDirty {
            window.isDocumentEdited = model.settingsDirty
        }
    }
    private func updateTitle() {
        guard let button = statusItem?.button, let label = statusLabel else { return }
        let scale = button.window?.backingScaleFactor ?? 2
        let snapshot = model.menuStatus.snapshot
        let showCount = UserDefaults.standard.bool(forKey: NativePanelKey.showCount.rawValue)
        if measuredMenu != snapshot || measuredShowCount != showCount || measuredScale != scale {
            label.layoutSubtreeIfNeeded()
            let width = ceil(label.fittingSize.width * scale) / scale
            if statusItem.length != width { statusItem.length = width }
            measuredMenu = snapshot; measuredShowCount = showCount; measuredScale = scale
        }
        let width = statusItem.length
        let frame = NSRect(x: 0, y: 0, width: width, height: button.bounds.height)
        if label.frame != frame { label.frame = frame }
        var tooltip = L("Aieyes · 今日全部数据 · ") + model.sessionSummary + (model.sessionPhase.map { " · " + $0.label } ?? "")
        if !model.runningEstimates.isEmpty { tooltip += " · " + model.samplingSummary }
        if button.toolTip != tooltip { button.toolTip = tooltip; button.setAccessibilityLabel(tooltip) }
        DockBadge.update(waiting: model.sessions.filter { $0.phase == .needsInput }.count)
        // A width change in Settings also applies to a panel that is already open.
        let panelWidth = PanelWidth.current
        if panelWidth != appliedPanelWidth {
            appliedPanelWidth = panelWidth
            if popover.isShown { preparePopover(screen: popover.contentViewController?.view.window?.screen) }
        }
    }
    private func openDetail(page: String? = nil) {
        if let page { model.requestedDetailPage = page; model.detailPage = page }
        else if detailWindow == nil, let saved = UserDefaults.standard.string(forKey: NativePanelKey.detailPage.rawValue), ["agent", "analysis", "servers", "sessions", "settings"].contains(saved) { model.detailPage = saved }
        popover.performClose(nil)
        if detailWindow == nil {
            let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1080, height: 800), styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
            let toolbar = NSToolbar(identifier: "AieyesDetailsToolbar"); toolbar.delegate = self; toolbar.displayMode = .iconOnly; window.toolbar = toolbar; window.toolbarStyle = .unified
            window.contentMinSize = NSSize(width: 760, height: 480)
            window.title = "Aieyes"; window.titlebarAppearsTransparent = true; window.isReleasedWhenClosed = false
            window.contentView = NSHostingView(rootView: MainWindowView(model: model)); window.center(); window.delegate = self
            window.setFrameAutosaveName("AieyesDetails"); detailWindow = window
        }
        if let window = detailWindow { fitToVisibleScreen(window) }
        if let window = detailWindow { showWindow(window) }; model.setWindowVisible(true, window: "detail"); syncDocumentEdited()
    }
    func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] { [.flexibleSpace, .init("refresh")] }
    func toolbarDefaultItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] { toolbarAllowedItemIdentifiers(toolbar) }
    func toolbar(_ toolbar: NSToolbar, itemForItemIdentifier identifier: NSToolbarItem.Identifier, willBeInsertedIntoToolbar flag: Bool) -> NSToolbarItem? {
        guard identifier.rawValue == "refresh" else { return NSToolbarItem(itemIdentifier: identifier) }
        // A symbol with a menu, like other toolbars; each entry is disabled while its own refresh runs (validateMenuItem).
        let item = NSMenuToolbarItem(itemIdentifier: identifier), menu = NSMenu()
        for (index, title) in refreshTitles().enumerated() { let entry = NSMenuItem(title: title, action: #selector(toolbarRefresh(_:)), keyEquivalent: ""); entry.tag = index; entry.target = self; menu.addItem(entry) }
        item.menu = menu; item.showsIndicator = true; item.label = L("刷新"); item.toolTip = L("刷新选项")
        item.image = NSImage(systemSymbolName: "arrow.clockwise", accessibilityDescription: L("刷新选项"))
        return item
    }
    private func refreshTitles() -> [String] { [L("刷新本页"), L("同步记录"), L("刷新额度"), L("同步价格"), L("刷新服务器")] }
    @objc private func toolbarRefresh(_ sender: NSMenuItem) {
        switch sender.tag {
        case 0: model.refreshPage(model.detailPage, compact: false)
        case 1: Task { await model.scan() }
        case 2: Task { await model.refreshQuotas() }
        case 3: Task { await model.syncPrices() }
        case 4: refreshVisibleServers()
        default: break
        }
    }
    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        guard item.action == #selector(toolbarRefresh(_:)) else { return true }
        switch item.tag {
        case 0: return model.canRefreshPage(model.detailPage, compact: false)
        case 1: return !model.busy
        case 2: return !model.quotaBusy && model.hasQuotaAccounts
        case 3: return !model.busy && !model.quotaBusy
        case 4: return !model.hostRefreshBusy() && (model.detailPage != "servers" || !model.serverRefreshTargets(compact: false).isEmpty)
        default: return false
        }
    }
    private func openSettings() {
        openDetail(page: "settings")
        model.settingsWindowVisible = true
    }
    private func prepareUpdate() async -> Bool {
        model.installingUpdate = true
        var completed = false
        defer { if !completed { model.installingUpdate = false } }
        model.settingsRefreshTask?.cancel()
        var started: [String: Date] = [:], deadline = Date().addingTimeInterval(30)
        func blockers() -> [String] { Array(Set(model.updateBlockers + Array(AppUpdater.shared.operationBlockers.values))).sorted() }
        while !blockers().isEmpty {
            for task in blockers() where started[task] == nil { started[task] = Date() }
            let tasks = blockers().map { $0 + L("（已等待 ") + String(Int(Date().timeIntervalSince(started[$0] ?? Date()))) + L(" 秒）") }.joined(separator: "、")
            AppUpdater.shared.preparationStatus(L("等待当前任务完成：") + tasks)
            if Date() >= deadline {
                guard await updateChoice(L("更新仍在等待"), message: tasks + L("。可取消等待，回到对应页面处理。"), buttons: [L("继续等待"), L("取消并返回")]) == 0 else { return false }
                deadline = Date().addingTimeInterval(30)
            }
            do { try await Task.sleep(for: .milliseconds(250)) } catch { return false }
        }
        // Prepare nested editors first; saving a child may update its parent's draft.
        let editors = AppUpdater.shared.editorPreparations.sorted { $0.value.order > $1.value.order }.map(\.key)
        for id in editors {
            guard let editor = AppUpdater.shared.editorPreparations[id] else { continue }
            guard await editor.prepare() else { detailWindow?.makeKeyAndOrderFront(nil); return false }
            try? await Task.sleep(for: .milliseconds(100))
        }
        guard model.settingsDirty else { completed = await quiesceForUpdate(); return completed }
        openSettings()
        let response = await updateChoice(L("更新前保存配置更改？"), message: L("更新会重启 Aieyes。采样记录将保留。"), buttons: [L("保存并更新"), L("放弃更改并更新"), L("取消")])
        if response == 0 { completed = await model.saveSettingsDraft(); if completed { completed = await quiesceForUpdate() }; if !completed { AppUpdater.shared.preparationError = model.settingsMessage ?? L("设置保存失败，请检查设置页") }; return completed }
        if response == 1 { model.discardSettingsDraft(); completed = await quiesceForUpdate(); return completed }
        return false
    }
    private func quiesceForUpdate() async -> Bool {
        var blockers = await EngineClient.coordinateUpdate("operations.prepareUpdate")
        var deadline = Date().addingTimeInterval(30)
        while !blockers.isEmpty {
            AppUpdater.shared.preparationStatus(L("正在完成账户或配置操作：") + Array(Set(blockers)).sorted().joined(separator: "、"))
            do { try await Task.sleep(for: .milliseconds(250)) } catch { _ = await EngineClient.coordinateUpdate("operations.resume"); return false }
            if Date() >= deadline {
                guard await updateChoice(L("更新仍在等待"), message: blockers.joined(separator: "、"), buttons: [L("继续等待"), L("取消并返回")]) == 0 else { _ = await EngineClient.coordinateUpdate("operations.resume"); return false }
                deadline = Date().addingTimeInterval(30)
            }
            blockers = await EngineClient.coordinateUpdate("operations.status")
        }
        return true
    }
    private func openEstimate(_ quota: Quota, credits: Bool = false, group: String? = nil) {
        let key = quota.id + (credits ? ":credits" : ":quota")
        popover.performClose(nil)
        if let existing = estimateWindows[key], existing.isVisible || existing.isMiniaturized { showWindow(existing); return }
        let window = estimateWindows[key] ?? NSWindow(contentRect: NSRect(x: 0, y: 0, width: 530, height: 600), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        if estimateWindows[key] == nil {
            window.title = quota.name + (credits ? L(" · credit 价值") : L(" · 额度估值")); window.isReleasedWhenClosed = false
            window.contentMinSize = NSSize(width: 490, height: 360)
            // Estimate windows share one remembered size; each still opens centred.
            if let saved = UserDefaults.standard.string(forKey: Self.estimateSizeKey) {
                let size = NSSizeFromString(saved)
                if size.width >= 490, size.height >= 360 { window.setContentSize(size) }
            }
            window.center(); estimateWindows[key] = window
        }
        window.title = quota.name + (credits ? L(" · credit 价值") : L(" · 额度估值"))
        window.delegate = self
        window.contentView = NSHostingView(rootView: QuotaEstimateView(model: model, quota: quota, onClose: { [weak window] in window?.close() }, credits: credits, initialGroup: group))
        fitToVisibleScreen(window); showWindow(window)
    }
    private func openAccountSwitch(_ request: AccountSwitchRequest) {
        let returnToPopover = popover.isShown
        popover.performClose(nil)
        if let existing = accountSwitchWindow, accountSwitchRequest == request, existing.isVisible || existing.isMiniaturized { showWindow(existing); return }
        let window = accountSwitchWindow ?? NSWindow(contentRect: NSRect(x: 0, y: 0, width: DesignTokens.dialogTargetsWidth, height: 560), styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
        window.title = L("切换账户"); window.isReleasedWhenClosed = false
        window.minSize = NSSize(width: 620, height: 460)
        if window.frame.width < 680 || window.frame.height < 500 {
            window.setContentSize(NSSize(width: max(window.frame.width, DesignTokens.dialogTargetsWidth), height: max(window.frame.height, 560)))
        }
        let flow = UUID(); accountSwitchFlow = flow
        window.contentView = NSHostingView(rootView: AccountTargetsView(model: model, request: request, onClose: { [weak self, weak window] success in guard let self, self.accountSwitchFlow == flow else { return }; window?.close(); if success && returnToPopover { self.showPopover() } }))
        if accountSwitchWindow == nil { window.center(); window.setFrameAutosaveName("AieyesAccountSwitch") }
        accountSwitchWindow = window; accountSwitchRequest = request; fitToVisibleScreen(window); showWindow(window)
    }
    private func openDigimonIntro(isPreview: Bool) {
        if let existing = digimonIntroWindow, existing.isVisible || existing.isMiniaturized {
            digimonIntroIsPreview = isPreview
            showWindow(existing)
            return
        }
        digimonIntroIsPreview = isPreview
        let window = digimonIntroWindow ?? NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 560, height: 500),
            styleMask: [.titled, .closable],
            backing: .buffered,
            defer: false
        )
        window.title = L("数码兽桌宠")
        window.isReleasedWhenClosed = false
        window.delegate = self
        let hosting = NSHostingView(rootView: DigimonIntroView(
            model: model,
            isPreview: isPreview,
            onClose: { [weak window] in window?.close() }
        ))
        let fitting = hosting.fittingSize
        window.setContentSize(NSSize(width: 560, height: max(460, ceil(fitting.height))))
        window.contentView = hosting
        if digimonIntroWindow == nil { window.center() }
        digimonIntroWindow = window
        fitToVisibleScreen(window)
        showWindow(window)
    }
    private func fitToVisibleScreen(_ window: NSWindow) {
        guard let screen = window.screen ?? NSScreen.main else { return }
        let visible = screen.visibleFrame.insetBy(dx: 8, dy: 8)
        var frame = window.frame
        frame.size.width = min(frame.width, visible.width); frame.size.height = min(frame.height, visible.height)
        frame.origin.x = min(max(frame.minX, visible.minX), visible.maxX-frame.width)
        frame.origin.y = min(max(frame.minY, visible.minY), visible.maxY-frame.height)
        window.setFrame(frame, display: true)
    }
    func windowShouldClose(_ sender: NSWindow) -> Bool {
        guard sender === detailWindow else { return true }
        if approvingSettingsClose { approvingSettingsClose = false; return true }
        guard sender.attachedSheet == nil else { return false }
        if model.settingsSaving || model.repricing {
            let alert = NSAlert()
            alert.messageText = model.repricing ? L("正在重新计价…") : L("正在保存…")
            alert.informativeText = L("请等待当前操作完成后再关闭窗口。")
            alert.addButton(withTitle: L("好"))
            alert.beginSheetModal(for: sender) { _ in }
            return false
        }
        guard model.settingsDirty else { return true }
        let alert = NSAlert()
        alert.messageText = L("保存配置更改？")
        alert.informativeText = L("关闭设置前，保存全部配置，或放弃本次未保存的更改。Aieyes 将继续在菜单栏运行。")
        alert.addButton(withTitle: L("保存"))
        alert.addButton(withTitle: L("放弃更改"))
        alert.addButton(withTitle: L("取消"))
        alert.buttons[2].keyEquivalent = "\u{1b}"
        alert.beginSheetModal(for: sender) { [weak self, weak sender] response in
            guard let self, let sender else { return }
            if response == .alertFirstButtonReturn {
                Task { @MainActor in
                    if await self.model.saveSettingsDraft() { self.approvingSettingsClose = true; sender.performClose(nil) }
                }
            } else if response == .alertSecondButtonReturn {
                self.model.discardSettingsDraft(); self.approvingSettingsClose = true; sender.performClose(nil)
            }
        }
        return false
    }
    func windowWillClose(_ notification: Notification) {
        if let window = notification.object as? NSWindow, estimateWindows.values.contains(where: { $0 === window }) {
            rememberEstimateSize(window)
            // Keep window position, but release history, subscriptions and its IPC
            // reader. Reopening already creates a fresh estimate view.
            window.contentView = nil
        }
        if (notification.object as? NSWindow) === detailWindow { model.setWindowVisible(false, window: "detail") }
        if (notification.object as? NSWindow) === detailWindow { model.settingsWindowVisible = false }
        if let window = notification.object as? NSWindow, window === digimonIntroWindow {
            window.contentView = nil
            if !digimonIntroIsPreview {
                Task { await model.dismissDigimonIntro() }
            }
        }
    }
    private func rememberEstimateSize(_ window: NSWindow) {
        guard estimateWindows.values.contains(where: { $0 === window }) else { return }
        UserDefaults.standard.set(NSStringFromSize(window.contentRect(forFrameRect: window.frame).size), forKey: Self.estimateSizeKey)
    }
    func windowDidEndLiveResize(_ notification: Notification) {
        if let window = notification.object as? NSWindow { rememberEstimateSize(window) }
    }
    func windowDidChangeOcclusionState(_ notification: Notification) {
        guard let window = notification.object as? NSWindow else { return }
        let visible = window.occlusionState.contains(.visible) && !window.isMiniaturized
        if window === detailWindow { model.setWindowVisible(visible, window: "detail") }
        if window === detailWindow { model.settingsWindowVisible = visible && model.detailPage == "settings" }
    }
    func windowDidMiniaturize(_ notification: Notification) {
        if (notification.object as? NSWindow) === detailWindow { model.setWindowVisible(false, window: "detail") }
        if (notification.object as? NSWindow) === detailWindow { model.settingsWindowVisible = false }
        if let window = notification.object as? NSWindow, window === digimonIntroWindow {
            window.contentView = nil
            if !digimonIntroIsPreview {
                Task { await model.dismissDigimonIntro() }
            }
        }
    }
    func windowDidDeminiaturize(_ notification: Notification) {
        if (notification.object as? NSWindow) === detailWindow { model.setWindowVisible(true, window: "detail") }
        if (notification.object as? NSWindow) === detailWindow { model.settingsWindowVisible = model.detailPage == "settings" }
    }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if detailWindow?.attachedSheet != nil { detailWindow?.makeKeyAndOrderFront(nil); return .terminateCancel }
        guard model != nil else { return .terminateNow }
        if model.settingsSaving || model.repricing { quitAfterPendingWork(sender); return .terminateLater }
        guard model.settingsDirty else { return .terminateNow }
        openSettings()
        guard let window = detailWindow, window.attachedSheet == nil else { return .terminateCancel }
        askToSaveBeforeQuit(on: window, sender)
        return .terminateLater
    }
    /// Logout, restart and shutdown must not be held up by this app.
    private var sessionIsEnding: Bool {
        guard let event = NSAppleEventManager.shared().currentAppleEvent,
              event.eventClass == AEEventClass(kCoreEventClass), event.eventID == AEEventID(kAEQuitApplication),
              let reason = event.attributeDescriptor(forKeyword: AEKeyword(kAEQuitReason))?.enumCodeValue else { return false }
        return [kAELogOut, kAEReallyLogOut, kAEShowRestartDialog, kAEShowShutdownDialog, kAERestart, kAEShutDown].contains { OSType($0) == reason }
    }
    /// Saving and repricing are single core transactions. A user quit explains the wait and can be cancelled;
    /// an ending session waits briefly, then lets the unfinished transaction roll back.
    private func quitAfterPendingWork(_ sender: NSApplication) {
        let ending = sessionIsEnding
        var notice: NSAlert?
        quitWaitCancelled = false
        if !ending {
            openSettings()
            if let window = detailWindow, window.attachedSheet == nil {
                let alert = NSAlert()
                alert.messageText = model.repricing ? L("正在重新计价…") : L("正在保存…")
                alert.informativeText = L("完成后将自动退出。")
                alert.addButton(withTitle: L("取消退出"))
                alert.beginSheetModal(for: window) { [weak self] response in
                    guard response == .alertFirstButtonReturn else { return }
                    self?.quitWaitCancelled = true
                    sender.reply(toApplicationShouldTerminate: false)
                }
                notice = alert
            }
        }
        Task { @MainActor [weak self] in
            let deadline = Date().addingTimeInterval(10)
            while let self, let model = self.model, model.settingsSaving || model.repricing, !self.quitWaitCancelled, !ending || Date() < deadline {
                try? await Task.sleep(nanoseconds: 200_000_000)
            }
            guard let self, let model = self.model else { sender.reply(toApplicationShouldTerminate: true); return }
            if self.quitWaitCancelled { return }
            if let notice { notice.window.sheetParent?.endSheet(notice.window, returnCode: .abort) }
            guard !model.settingsSaving, !model.repricing, model.settingsDirty else { sender.reply(toApplicationShouldTerminate: true); return }
            self.openSettings()
            guard let window = self.detailWindow, window.attachedSheet == nil else { sender.reply(toApplicationShouldTerminate: false); return }
            self.askToSaveBeforeQuit(on: window, sender)
        }
    }
    private func askToSaveBeforeQuit(on window: NSWindow, _ sender: NSApplication) {
        let alert = NSAlert()
        alert.messageText = L("退出前保存配置更改？")
        alert.informativeText = L("保存全部配置，或放弃本次未保存的更改。")
        alert.addButton(withTitle: L("保存并退出"))
        alert.addButton(withTitle: L("放弃更改并退出"))
        alert.addButton(withTitle: L("取消"))
        alert.buttons[2].keyEquivalent = "\u{1b}"
        alert.beginSheetModal(for: window) { [weak self] response in
            guard let self else { sender.reply(toApplicationShouldTerminate: false); return }
            if response == .alertFirstButtonReturn {
                Task { @MainActor in sender.reply(toApplicationShouldTerminate: await self.model.saveSettingsDraft()) }
            } else if response == .alertSecondButtonReturn {
                self.model.discardSettingsDraft(); sender.reply(toApplicationShouldTerminate: true)
            } else { sender.reply(toApplicationShouldTerminate: false) }
        }
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }
    func applicationWillTerminate(_ notification: Notification) {
        if let globalClickMonitor { NSEvent.removeMonitor(globalClickMonitor) }; if let localEventMonitor { NSEvent.removeMonitor(localEventMonitor) }
        model?.stop()
    }
    private func capture<V: View>(_ content: V, size: NSSize, dark: Bool, to url: URL, opaqueBackground: Bool = true) async throws {
        // Optional subset for focused native UI regression captures.
        if let names = ProcessInfo.processInfo.environment["AIEYES_UI_CAPTURE_NAMES"],
           !names.split(separator: ",").contains(Substring(url.deletingPathExtension().lastPathComponent)) { return }
        let view = NSHostingView(rootView: content.frame(width: size.width, height: size.height).background(opaqueBackground ? Color(nsColor: .windowBackgroundColor) : Color.clear).environment(\.colorScheme, dark ? .dark : .light))
        view.frame = NSRect(origin: .zero, size: size)
        let window = NSWindow(contentRect: view.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.isOpaque = opaqueBackground
        window.backgroundColor = opaqueBackground ? .windowBackgroundColor : .clear
        window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        window.contentView = view
        window.setFrameOrigin(NSPoint(x: -20000, y: -20000))
        window.orderBack(nil)
        defer { window.close() }
        try await Task.sleep(nanoseconds: 200_000_000)
        view.layoutSubtreeIfNeeded()
        view.displayIfNeeded()
        guard let bitmap = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { throw ClientError.message(L("界面渲染失败")) }
        view.cacheDisplay(in: view.bounds, to: bitmap)
        if let data = bitmap.representation(using: .png, properties: [:]) { try data.write(to: url) }
    }
    private func captureSetupGuide(to root: URL) async throws {
        let saved = UserDefaults.standard.volatileDomain(forName: UserDefaults.argumentDomain)
        defer { UserDefaults.standard.setVolatileDomain(saved, forName: UserDefaults.argumentDomain) }
        for dark in [false, true] {
            let theme = dark ? "dark" : "light"
            var preview = saved
            preview["setup.scene.v1"] = "mixed"; preview["setup.expanded.v2"] = ""
            UserDefaults.standard.setVolatileDomain(preview, forName: UserDefaults.argumentDomain)
            try await capture(SetupGuideView(model: model, finish: {}), size: NSSize(width: 900, height: 800), dark: dark, to: root.appendingPathComponent("setup-guide-\(theme).png"))
            preview["setup.expanded.v2"] = "network"
            UserDefaults.standard.setVolatileDomain(preview, forName: UserDefaults.argumentDomain)
            try await capture(SetupGuideView(model: model, finish: {}), size: NSSize(width: 900, height: 1200), dark: dark, to: root.appendingPathComponent("setup-network-\(theme).png"))
            try await capture(SetupGuideView(model: model, finish: {}), size: NSSize(width: 546, height: 700), dark: dark, to: root.appendingPathComponent("setup-minimum-\(theme).png"))
            if let source = model.settings.sources.first(where: { $0.hostId != nil }), let machine = source.hostId, let account = model.settings.accounts.first(where: { $0.uses(source) }) {
                try await capture(AccountDevicesView(model: model, account: account, initialMachineID: machine, initialSection: "command"), size: NSSize(width: 680, height: 650), dark: dark, to: root.appendingPathComponent("setup-device-command-\(theme).png"))
            }
        }
    }
    /// Sessions for the sessions-page snapshot; the preview core reports none. Lifecycle
    /// metadata only, exactly like the real list: no prompts, tool arguments or replies.
    private func previewSessions() -> [LiveSession] {
        let now = Date().timeIntervalSince1970
        func session(_ id: String, _ provider: String, _ phase: SessionPhase, project: String, started: Double, ended: Double? = nil,
                     host: (id: String, name: String)? = nil, usage: SessionUsage? = nil) -> LiveSession {
            var value = LiveSession(id: id, source: Format.provider(provider), phase: phase, updatedAt: Date(timeIntervalSince1970: now - (ended ?? 0)))
            value.provider = provider; value.workspace = "/Users/preview/dev/" + project
            value.turnStartedAt = (now - started) * 1000
            if let ended { value.turnEndedAt = (now - ended) * 1000 }
            if let host { value.machineId = host.id; value.machine = host.name } else { value.pid = 4242; value.processStart = (now - started - 30) * 1000 }
            value.usage = usage
            return value
        }
        var idle = LiveSession(id: "preview-idle", source: "Codex", phase: .idle, updatedAt: Date(timeIntervalSince1970: now))
        idle.provider = "codex"
        return [
            session("preview-1", "codex", .needsInput, project: "billing-api", started: 254,
                    usage: SessionUsage(sessionTokens: 1_240_000, turnTokens: 8_400, turnOutputTokens: 1_900, outputTokensPerSecond: 42)),
            session("preview-2", "claude", .tool, project: "checkout-web", started: 96,
                    usage: SessionUsage(sessionTokens: 310_000, turnTokens: 24_000, turnOutputTokens: 6_100, outputTokensPerSecond: 18.4)),
            session("preview-3", "codex", .thinking, project: "docs-site", started: 18),
            session("preview-4", "claude", .complete, project: "billing-api", started: 640, ended: 210,
                    usage: SessionUsage(sessionTokens: 88_000, turnTokens: 41_000, turnOutputTokens: 9_800, outputTokensPerSecond: 31)),
            session("preview-5", "codex", .failed, project: "data-pipeline", started: 1_500, ended: 1_020),
            session("preview-6", "claude", .working, project: "checkout-web", started: 420, host: ("preview-host", "build-01")),
            idle,
        ]
    }
    private func renderSnapshots(to directory: String) async {
        do {
            let info: CoreInfo = try await model.engine.call("hello")
            try model.acceptCoreInfo(info)
            model.settings = try await model.engine.call("settings.get"); model.settingsDraft = model.settings; model.settingsLoaded = true
            await model.loadAccountStatuses()
            await model.reload()
            await model.loadPrices()
            await model.refreshSessions()
            await model.loadPetLibrary()
            await model.testNetwork()
            if ProcessInfo.processInfo.environment["AIEYES_UI_SCENARIO"] != nil { await model.scan(); await model.refreshQuotas(); await model.sampleHosts() }
            // The servers page reads its minute history through the same call as the running app.
            model.outbound.attach(model); await model.outbound.refreshHistory()
            UserDefaults.standard.setVolatileDomain(NativePanelKey.snapshotOverrides(panelQuotaExpanded: model.quotaAccounts.count <= 1), forName: UserDefaults.argumentDomain)
            let root = URL(fileURLWithPath: directory)
            try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
            if ProcessInfo.processInfo.environment["AIEYES_UI_LAYOUT_ONLY"] == "1" {
                for dark in [false, true] {
                    let theme = dark ? "dark" : "light"
                    if let quota = model.dashboard.quotas.first {
                        for width in [360, 414, 620, 1000] {
                            try await capture(QuotaCard(quota: quota, compact: true, collapsible: true, defaultExpanded: false), size: NSSize(width: width, height: 230), dark: dark, to: root.appendingPathComponent("quota-summary-\(width)-\(theme).png"))
                        }
                    }
                    if let host = model.settings.hosts.first {
                        for width in [360, 620, 1000] {
                            try await capture(ServerCard(host: host, result: model.hosts.first { $0.id == host.id }, compact: false), size: NSSize(width: width, height: 720), dark: dark, to: root.appendingPathComponent("server-four-gpu-\(width)-\(theme).png"))
                        }
                    }
                    try await capture(RootView(model: model), size: NSSize(width: 450, height: 720), dark: dark, to: root.appendingPathComponent("overview-panel-\(theme).png"))
                }
                for dark in [false, true] {
                    let theme = dark ? "dark" : "light"
                    for width in [450, 760, 1080] {
                        try await capture(Heatmap(days: model.dashboard.heatmap, cost: false).padding(16), size: NSSize(width: width, height: 260), dark: dark, to: root.appendingPathComponent("heat-\(width)-\(theme).png"))
                        try await capture(Heatmap(days: Array(model.dashboard.heatmap.prefix(14)), cost: false).padding(16), size: NSSize(width: width, height: 260), dark: dark, to: root.appendingPathComponent("heat-short-\(width)-\(theme).png"))
                        try await capture(DailyUsage(days: model.dashboard.trendDays, rows: model.dashboard.dayModels, compact: false).padding(16), size: NSSize(width: width, height: 440), dark: dark, to: root.appendingPathComponent("daily-\(width)-\(theme).png"))
                    }
                    try await capture(ScrollView { PanelAccountsView(model: model).padding(20) }, size: NSSize(width: 488, height: 528), dark: dark, to: root.appendingPathComponent("panel-accounts-\(theme).png"))
                }
                model.stop(); NSApp.terminate(nil); return
            }
            if ProcessInfo.processInfo.environment["AIEYES_UI_RINGS_ONLY"] == "1" {
                // Quota ring styles in the panel and the main window, plus the menu bar ring.
                for dark in [false, true] {
                    let theme = dark ? "dark" : "light"
                    for style in QuotaCardStyle.allCases where style != .card {
                        var preview = UserDefaults.standard.volatileDomain(forName: UserDefaults.argumentDomain)
                        preview[NativePanelKey.panelQuotaStyle.rawValue] = style.rawValue; preview[NativePanelKey.detailQuotaStyle.rawValue] = style.rawValue
                        UserDefaults.standard.setVolatileDomain(preview, forName: UserDefaults.argumentDomain)
                        try await capture(RootView(model: model), size: NSSize(width: 450, height: 1100), dark: dark, to: root.appendingPathComponent("rings-\(style.rawValue)-panel-\(theme).png"))
                        try await capture(RootView(model: model, compact: false), size: NSSize(width: 1080, height: 1000), dark: dark, to: root.appendingPathComponent("rings-\(style.rawValue)-main-\(theme).png"))
                    }
                    try await capture(MenuActivityLabel(model: model), size: NSSize(width: 180, height: 28), dark: dark, to: root.appendingPathComponent("rings-menu-\(theme).png"))
                }
                model.stop(); NSApp.terminate(nil); return
            }
            if ProcessInfo.processInfo.environment["AIEYES_UI_SETUP_ONLY"] == "1" {
                try await captureSetupGuide(to: root)
                model.stop(); NSApp.terminate(nil); return
            }
            if ProcessInfo.processInfo.environment["AIEYES_UI_WORKSPACE_ONLY"] == "1" {
                for dark in [false, true] {
                    for page in ["agent", "analysis", "servers", "sessions", "settings"] {
                        model.detailPage = page; model.settingsTab = "integrations"; model.settingsAgent = "codex"
                        // "workspace-sessions-*" already names the panel session strip below.
                        let name = page == "sessions" ? "sessions-page" : page
                        try await capture(MainWindowView(model: model), size: NSSize(width: 1080, height: 800), dark: dark, to: root.appendingPathComponent("workspace-\(name)-\(dark ? "dark" : "light").png"))
                        if page == "agent" { try await capture(MainWindowView(model: model), size: NSSize(width: 1280, height: 900), dark: dark, to: root.appendingPathComponent("workspace-agent-1280-\(dark ? "dark" : "light").png")) }
                        try await capture(MainWindowView(model: model), size: NSSize(width: 760, height: 480), dark: dark, to: root.appendingPathComponent("workspace-\(name)-small-\(dark ? "dark" : "light").png"))
                    }
                    model.detailPage = "agent"
                    for height in [720, 440] {
                        model.panelHeight = CGFloat(height)
                        try await capture(RootView(model: model), size: NSSize(width: 450, height: height), dark: dark, to: root.appendingPathComponent("workspace-panel-\(height)-\(dark ? "dark" : "light").png"))
                    }
                    model.panelHeight = 720
                    try await capture(RootView(model: model).environment(\.previewAccessibleSurfaces, true), size: NSSize(width: 450, height: 720), dark: dark, to: root.appendingPathComponent("workspace-panel-accessible-\(dark ? "dark" : "light").png"))
                    var preview = UserDefaults.standard.volatileDomain(forName: UserDefaults.argumentDomain)
                    preview[NativePanelKey.panelSessions.rawValue] = true
                    UserDefaults.standard.setVolatileDomain(preview, forName: UserDefaults.argumentDomain)
                    try await capture(RootView(model: model), size: NSSize(width: 450, height: 720), dark: dark, to: root.appendingPathComponent("workspace-sessions-\(dark ? "dark" : "light").png"))
                    preview[NativePanelKey.panelSessions.rawValue] = false
                    UserDefaults.standard.setVolatileDomain(preview, forName: UserDefaults.argumentDomain)
                }
                NSApp.terminate(nil); return
            }
            for dark in [false, true] {
                try await capture(RootView(model: model), size: NSSize(width: 450, height: 720), dark: dark, to: root.appendingPathComponent("translucent-panel-\(dark ? "dark" : "light").png"), opaqueBackground: false)
                try await capture(RootView(model: model).environment(\.previewAccessibleSurfaces, true), size: NSSize(width: 450, height: 720), dark: dark, to: root.appendingPathComponent("opaque-panel-\(dark ? "dark" : "light").png"), opaqueBackground: false)
                for compact in [true, false] {
                    try await capture(RootView(model: model, compact: compact), size: NSSize(width: compact ? 450 : 1080, height: compact ? 720 : 1000), dark: dark, to: root.appendingPathComponent("\(compact ? "menubar" : "dashboard")-\(dark ? "dark" : "light").png"))
                }
                let sessions = model.sessions, unavailable = model.sessionsUnavailable
                model.sessionsUnavailable = false
                for phase in [SessionPhase.idle, .working, .thinking, .tool, .complete, .interrupted, .unknown] {
                    model.sessions = phase == .idle ? [] : [LiveSession(id: "preview", source: "Codex", phase: phase, updatedAt: Date())]
                    try await capture(MenuActivityLabel(model: model), size: NSSize(width: 180, height: 28), dark: dark, to: root.appendingPathComponent("menu-symbol-\(phase.symbol)-\(dark ? "dark" : "light").png"))
                }
                model.sessions = sessions; model.sessionsUnavailable = unavailable
            }
            try await capture(TokenBreakdown(tokens: model.dashboard.summary.tokens, inline: true), size: NSSize(width: 414, height: 90), dark: false, to: root.appendingPathComponent("token-breakdown.png"))
            for tab in ["sources", "accounts", "servers", "prices", "wakeups", "pets", "general"] {
                model.settingsTab = tab
                for dark in [false, true] { try await capture(SettingsView(model: model), size: NSSize(width: 760, height: 600), dark: dark, to: root.appendingPathComponent("settings-\(tab)-\(dark ? "dark" : "light").png")) }
            }
            model.settingsTab = "servers"
            for dark in [false, true] {
                try await capture(SettingsView(model: model), size: NSSize(width: 620, height: 440), dark: dark, to: root.appendingPathComponent("settings-servers-small-\(dark ? "dark" : "light").png"))
            }
            model.settingsTab = "integrations"
            for agent in model.agentConfigurations {
                model.settingsAgent = agent.provider
                for dark in [false, true] {
                    try await capture(SettingsView(model: model), size: NSSize(width: 760, height: 600), dark: dark, to: root.appendingPathComponent("settings-agent-\(agent.provider)-\(dark ? "dark" : "light").png"))
                    if agent.provider != "deepseek" {
                        try await capture(AgentValuationView(model: model, provider: agent.provider), size: NSSize(width: 660, height: 650), dark: dark, to: root.appendingPathComponent("agent-valuation-\(agent.provider)-\(dark ? "dark" : "light").png"))
                    }
                }
            }
            model.settingsAgent = "codex"; model.settingsTab = "general"
            for page in SettingsIndex.generalPageKeys {
                model.generalPage = page
                for dark in [false, true] {
                    try await capture(SettingsView(model: model), size: NSSize(width: 760, height: 600), dark: dark, to: root.appendingPathComponent("settings-general-\(page)-\(dark ? "dark" : "light").png"))
                }
            }
            await model.loadPetLibrary()
            if !model.petLibrary.isEmpty {
                for dark in [false, true] {
                    try await capture(PetLibraryView(model: model).padding(20).environment(\.surfaceActive, true), size: NSSize(width: 530, height: 530), dark: dark, to: root.appendingPathComponent("pet-library-\(dark ? "dark" : "light").png"))
                }
            }
            model.generalPage = "appearance"
            if let connection = model.settings.codexApis?.first {
                for dark in [false, true] {
                    try await capture(Form { CodexAPISettingsSection(model: model) }.formStyle(.grouped), size: NSSize(width: 760, height: 600), dark: dark, to: root.appendingPathComponent("codex-api-settings-\(dark ? "dark" : "light").png"))
                    try await capture(CodexAPIEditor(model: model, connection: connection, onSaved: {}), size: NSSize(width: 630, height: 670), dark: dark, to: root.appendingPathComponent("codex-api-editor-\(dark ? "dark" : "light").png"))
                }
            }
            if let account = model.settings.accounts.first {
                for dark in [false, true] { try await capture(AccountDevicesView(model: model, account: account), size: NSSize(width: 680, height: 650), dark: dark, to: root.appendingPathComponent("account-devices-\(dark ? "dark" : "light").png")) }
            }
            for dark in [false, true] {
                try await capture(RootView(model: model, compact: false, page: "servers"), size: NSSize(width: 1080, height: 800), dark: dark, to: root.appendingPathComponent("servers-\(dark ? "dark" : "light").png"))
                do {
                    let theme = dark ? "dark" : "light"
                    let sessions = model.sessions, unavailable = model.sessionsUnavailable
                    try await capture(SessionsPage(model: model), size: NSSize(width: 1080, height: 800), dark: dark, to: root.appendingPathComponent("sessions-empty-\(theme).png"))
                    model.sessions = previewSessions(); model.sessionsUnavailable = false
                    try await capture(SessionsPage(model: model), size: NSSize(width: 1080, height: 800), dark: dark, to: root.appendingPathComponent("sessions-\(theme).png"))
                    try await capture(SessionsPage(model: model), size: NSSize(width: 760, height: 480), dark: dark, to: root.appendingPathComponent("sessions-minimum-\(theme).png"))
                    model.sessions = sessions; model.sessionsUnavailable = unavailable
                }
                if let host = model.settings.hosts.first {
                    for compact in [false, true] {
                        let key = NativePanelKey.expansion(.server, id: host.id, compact: compact)
                        let previous = UserDefaults.standard.object(forKey: key)
                        defer { if let previous { UserDefaults.standard.set(previous, forKey: key) } else { UserDefaults.standard.removeObject(forKey: key) } }
                        for expanded in [false, true] {
                            UserDefaults.standard.set(expanded, forKey: key)
                            let card = ServerCard(host: host, result: model.hosts.first { $0.id == host.id }, compact: compact)
                            let name = "server-" + (compact ? "panel" : "minimum") + (expanded ? "-expanded" : "-folded") + (dark ? "-dark" : "-light") + ".png"
                            try await capture(card, size: NSSize(width: compact ? 360 : 620, height: expanded ? 900 : 640), dark: dark, to: root.appendingPathComponent(name))
                        }
                    }
                    for compact in [false, true] {
                        let card = ServerCard(host: host, result: model.hosts.first { $0.id == host.id }, trend: model.hostTrend(host.id), compact: compact)
                        try await capture(card, size: NSSize(width: compact ? 360 : 620, height: 640), dark: dark, to: root.appendingPathComponent("server-trend-" + (compact ? "panel" : "minimum") + (dark ? "-dark" : "-light") + ".png"))
                    }
                }
                model.panelHeight = 540
                try await capture(RootView(model: model), size: NSSize(width: 450, height: 540), dark: dark, to: root.appendingPathComponent("low-panel-\(dark ? "dark" : "light").png"))
                model.panelHeight = 720
                try await capture(RootView(model: model, compact: false), size: NSSize(width: 760, height: 480), dark: dark, to: root.appendingPathComponent("minimum-detail-\(dark ? "dark" : "light").png"))
                try await capture(RootView(model: model).environment(\.previewAccessibleSurfaces, true), size: NSSize(width: 450, height: 720), dark: dark, to: root.appendingPathComponent("increased-contrast-\(dark ? "dark" : "light").png"))
                for (kind, id) in [("host", model.settings.hosts.first?.id), ("source", model.settings.sources.first?.id), ("account", model.settings.accounts.first?.key)] {
                    if let id, let request = model.removalRequest(kind, id: id) {
                        try await capture(DangerConfirmation(title: request.title, explanation: request.explanation, affected: request.affected, confirmLabel: kind == "host" ? L("移除服务器") : L("确认移除"), cancel: {}, confirm: {}), size: NSSize(width: 510, height: 340), dark: dark, to: root.appendingPathComponent("confirm-\(kind)-\(dark ? "dark" : "light").png"))
                    }
                }
            }
            try await captureSetupGuide(to: root)
            for dark in [false, true] {
                let preview = SSHConfigResult(path: "~/.ssh/config", hosts: [.init(alias: "gpu-lab", hostName: "10.0.0.1", user: "alice", port: 2200), .init(alias: "dev-server", hostName: "dev.example", user: nil, port: nil)], warnings: [L("Match 条件未执行；预览地址仅供参考，连接仍使用原 SSH 配置")])
                try await capture(SSHConfigImportView(model: model, preview: preview), size: NSSize(width: 650, height: 600), dark: dark, to: root.appendingPathComponent("ssh-import-\(dark ? "dark" : "light").png"))
            }
            model.settingsTab = "prices"
            try await capture(SettingsView(model: model), size: NSSize(width: 620, height: 440), dark: false, to: root.appendingPathComponent("settings-prices-small.png"))
            // Seven models: the ring shows the top five plus "其他"; each list row carries its swatch.
            let rankedModels = (1...7).map { Aggregate(key: "model-\($0)", total: Double(8 - $0) * 10_000, cost: Double(8 - $0)) }
            for dark in [false, true] {
                try await capture(ModelChart(models: rankedModels, cost: false, showRanks: true).padding(16), size: NSSize(width: 560, height: 360), dark: dark, to: root.appendingPathComponent("model-ranks-\(dark ? "dark" : "light").png"))
                try await capture(ModelChart(models: rankedModels, cost: false), size: NSSize(width: 560, height: 260), dark: dark, to: root.appendingPathComponent("model-chart-\(dark ? "dark" : "light").png"))
                try await capture(WakeEditor(model: model, task: WakeTask(times: ["08:00", "21:30"]), deployed: false) { _ in }, size: NSSize(width: 560, height: 640), dark: dark, to: root.appendingPathComponent("wake-editor-\(dark ? "dark" : "light").png"))
            }
            let savedSources = model.settings.sources, savedDashboard = model.dashboard
            model.settings.sources = []; model.settingsDraft = model.settings; model.dashboard = Dashboard()
            model.panelHeight = 540
            try await capture(RootView(model: model), size: NSSize(width: 450, height: 540), dark: false, to: root.appendingPathComponent("onboarding-small.png"))
            model.settings.sources = savedSources; model.settingsDraft = model.settings; model.dashboard = savedDashboard
            model.selectedSource = savedSources.first?.id ?? "all"
            model.selectedModel = model.dashboard.modelOptions?.first ?? "gpt-review"
            try await capture(RootView(model: model), size: NSSize(width: 450, height: 540), dark: false, to: root.appendingPathComponent("filtered-panel-small.png"))
            model.selectedSource = "all"; model.selectedModel = "all"; model.panelHeight = 720
            model.selectedModel = "ui-filter-failure"
            await model.reload()
            try await capture(RootView(model: model, compact: false, page: "analysis"), size: NSSize(width: 760, height: 480), dark: false, to: root.appendingPathComponent("filter-failed.png"))
            model.selectedModel = "all"; await model.reload()
            try await capture(RootView(model: model, compact: false, page: "analysis"), size: NSSize(width: 760, height: 480), dark: false, to: root.appendingPathComponent("filter-restored.png"))
            if let quota = model.dashboard.quotas.first {
                for dark in [false, true] {
                    try await capture(AccountObservedQuota(model: model, quota: quota, collapsible: false), size: NSSize(width: 340, height: 450), dark: dark, to: root.appendingPathComponent("quota-device-counts-\(dark ? "dark" : "light").png"))
                }
                try await capture(QuotaCard(quota: quota), size: NSSize(width: 420, height: 450), dark: false, to: root.appendingPathComponent("single-quota.png"))
            }
            for dark in [false, true] {
                if let agy = model.dashboard.quotas.first(where: { $0.provider == "antigravity" }) {
                    try await capture(QuotaCard(quota: agy, compact: true, onEstimate: { _ in }, quotaHistory: (model.dashboard.quotaEstimates ?? []).filter { $0.accountKey == agy.id }), size: NSSize(width: 414, height: 460), dark: dark, to: root.appendingPathComponent("agy-compact-\(dark ? "dark" : "light").png"))
                }
                if let account = model.dashboard.quotas.first(where: { $0.provider == "codex" }) {
                    try await capture(QuotaEstimateView(model: model, quota: account), size: NSSize(width: 518, height: 620), dark: dark, to: root.appendingPathComponent("quota-estimate-\(dark ? "dark" : "light").png"))
                    try await capture(QuotaEstimateView(model: model, quota: account, credits: true), size: NSSize(width: 518, height: 620), dark: dark, to: root.appendingPathComponent("credit-estimate-\(dark ? "dark" : "light").png"))
                }
            }
            try await capture(ScrollView { PanelAccountsView(model: model).padding(20) }, size: NSSize(width: 488, height: 528), dark: false, to: root.appendingPathComponent("panel-accounts.png"))
            if let quota = model.dashboard.quotas.first {
                var overrides = UserDefaults.standard.volatileDomain(forName: UserDefaults.argumentDomain)
                overrides[NativePanelKey.expansion(.quota, id: quota.id, compact: true)] = false
                UserDefaults.standard.setVolatileDomain(overrides, forName: UserDefaults.argumentDomain)
                try await capture(QuotaCard(quota: quota, compact: true, collapsible: true), size: NSSize(width: 414, height: 200), dark: false, to: root.appendingPathComponent("quota-folded-summary.png"))
                try await capture(QuotaCard(quota: quota, compact: true, collapsible: true), size: NSSize(width: 414, height: 200), dark: true, to: root.appendingPathComponent("quota-folded-summary-dark.png"))
                var dormant = quota
                for index in dormant.windows.indices { dormant.windows[index].resetsAt = Date().timeIntervalSince1970 - 86400 }
                try await capture(QuotaCard(quota: dormant), size: NSSize(width: 414, height: 450), dark: false, to: root.appendingPathComponent("quota-dormant-reset.png"))
                dormant.windows = [QuotaWindow(name: "5h", usedPercent: 0, windowMinutes: 300, resetsAt: Date().timeIntervalSince1970 + 7200), QuotaWindow(name: "7d", usedPercent: 20, windowMinutes: 10080, resetsAt: Date().timeIntervalSince1970 + 172800)]
                try await capture(QuotaCard(quota: dormant), size: NSSize(width: 414, height: 450), dark: false, to: root.appendingPathComponent("quota-full-window-reset.png"))
            }
            try await capture(QuotaOrderView(model: model).padding(20), size: NSSize(width: 520, height: 640), dark: false, to: root.appendingPathComponent("quota-order.png"))
            for provider in ["antigravity", "deepseek"] {
                let source = AgentSource(name: Format.provider(provider), provider: provider, path: "")
                try await capture(SourceEditor(source: source, hosts: model.settings.hosts, onSave: { _ in }), size: NSSize(width: 570, height: 660), dark: false, to: root.appendingPathComponent(provider + "-source.png"))
            }
            if let host = model.settings.hosts.first {
                try await capture(HostEditor(host: host, onSave: { _, _ in }), size: NSSize(width: 620, height: 650), dark: false, to: root.appendingPathComponent("host-editor.png"))
            }
            if let source = model.settings.sources.first(where: { $0.hostId != nil }) {
                try await capture(SourceEditor(source: source, hosts: model.settings.hosts, onSave: { _ in }), size: NSSize(width: 570, height: 660), dark: false, to: root.appendingPathComponent("remote-source.png"))
            }
        } catch { fputs("\(error.localizedDescription)\n", stderr); model.stop(); exit(1) }
        model.stop(); NSApp.terminate(nil)
    }
}

private final class StatusHostingView: NSHostingView<MenuActivityLabel> {
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
}
