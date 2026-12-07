#!/usr/bin/env python3
"""Render the current native macOS UI with the promo fixture, at 2x Retina, for the promo videos.

Uses real macOS windows (NavigationSplitView + .listStyle(.sidebar) + unified NSToolbar
for MainWindowView, real PanelPopover/NSPopover + PanelContainer for 450x720 panels, and
active key windows for dialogs) captured via WindowServer at 2x Retina.
No production sources, saved preferences, accounts or app bundles are modified.
"""
import argparse
import os
from pathlib import Path
import platform
import plistlib
import shutil
import struct
import subprocess
import sys

parser = argparse.ArgumentParser()
parser.add_argument("--language", choices=["all", "en", "zh-CN"], default="all")
parser.add_argument("--skip-build", action="store_true")
parser.add_argument("--theme", choices=["dark", "light"], default="dark")
parser.add_argument("--story", choices=["overview", "workday", "suite"], default="overview",
                    help="workday renders the Chinese day-in-the-life shots; suite renders all 3 v0.2.25 daily-coding promo videos")
args = parser.parse_args()
languages = ["en", "zh-CN"] if args.language == "all" else [args.language]
if args.story in ("workday", "suite") and languages != ["zh-CN"]:
    parser.error(f"--story {args.story} is Chinese only; pass --language zh-CN")
ROOT = Path(__file__).resolve().parents[2]
WORK = ROOT / ".local/promo"
SOURCE = WORK / "native-source"
APP = WORK / "AieyesPromo.app"
STAMP = "Date(timeIntervalSince1970: promoStamp)"
# Workday & suite moments on 2026-10-21 (UTC+08:00): state -> clock.
MOMENTS = {
    "morning": 1792550400, "switched": 1792550700, "afternoon": 1792570800,
    "evening": 1792584600, "night": 1792593000,
    "suite_light": 1792584060, "suite_dark": 1792584600,
}

PROMO_CAPTURE_SWIFT = r'''
import AppKit
import SwiftUI

final class PromoMainWindow: NSWindow {
    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }
}

final class PromoDialogWindow: NSWindow {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }
    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }
}

final class PromoBackdropWindow: NSWindow {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }
}

@MainActor final class PromoPanelContainer: NSViewController {
    private let model: AppModel
    private let page: String
    init(model: AppModel, page: String) {
        self.model = model
        self.page = page
        super.init(nibName: nil, bundle: nil)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is unavailable") }
    func prepare(size: NSSize) {
        model.panelWidth = size.width
        model.panelHeight = size.height
        preferredContentSize = size
        view.setFrameSize(size)
        for child in view.subviews { child.frame = view.bounds }
        view.needsLayout = true
        view.layoutSubtreeIfNeeded()
    }
    override func loadView() {
        let container = NSView(frame: NSRect(x: 0, y: 0, width: model.panelWidth, height: model.panelHeight))
        let background = PanelTintView()
        let content = NSHostingView(rootView: RootView(model: model, page: page, nativePanelBackground: true))
        content.sizingOptions = []
        for child in [background, content] {
            child.frame = container.bounds
            child.translatesAutoresizingMaskIntoConstraints = false
            container.addSubview(child)
            NSLayoutConstraint.activate([
                child.leadingAnchor.constraint(equalTo: container.leadingAnchor),
                child.trailingAnchor.constraint(equalTo: container.trailingAnchor),
                child.topAnchor.constraint(equalTo: container.topAnchor),
                child.bottomAnchor.constraint(equalTo: container.bottomAnchor),
            ])
        }
        view = container
    }
}

@MainActor func promoPickCaptureScreen() -> NSScreen? {
    NSScreen.screens.first(where: { $0.backingScaleFactor >= 2 }) ?? NSScreen.main ?? NSScreen.screens.first
}

@MainActor func promoMakeBackdrop(frame: NSRect, dark: Bool) -> NSWindow {
    let bg = PromoBackdropWindow(
        contentRect: frame.insetBy(dx: -48, dy: -48),
        styleMask: [.borderless],
        backing: .buffered,
        defer: false
    )
    bg.isOpaque = true
    bg.hasShadow = false
    bg.ignoresMouseEvents = true
    bg.isReleasedWhenClosed = false
    bg.backgroundColor = dark
        ? NSColor(srgbRed: 0.08, green: 0.09, blue: 0.13, alpha: 1.0)
        : NSColor(srgbRed: 0.90, green: 0.92, blue: 0.96, alpha: 1.0)
    return bg
}

@MainActor func promoHideScrollbars(in view: NSView) {
    if let scroll = view as? NSScrollView {
        scroll.scrollerStyle = .overlay
        scroll.autohidesScrollers = true
        scroll.verticalScroller?.alphaValue = 0
        scroll.horizontalScroller?.alphaValue = 0
    }
    for sub in view.subviews { promoHideScrollbars(in: sub) }
}

@MainActor func promoScreencapture(window: NSWindow, cropTo contentSize: NSSize? = nil, to url: URL) async throws {
    let wid = window.windowNumber
    let rawURL = contentSize == nil ? url : url.deletingPathExtension().appendingPathExtension("raw.png")
    let path = rawURL.path
    let status: Int32 = try await withCheckedThrowingContinuation { cont in
        DispatchQueue.global(qos: .userInitiated).async {
            let proc = Process()
            proc.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
            proc.arguments = ["-l", String(wid), "-o", "-x", path]
            do {
                try proc.run()
                proc.waitUntilExit()
                cont.resume(returning: proc.terminationStatus)
            } catch {
                cont.resume(throwing: error)
            }
        }
    }
    guard status == 0 else {
        throw ClientError.message("screencapture failed (status \(status)) for \(url.lastPathComponent)")
    }
    if let contentSize {
        defer { try? FileManager.default.removeItem(at: rawURL) }
        guard let src = NSImage(contentsOf: rawURL),
              let cg = src.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
            throw ClientError.message("Failed to decode captured popover PNG")
        }
        let scale = max(window.backingScaleFactor, 1.0)
        let targetW = Int(round(contentSize.width * scale))
        let targetH = Int(round(contentSize.height * scale))
        let marginX = max(0, (cg.width - targetW) / 2)
        let marginBottom = marginX
        let cropY = max(0, cg.height - marginBottom - targetH)
        let cropRect = CGRect(x: marginX, y: cropY, width: min(targetW, cg.width - marginX), height: min(targetH, cg.height - cropY))
        guard let cropped = cg.cropping(to: cropRect) else {
            throw ClientError.message("Failed to crop popover capture")
        }
        let rep = NSBitmapImageRep(cgImage: cropped)
        guard let pngData = rep.representation(using: .png, properties: [:]) else {
            throw ClientError.message("Failed to encode cropped popover PNG")
        }
        try pngData.write(to: url)
    }
}

@MainActor func promoApplyAppearance(from model: AppModel) {
    let ap = model.settings.appearance
    UserDefaults.standard.set(ap?.accent ?? "indigo", forKey: "appearance.accent")
    UserDefaults.standard.set(ap?.chartPalette ?? "classic", forKey: "appearance.chartPalette")
    UserDefaults.standard.set(ap?.chartContrast ?? "high", forKey: "appearance.chartContrast")
}
'''

# Shots: name, Swift expression producing the view, width, height (0 = fitting height), opaque background.
SHOTS = r'''
            let dark = ProcessInfo.processInfo.environment["AIEYES_PROMO_THEME"] != "light"
            promoApplyAppearance(from: model)
            let selection: PetSelection = try await model.engine.call("pets.current")
            model.importedPet = selection.pet
            await model.loadDigimonStatus()
            model.channels.start(model)
            model.interaction.start(model)
            await model.channels.refresh()
            model.settingsAgent = "codex"; model.generalPage = "appearance"; model.panelHeight = 720
            let accounts = ["codex:codex", "codex:codex-team", "claude:claude", "antigravity:antigravity"]
            func prefs(_ values: [String: Any]) {
                var state = UserDefaults.standard.volatileDomain(forName: UserDefaults.argumentDomain)
                for (key, value) in values { state[key] = value }
                state["main.sidebarCollapsed"] = false
                UserDefaults.standard.setVolatileDomain(state, forName: UserDefaults.argumentDomain)
            }
            func cards(_ expanded: Set<String>, compact: Bool = false) {
                prefs(Dictionary(uniqueKeysWithValues: accounts.map { (NativePanelKey.expansion(.quota, id: $0, compact: compact), expanded.contains($0)) }))
            }
            func captureRealMain(_ name: String, width: CGFloat = 1360, height: CGFloat = 900) async throws {
                let size = NSSize(width: width, height: height)
                NSApp.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
                let window = PromoMainWindow(
                    contentRect: NSRect(origin: .zero, size: size),
                    styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                    backing: .buffered,
                    defer: false
                )
                let toolbar = NSToolbar(identifier: "AieyesDetailsToolbar")
                toolbar.delegate = self
                toolbar.displayMode = .iconOnly
                window.toolbar = toolbar
                window.toolbarStyle = .unified
                window.title = "Aieyes"
                window.titlebarAppearsTransparent = true
                window.isReleasedWhenClosed = false
                window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
                let hosting = NSHostingView(rootView: MainWindowView(model: model))
                hosting.sizingOptions = []
                hosting.frame = NSRect(origin: .zero, size: size)
                window.contentView = hosting
                if let screen = promoPickCaptureScreen() {
                    let origin = NSPoint(
                        x: screen.frame.minX + max(8, floor((screen.frame.width - size.width) / 2)),
                        y: screen.frame.minY + max(8, floor((screen.frame.height - size.height) / 2))
                    )
                    window.setFrame(NSRect(origin: origin, size: size), display: false)
                }
                let bg = promoMakeBackdrop(frame: window.frame, dark: dark)
                bg.orderFrontRegardless()
                NSApp.activate(ignoringOtherApps: true)
                window.makeKeyAndOrderFront(nil)
                bg.order(.below, relativeTo: window.windowNumber)
                defer { window.close(); bg.close() }
                try await Task.sleep(nanoseconds: promoSettle)
                if let cv = window.contentView { promoHideScrollbars(in: cv) }
                for _ in 0..<6 {
                    NSApp.activate(ignoringOtherApps: true)
                    window.makeKeyAndOrderFront(nil)
                    if window.isKeyWindow { break }
                    try await Task.sleep(nanoseconds: 150_000_000)
                }
                window.makeFirstResponder(nil)
                bg.order(.below, relativeTo: window.windowNumber)
                window.displayIfNeeded()
                try await Task.sleep(nanoseconds: 250_000_000)
                try await promoScreencapture(window: window, to: root.appendingPathComponent(name + ".png"))
                print("shot", name, Int(width), Int(height)); fflush(stdout)
            }
            func captureRealPanel(_ name: String, page: String = "agent", height: CGFloat = 720) async throws {
                let size = NSSize(width: 450, height: height)
                NSApp.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
                if height <= 740 {
                    let screen = promoPickCaptureScreen()!
                    let bg = promoMakeBackdrop(frame: screen.frame, dark: dark)
                    let anchorWin = PromoBackdropWindow(
                        contentRect: NSRect(x: screen.frame.midX - 20, y: screen.frame.maxY - 24, width: 40, height: 10),
                        styleMask: [.borderless],
                        backing: .buffered,
                        defer: false
                    )
                    anchorWin.isOpaque = false; anchorWin.backgroundColor = .clear; anchorWin.isReleasedWhenClosed = false
                    anchorWin.contentView = NSView(frame: NSRect(x: 0, y: 0, width: 40, height: 10))
                    bg.orderFrontRegardless(); anchorWin.orderFrontRegardless()
                    let pop = PanelPopover()
                    pop.behavior = .applicationDefined; pop.animates = false
                    pop.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
                    let container = PromoPanelContainer(model: model, page: page)
                    pop.contentViewController = container
                    container.loadView(); container.prepare(size: size); pop.contentSize = size
                    NSApp.activate(ignoringOtherApps: true)
                    pop.show(relativeTo: anchorWin.contentView!.bounds, of: anchorWin.contentView!, preferredEdge: .minY)
                    defer { pop.performClose(nil); anchorWin.close(); bg.close() }
                    try await Task.sleep(nanoseconds: promoSettle)
                    guard let popWin = pop.contentViewController?.view.window else { throw ClientError.message("Popover missing") }
                    popWin.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
                    if let cv = popWin.contentView { promoHideScrollbars(in: cv) }
                    NSApp.activate(ignoringOtherApps: true)
                    popWin.makeKeyAndOrderFront(nil)
                    popWin.makeFirstResponder(nil)
                    bg.order(.below, relativeTo: popWin.windowNumber)
                    popWin.displayIfNeeded()
                    try await Task.sleep(nanoseconds: 250_000_000)
                    try await promoScreencapture(window: popWin, cropTo: size, to: root.appendingPathComponent(name + ".png"))
                } else {
                    // Tall scroll-strip copy of the same panel (exceeds screen height so NSPopover would clamp it).
                    model.panelWidth = size.width; model.panelHeight = size.height
                    let window = PromoDialogWindow(contentRect: NSRect(origin: .zero, size: size), styleMask: [.borderless], backing: .buffered, defer: false)
                    window.isOpaque = true
                    window.backgroundColor = dark
                        ? NSColor(srgbRed: 0.08, green: 0.09, blue: 0.11, alpha: 1.0)
                        : NSColor(srgbRed: 0.94, green: 0.95, blue: 0.97, alpha: 1.0)
                    window.hasShadow = false; window.isReleasedWhenClosed = false
                    window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
                    let host = NSHostingView(rootView: RootView(model: model, page: page, nativePanelBackground: true).frame(width: size.width, height: size.height).environment(\.colorScheme, dark ? .dark : .light))
                    host.sizingOptions = []
                    host.frame = NSRect(origin: .zero, size: size)
                    window.contentView = host
                    if let screen = promoPickCaptureScreen() {
                        window.setFrame(NSRect(origin: NSPoint(x: screen.frame.minX + 40, y: screen.frame.minY + 10), size: size), display: false)
                    }
                    NSApp.activate(ignoringOtherApps: true)
                    window.makeKeyAndOrderFront(nil)
                    defer { window.close() }
                    try await Task.sleep(nanoseconds: promoSettle)
                    promoHideScrollbars(in: host)
                    NSApp.activate(ignoringOtherApps: true)
                    window.makeKeyAndOrderFront(nil)
                    window.makeFirstResponder(nil)
                    window.displayIfNeeded()
                    try await Task.sleep(nanoseconds: 250_000_000)
                    try await promoScreencapture(window: window, to: root.appendingPathComponent(name + ".png"))
                }
                print("shot", name, Int(size.width), Int(size.height)); fflush(stdout)
            }
            func captureRealDialog<V: View>(_ name: String, _ view: V, _ width: CGFloat, _ height: CGFloat) async throws {
                var height = height
                if height == 0 {
                    let probe = NSHostingView(rootView: view.frame(width: width).environment(\.colorScheme, dark ? .dark : .light))
                    height = ceil(probe.fittingSize.height)
                }
                let size = NSSize(width: width, height: height)
                NSApp.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
                let window = PromoDialogWindow(contentRect: NSRect(origin: .zero, size: size), styleMask: [.borderless], backing: .buffered, defer: false)
                window.isOpaque = true; window.backgroundColor = .windowBackgroundColor; window.hasShadow = false; window.isReleasedWhenClosed = false
                window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
                let host = NSHostingView(rootView: view.frame(width: width, height: height).background(Color(nsColor: .windowBackgroundColor)).environment(\.colorScheme, dark ? .dark : .light).aieyesAccent())
                host.sizingOptions = []
                host.frame = NSRect(origin: .zero, size: size)
                window.contentView = host
                if let screen = promoPickCaptureScreen() {
                    window.setFrame(NSRect(origin: NSPoint(x: screen.frame.minX + 40, y: screen.frame.minY + 20), size: size), display: false)
                }
                NSApp.activate(ignoringOtherApps: true)
                window.makeKeyAndOrderFront(nil)
                defer { window.close() }
                try await Task.sleep(nanoseconds: promoSettle)
                promoHideScrollbars(in: host)
                NSApp.activate(ignoringOtherApps: true)
                window.makeKeyAndOrderFront(nil)
                window.makeFirstResponder(nil)
                window.displayIfNeeded()
                try await Task.sleep(nanoseconds: 250_000_000)
                try await promoScreencapture(window: window, to: root.appendingPathComponent(name + ".png"))
                print("shot", name, Int(width), Int(height)); fflush(stdout)
            }
            func shot<V: View>(_ name: String, _ view: V, _ width: CGFloat, _ height: CGFloat, opaque: Bool = true) async throws {
                if opaque {
                    try await captureRealDialog(name, view, width, height)
                    return
                }
                var height = height
                if height == 0 {
                    let probe = NSHostingView(rootView: view.frame(width: width).environment(\.colorScheme, dark ? .dark : .light))
                    height = ceil(probe.fittingSize.height)
                }
                try await capture(view, size: NSSize(width: width, height: height), dark: dark, to: root.appendingPathComponent(name + ".png"), opaqueBackground: false)
                print("shot", name, Int(width), Int(height)); fflush(stdout)
            }
            func page(_ name: String, _ detail: String, tab: String = "integrations", general: String = "appearance", width: CGFloat = 1360, height: CGFloat = 900) async throws {
                model.detailPage = detail; model.settingsTab = tab; model.generalPage = general
                try await captureRealMain(name, width: width, height: height)
            }
            // Workday & suite stories: one moment/theme per launch.
            if let state = ProcessInfo.processInfo.environment["AIEYES_PROMO_STATE"] {
                func panel(_ name: String, page: String = "agent", tall: CGFloat = 1600) async throws {
                    try await captureRealPanel(name, page: page, height: 720)
                    try await captureRealPanel(name + "-tall", page: page, height: tall)
                    model.panelHeight = 720
                }
                func menuIcons(_ prefix: String = "menu-") async throws {
                    let sessions = model.sessions, unavailable = model.sessionsUnavailable
                    model.sessionsUnavailable = false
                    for phase in [SessionPhase.idle, .working, .thinking, .tool, .needsInput, .complete] {
                        model.sessions = phase == .idle ? [] : [LiveSession(id: "promo", source: "Codex", phase: phase, updatedAt: Date())]
                        try await shot(prefix + phase.symbol.replacingOccurrences(of: ".", with: "-"), MenuActivityLabel(model: model), 220, 28, opaque: false)
                    }
                    model.sessions = sessions; model.sessionsUnavailable = unavailable
                }
                func orbitBadges() async throws {
                    let agents = PetOrbitStore.project(sessions: model.sessions, quotas: model.dashboard.quotas, now: Date())
                    for (idx, agent) in agents.enumerated() {
                        try await shot("orbit-" + agent.provider, PetOrbitNodeView(agent: agent, index: idx, scale: 1.2, playing: false, selected: false, hovered: false).frame(width: 68, height: 68), 68, 68, opaque: false)
                    }
                }
                switch state {
                case "suite_light":
                    try await menuIcons()
                    try await orbitBadges()
                    if let digimon = model.digimonStatus {
                        try await shot("digimon-hover", DigimonHoverCardView(status: digimon, behavior: "running").padding(6), 192, 132, opaque: false)
                        try await shot("digimon-evolve", DigimonEvolveBubbleView(status: digimon, placedOnLeft: true, busy: false, onEvolve: {}), 148, 114, opaque: false)
                    }
                    if let claude = model.sessions.first(where: { $0.provider == "claude" }) {
                        await model.interaction.inspect(session: claude, force: true)
                        try await shot("pet-interaction", PetInteractionCardView(session: claude, store: model.interaction, autoFocus: false, onFocusSession: {}, onOpenSessions: {}, onCompleted: {}).padding(14).frame(width: 344).background(.regularMaterial, in: RoundedRectangle(cornerRadius: 14)).overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(Palette.cardBorder.opacity(0.45))).padding(10), 364, 0, opaque: false)
                    }
                    prefs([NativePanelKey.detailQuotaStyle.rawValue: "dial", NativePanelKey.panelQuotaStyle.rawValue: "dial", NativePanelKey.panelSessions.rawValue: true])
                    try await page("overview-dials", "agent")
                    try await page("analytics", "analysis")
                    try await page("settings-desktop", "settings", tab: "general", general: "desktop")
                case "suite_dark":
                    try await menuIcons()
                    try await orbitBadges()
                    if let digimon = model.digimonStatus {
                        try await shot("digimon-hover", DigimonHoverCardView(status: digimon, behavior: "running").padding(6), 192, 132, opaque: false)
                    }
                    prefs([NativePanelKey.panelQuotaStyle.rawValue: "dial", NativePanelKey.detailQuotaStyle.rawValue: "dial", NativePanelKey.panelSessions.rawValue: true])
                    try await captureRealPanel("panel-dials", page: "agent")
                    try await captureRealPanel("panel-servers", page: "servers")
                    prefs([NativePanelKey.panelServerSelection.rawValue: "preview-host"])
                    try await captureRealPanel("panel-servers-gpu", page: "servers")
                    try await page("sessions", "sessions")
                    try await page("servers", "servers")
                    try await page("servers-tall", "servers", height: 1800)
                    await model.channels.refresh()
                    try await page("channels", "settings", tab: "general", general: "channels")
                    try await page("webhooks", "settings", tab: "general", general: "webhooks")
                    try await page("settings-desktop", "settings", tab: "general", general: "desktop")
                case "morning":
                    prefs([NativePanelKey.panelSessions.rawValue: true, NativePanelKey.panelQuotaStyle.rawValue: "dial"])
                    try await captureRealPanel("panel-dials", page: "agent")
                    prefs([NativePanelKey.panelQuotaStyle.rawValue: "card"])
                    cards(["codex:codex", "codex:codex-team"], compact: true)
                    try await panel("panel")
                    try await menuIcons()
                    promoSettle = 3_500_000_000
                    try await shot("targets", AccountTargetsView(model: model, accountKey: "codex:codex-team"), 640, 470)
                    promoInlineConfirmation = true
                    try await shot("confirm", CodexAccountsView(model: model, targetAccountID: "codex-team", initialSourceID: "codex-source", intent: "switch"), 530, 400)
                case "switched":
                    try await menuIcons()
                    promoSettle = 3_500_000_000
                    try await shot("targets", AccountTargetsView(model: model, accountKey: "codex:codex-team"), 640, 470)
                case "afternoon":
                    prefs([NativePanelKey.panelSessions.rawValue: true, NativePanelKey.panelQuotaStyle.rawValue: "card"])
                    cards(["codex:codex-team"], compact: true)
                    try await panel("panel")
                    try await menuIcons()
                    if let quota = model.dashboard.quotas.first(where: { $0.id == "codex:codex-team" }) {
                        try await shot("estimate", QuotaEstimateView(model: model, quota: quota), 530, 600)
                        promoEstimateScroll = 2400
                        try await shot("estimate-tall", QuotaEstimateView(model: model, quota: quota), 530, 2520)
                        promoEstimateScroll = 480
                    }
                case "evening":
                    cards(["codex:codex-team"], compact: true)
                    try await captureRealPanel("panel", page: "agent")
                    try await captureRealPanel("servers", page: "servers")
                    prefs([NativePanelKey.panelServerSelection.rawValue: "preview-host"])
                    try await panel("servers-gpu", page: "servers", tall: 1500)
                case "night":
                    prefs([NativePanelKey.panelQuotaStyle.rawValue: "dial", NativePanelKey.detailQuotaStyle.rawValue: "dial"])
                    cards(["codex:codex-team"], compact: true)
                    try await captureRealPanel("panel", page: "agent")
                    cards([])
                    try await page("overview", "agent")
                    try await page("analytics", "analysis")
                    for variant in ["", "Draft", "Deployed"] {
                        promoWakeupVariant = variant
                        try await page(variant.isEmpty ? "wakeups" : "wakeups-" + variant.lowercased(), "settings", tab: "wakeups")
                    }
                    var task = WakeTask()
                    task.name = "本周赶工"; task.sourceId = "codex-team-source"; task.times = ["07:00", "12:00", "17:00"]; task.model = "gpt-5.1-codex-mini"; task.effort = "low"
                    promoWakeCapabilities = WakeCapabilities(models: [WakeModel(id: "gpt-5.1-codex-mini", efforts: ["low", "medium", "high"]), WakeModel(id: "gpt-5.1-codex", efforts: ["low", "medium", "high", "xhigh"])],
                                                             efforts: ["low", "medium", "high", "xhigh", "max"], timezone: "CST +08:00",
                                                             message: "参考 1000 输入 + 100 输出 Token 的 API 等价成本推荐模型；部署后使用所选模型", recommendedModel: "gpt-5.1-codex-mini")
                    promoSettle = 3_500_000_000
                    try await shot("wake-editor", WakeEditor(model: model, task: task, deployed: false, save: { _ in }), 550, 660)
                default: break
                }
                model.stop(); NSApp.terminate(nil); return ()
            }
            prefs([NativePanelKey.detailSessions.rawValue: false, NativePanelKey.panelSessions.rawValue: false])
            cards([])
            try await page("overview-grid", "agent")
            prefs([NativePanelKey.detailSessions.rawValue: true])
            try await page("overview-sessions", "agent")
            prefs([NativePanelKey.detailSessions.rawValue: false])
            cards(["codex:codex"])
            try await page("overview-codex", "agent", height: 1000)
            cards(["codex:codex", "claude:claude"])
            try await page("overview-tall", "agent", height: 1500)
            try await page("analysis", "analysis", height: 900)
            try await page("analysis-tall", "analysis", height: 1700)
            try await page("servers", "servers", height: 900)
            try await page("servers-tall", "servers", height: 2300)
            try await page("wakeups", "settings", tab: "wakeups", height: 900)
            try await page("integrations", "settings", tab: "integrations", height: 900)
            try await page("machines", "settings", tab: "servers", height: 900)
            for host in model.settings.monitoredHosts {
                try await shot("server-" + host.id, ServerCard(host: host, result: model.hosts.first { $0.id == host.id }, compact: false), 620, 0)
            }
            if let nas = model.settings.hosts.first(where: { $0.id == "nas-host" }) {
                try await shot("host-editor", HostEditor(host: nas, onSave: { _, _ in }), 620, 980)
            }
            cards([], compact: true)
            prefs([NativePanelKey.expansion(.quota, id: "codex:codex", compact: true): true])
            try await captureRealPanel("panel", page: "agent")
            prefs([NativePanelKey.panelSessions.rawValue: true])
            try await captureRealPanel("panel-sessions", page: "agent")
            try await captureRealPanel("panel-sessions-tall", page: "agent", height: 1500)
            prefs([NativePanelKey.panelSessions.rawValue: false])
            try await captureRealPanel("panel-servers", page: "servers")
            if let codex = model.dashboard.quotas.first(where: { $0.id == "codex:codex" }) {
                try await shot("estimate", QuotaEstimateView(model: model, quota: codex), 518, 620)
                try await shot("estimate-credits", QuotaEstimateView(model: model, quota: codex, credits: true), 518, 620)
            }
            try await shot("valuation", AgentValuationView(model: model, provider: "codex"), 660, 650)
            promoSettle = 3_500_000_000
            try await shot("account-switch", AccountTargetsView(model: model, accountKey: "codex:codex"), 640, 470)
            promoSettle = 1_100_000_000
            try await shot("pet-library", PetLibraryView(model: model).padding(20).environment(\.surfaceActive, true), 530, 530)
            let sessions = model.sessions, unavailable = model.sessionsUnavailable
            model.sessionsUnavailable = false
            for phase in [SessionPhase.idle, .working, .tool, .needsInput, .complete] {
                model.sessions = phase == .idle ? [] : [LiveSession(id: "promo", source: "Codex", phase: phase, updatedAt: Date())]
                try await shot("menu-" + phase.symbol.replacingOccurrences(of: ".", with: "-"), MenuActivityLabel(model: model), 180, 28, opaque: false)
            }
            model.sessions = sessions; model.sessionsUnavailable = unavailable
            model.stop(); NSApp.terminate(nil); return ()
'''

WAKEUPS = '''
@MainActor var promoWakeupVariant = ""
// The wake editor opens as if 读取可用模型 had already answered.
nonisolated(unsafe) var promoWakeCapabilities: WakeCapabilities?
@MainActor private func promoWakeups() -> WakeupsStore {
    let store = WakeupsStore()
    let path = ProcessInfo.processInfo.environment["AIEYES_PREVIEW_FIXTURE"]!
    let object = try! JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: path))) as! [String: Any]
    store.records = try! JSONDecoder().decode([WakeRecord].self, from: JSONSerialization.data(withJSONObject: object["wakeups" + promoWakeupVariant]!))
    store.statuses = try! JSONDecoder().decode([String: WakeStatus].self, from: JSONSerialization.data(withJSONObject: object["wakeupStatuses" + promoWakeupVariant]!))
    return store
}
'''


def patch(name, text):
    text = text.replace("Date()", STAMP).replace("Date.now", STAMP).replace("date: .now", "date: " + STAMP)
    if name == "PetWindow.swift":
        text = text.replace("let showing = PetPreviewVisibility.isVisible(geometry.frame(in: .global), viewport: viewport, enclosing: enclosingViewport)", "let showing = true")
    if name == "Views.swift":
        old = "let label = status(at: context.date)"
        assert text.count(old) >= 1
        text = text.replace(old, "let label = status(at: " + STAMP + ")")
    if name == "SettingsView.swift":
        old = 'DisclosureGroup(L("监控指标与设备")) {'
        assert text.count(old) == 1
        text = text.replace(old, 'DisclosureGroup(L("监控指标与设备"), isExpanded: .constant(true)) {')
    if name == "WakeupsView.swift":
        for old, new in [("@StateObject private var store = WakeupsStore()", "@StateObject private var store = promoWakeups()"), (".task { await store.load() }", ".task {}"),
                         ("@State private var capabilities: WakeCapabilities?", "@State private var capabilities: WakeCapabilities? = promoWakeCapabilities")]:
            assert text.count(old) == 1, old
            text = text.replace(old, new)
        text += WAKEUPS
    if name == "AccountTargetsView.swift":
        # Promo captures the base targets list first and animates the confirmation sheet separately.
        old = "            enter(target)\n        }\n        .sheet(item: $loginSource"
        assert text.count(old) == 1
        text = text.replace(old, "            _ = target\n        }\n        .sheet(item: $loginSource")
    if name == "CodexAccountsView.swift":
        old = "var body: some View {\n        let _ = interfaceLanguage;\n        Form {"
        assert text.count(old) == 1
        text = text.replace(old, "var body: some View {\n        if promoInlineConfirmation && switchSheet { switchConfirmation } else { promoForm }\n    }\n"
                                 "    @ViewBuilder private var promoForm: some View {\n        let _ = interfaceLanguage;\n        Form {")
        old = ".sheet(isPresented: $switchSheet,"
        assert text.count(old) == 1
        text = text.replace(old, ".sheet(isPresented: promoInlineConfirmation ? .constant(false) : $switchSheet,")
        text += "\n@MainActor var promoInlineConfirmation = false\n"
    if name == "QuotaTools.swift":
        old = "ScrollView { content }.frame(maxHeight: 480)"
        assert text.count(old) == 1
        text = text.replace(old, "ScrollView { content }.frame(maxHeight: promoEstimateScroll)")
        text += "\n@MainActor var promoEstimateScroll: CGFloat = 480\n"
    if name == "AieyesApp.swift":
        assert text.count("try await Task.sleep(nanoseconds: 200_000_000)") == 1
        text = text.replace("try await Task.sleep(nanoseconds: 200_000_000)", "try await Task.sleep(nanoseconds: promoSettle)")
        text += "\n@MainActor private var promoSettle: UInt64 = 1_000_000_000\n"
        text += 'let promoStamp = TimeInterval(ProcessInfo.processInfo.environment["AIEYES_PROMO_STAMP"] ?? "") ?? 1792584060\n'
        window = "let window = NSWindow(contentRect: view.frame, styleMask: [.borderless], backing: .buffered, defer: false)"
        assert text.count(window) == 1
        text = text.replace(window, window.replace("NSWindow(", "PromoRetinaWindow("))
        text += "\nfinal class PromoRetinaWindow: NSWindow { override var backingScaleFactor: CGFloat { 2 } }\n"
        offscreen = "window.setFrameOrigin(NSPoint(x: -20000, y: -20000))"
        assert text.count(offscreen) == 1
        text = text.replace(offscreen, """window.alphaValue = 0
        if let screen = NSScreen.main { window.setFrameOrigin(NSPoint(x: screen.frame.maxX - size.width, y: screen.frame.minY)) }""")
        anchor = "try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)"
        assert text.count(anchor) == 1
        start = text.index(anchor) + len(anchor)
        end = text.index("        } catch { fputs", start)
        text = text[:start] + "\n" + SHOTS + text[end:]
    return text


def png_size(path):
    with open(path, "rb") as f:
        head = f.read(24)
    return struct.unpack(">II", head[16:24])


SOURCE.mkdir(parents=True, exist_ok=True)
for stale in SOURCE.glob("*.swift"):
    stale.unlink()
for source in (ROOT / "apps/macos/Sources/Aieyes").glob("*.swift"):
    (SOURCE / source.name).write_text(patch(source.name, source.read_text()))
(SOURCE / "PromoCapture.swift").write_text(PROMO_CAPTURE_SWIFT)

framework = ROOT / ".build/swift/debug"
if not (framework / "Sparkle.framework").exists():
    raise SystemExit("Build the existing macOS target first so its cached Sparkle framework is available.")
binary = APP / "Contents/MacOS/AieyesPromo"
binary.parent.mkdir(parents=True, exist_ok=True)
resources = APP / "Contents/Resources"
resources.mkdir(parents=True, exist_ok=True)
for source in [ROOT / "apps/macos/Resources/Brand.png", ROOT / "apps/macos/Resources/BrandTemplate.png", *(ROOT / "apps/desktop/web").glob("provider-*.png")]:
    shutil.copy2(source, resources / source.name)
with (APP / "Contents/Info.plist").open("wb") as f:
    plistlib.dump(dict(
        CFBundleIdentifier="app.aieyes.promo-preview",
        CFBundleExecutable="AieyesPromo",
        CFBundleName="Aieyes",
        CFBundleDisplayName="Aieyes",
        CFBundleDevelopmentRegion="zh-Hans",
        CFBundleLocalizations=["zh-Hans", "en"],
        CFBundleShortVersionString="0.2.25",
        LSMinimumSystemVersion="14.0",
        NSHighResolutionCapable=True,
        LSUIElement=True,
    ), f)
jobs = str(min(8, os.cpu_count() or 4))
if not args.skip_build:
    subprocess.run([
        "swiftc", "-parse-as-library", "-swift-version", "5", "-Onone", "-j", jobs,
        "-target", platform.machine() + "-apple-macosx14.0",
        "-module-cache-path", str(ROOT / ".build/swift-module-cache"),
        "-F", str(framework), "-framework", "Sparkle",
        "-Xlinker", "-rpath", "-Xlinker", str(framework),
        "-o", str(binary),
        *map(str, sorted(SOURCE.glob("*.swift"))),
    ], check=True)

fixture = ROOT / "scripts/promo/fixture.py"
fixture.chmod(0o755)
if args.story == "suite":
    jobs_list = [
        ("zh-CN", "suite_light", "light"),
        ("zh-CN", "morning", "light"),
        ("zh-CN", "switched", "light"),
        ("zh-CN", "afternoon", "light"),
        ("zh-CN", "night", "light"),
        ("zh-CN", "suite_dark", "dark"),
    ]
elif args.story == "workday":
    jobs_list = [("zh-CN", state, args.theme) for state in ("morning", "switched", "afternoon", "evening", "night")]
else:
    jobs_list = [(language, "", args.theme) for language in languages]
for language, state, theme in jobs_list:
    if args.story == "suite":
        output = WORK / "native" / "suite" / state
    else:
        output = WORK / "native" / (language + ("-light" if theme == "light" else "") + ("-workday" if state else "")) / state
    if output.exists():
        shutil.rmtree(output)
    output.mkdir(parents=True)
    fixture_path = WORK / f"fixture-{language}-{theme}{'-' + state if state else ''}.json"
    environment = dict(
        os.environ,
        AIEYES_LANGUAGE=language,
        AIEYES_CORE_PATH=str(fixture),
        AIEYES_DATA_DIR=str(WORK / "native-data" / f"{language}-{state or theme}"),
        AIEYES_UI_SCENARIO="website",
        AIEYES_UI_STAMP="1792584000",
        AIEYES_PREVIEW_FIXTURE=str(fixture_path),
        AIEYES_PROMO_THEME=theme,
    )
    for key in ("AIEYES_CAPTURE_TARGET", "AIEYES_LAYOUT_AUDIT", "AIEYES_UI_LAYOUT_ONLY", "AIEYES_UI_SETUP_ONLY", "AIEYES_UI_WORKSPACE_ONLY", "AIEYES_PROMO_STATE", "AIEYES_PROMO_STAMP"):
        environment.pop(key, None)
    if state:
        environment.update(AIEYES_PROMO_STATE=state, AIEYES_PROMO_STAMP=str(MOMENTS[state]))
    fixture_path.write_bytes(subprocess.check_output([sys.executable, str(fixture), "--fixture"], env=environment))
    log = subprocess.run([str(binary), "--render", str(output)], env=environment, check=True, timeout=600, capture_output=True, text=True).stdout
    shots = [line.split() for line in log.splitlines() if line.startswith("shot ")]
    for _, name, width, height in shots:
        got = png_size(output / (name + ".png"))
        expected = (2 * int(width), 2 * int(height))
        if got != expected:
            raise SystemExit(f"{name}.png was {got}, expected {expected}")
    print(f"Rendered {len(shots)} {' '.join(filter(None, [language, state, theme]))} shots into {output}")
