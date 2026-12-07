#!/usr/bin/env python3
"""Render the current native macOS UI in an isolated bilingual preview app.

Uses real macOS windows (NavigationSplitView + .listStyle(.sidebar) + unified NSToolbar
for the main workspace, and real PanelPopover/NSPopover + PanelContainer for the compact
panel) captured through WindowServer at 2x Retina with deterministic behind-window backdrop.
No production sources, saved preferences, accounts or app bundles are modified.
Run with --prepare to inspect the fixture source without launching the GUI.
"""
import argparse
import json
import os
from pathlib import Path
import platform
import plistlib
import shutil
import subprocess
import sys

parser = argparse.ArgumentParser()
parser.add_argument("--language", choices=["all", "en", "zh-CN"], default="all")
parser.add_argument("--prepare", action="store_true")
parser.add_argument("--capture", action="store_true")
parser.add_argument("--audit-layout", action="store_true")
parser.add_argument("--demo", action="store_true", help="render the states of the website demo only")
args = parser.parse_args()
languages = ["en", "zh-CN"] if args.language == "all" else [args.language]
ROOT = Path(__file__).resolve().parents[2]
WORK = ROOT / ".local/website"
# The website demo's windows: an audited main-window width at a height that fits a laptop screen, and the panel.
DEMO_SIZE = {"main": (1120, 760), "panel": (450, 720)}
DEMO_SWIFT = {
    "DEMO_MAIN_WIDTH": DEMO_SIZE["main"][0],
    "DEMO_MAIN_HEIGHT": DEMO_SIZE["main"][1],
    "DEMO_PANEL_WIDTH": DEMO_SIZE["panel"][0],
    "DEMO_PANEL_HEIGHT": DEMO_SIZE["panel"][1],
}
OUT = WORK / "native"
SOURCE = WORK / "native-source"
APP = WORK / "AieyesPreview.app"
SOURCE.mkdir(parents=True, exist_ok=True)
OUT.mkdir(parents=True, exist_ok=True)
for stale in SOURCE.glob("*.swift"):
    stale.unlink()

fixture_json = subprocess.check_output([sys.executable, str(ROOT / "scripts/website/fixture.py"), "--fixture"])
(WORK / "fixture.json").write_bytes(fixture_json)

WEBSITE_CAPTURE_SWIFT = r'''
import AppKit
import SwiftUI

final class WebsiteMainWindow: NSWindow {
    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }
}

final class WebsiteBackdropWindow: NSWindow {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }
}

/// Same structure as PanelContainer, parameterized by snapshot page ("agent" / "servers").
@MainActor final class WebsitePanelContainer: NSViewController {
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

@MainActor func websitePickCaptureScreen() -> NSScreen? {
    NSScreen.screens.first(where: { $0.backingScaleFactor >= 2 }) ?? NSScreen.main ?? NSScreen.screens.first
}

@MainActor func websiteMakeBackdrop(frame: NSRect, dark: Bool) -> NSWindow {
    let bg = WebsiteBackdropWindow(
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
        : NSColor(srgbRed: 0.87, green: 0.90, blue: 0.95, alpha: 1.0)
    return bg
}

@MainActor func websiteHideScrollbars(in view: NSView) {
    if let scroll = view as? NSScrollView {
        scroll.scrollerStyle = .overlay
        scroll.autohidesScrollers = true
        scroll.verticalScroller?.alphaValue = 0
        scroll.horizontalScroller?.alphaValue = 0
    }
    for sub in view.subviews { websiteHideScrollbars(in: sub) }
}

@MainActor func websiteScreencapture(window: NSWindow, cropTo contentSize: NSSize? = nil, to url: URL) async throws {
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
        // NSPopover adds symmetric left/right/bottom margin plus the top arrow around the content body.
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

@MainActor func websiteApplyAppearance(from model: AppModel) {
    let ap = model.settings.appearance
    UserDefaults.standard.set(ap?.accent ?? "indigo", forKey: "appearance.accent")
    UserDefaults.standard.set(ap?.chartPalette ?? "classic", forKey: "appearance.chartPalette")
    UserDefaults.standard.set(ap?.chartContrast ?? "high", forKey: "appearance.chartContrast")
}

@MainActor func websiteDumpAccessibility(view: NSView, logicalSize: NSSize, title: String, to url: URL) throws {
    guard let window = view.window else { return }
    view.layoutSubtreeIfNeeded()
    let bounds = window.convertToScreen(view.convert(view.bounds, to: nil))
    var seen = Set<ObjectIdentifier>(), rows: [[String: Any]] = []
    var truncated = false
    func visit(_ object: Any, path: String, depth: Int = 0) {
        guard depth <= 32, rows.count < 4096 else { truncated = true; return }
        let element = object as AnyObject
        let identity = ObjectIdentifier(element)
        guard seen.insert(identity).inserted else { return }
        let rawFrame = element.accessibilityFrame?() ?? .null
        let hasFrame = !rawFrame.isNull && !rawFrame.isInfinite
            && [rawFrame.minX, rawFrame.minY, rawFrame.width, rawFrame.height].allSatisfy { $0.isFinite }
        let frame = hasFrame ? rawFrame : .zero
        let valueSelector = NSSelectorFromString("accessibilityValue")
        let value = (object as? NSObject).flatMap { obj in
            obj.responds(to: valueSelector) ? obj.perform(valueSelector)?.takeUnretainedValue() as? String : nil
        } ?? ""
        rows.append([
            "path": path,
            "role": element.accessibilityRole?()?.rawValue ?? "",
            "label": element.accessibilityLabel?() ?? "",
            "value": value,
            "id": element.accessibilityIdentifier?() ?? "",
            "frameAvailable": hasFrame,
            "x": hasFrame ? frame.minX - bounds.minX : 0,
            "y": hasFrame ? bounds.maxY - frame.maxY : 0,
            "width": frame.width,
            "height": frame.height,
        ])
        for (index, child) in (element.accessibilityChildren?() ?? []).enumerated() {
            visit(child, path: path + "." + String(index), depth: depth + 1)
        }
    }
    visit(view, path: "root")
    if truncated { /* keep captured elements without failing on deep real split views */ }
    let payload: [String: Any] = [
        "width": logicalSize.width,
        "height": logicalSize.height,
        "title": title,
        "elements": rows,
    ]
    try JSONSerialization.data(withJSONObject: payload, options: [.prettyPrinted, .sortedKeys]).write(to: url)
}
'''

for source in (ROOT / "apps/macos/Sources/Aieyes").glob("*.swift"):
    text = source.read_text()
    text = text.replace("Date()", "Date(timeIntervalSince1970: 1792584060)").replace("Date.now", "Date(timeIntervalSince1970: 1792584060)").replace("date: .now", "date: Date(timeIntervalSince1970: 1792584060)")
    if source.name == "PetWindow.swift":
        text = text.replace("let showing = PetPreviewVisibility.isVisible(geometry.frame(in: .global), viewport: viewport, enclosing: enclosingViewport)", "let showing = true")
    if source.name == "WakeupsView.swift":
        text = text.replace("@StateObject private var store = WakeupsStore()", "@StateObject private var store = websiteWakeups()")
        text = text.replace(".task { await store.load() }", ".task {}")
        text += '''
@MainActor private func websiteWakeups() -> WakeupsStore {
    let store = WakeupsStore()
    let path = ProcessInfo.processInfo.environment["AIEYES_PREVIEW_FIXTURE"]!
    let object = try! JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: path))) as! [String: Any]
    let rows = try! JSONSerialization.data(withJSONObject: object["wakeups"]!)
    store.records = try! JSONDecoder().decode([WakeRecord].self, from: rows)
    for record in store.records {
        store.statuses[record.id] = WakeStatus(installed: true, enabled: true, timezone: "UTC+08:00", nextRunAt: 1792629000, history: [])
    }
    return store
}
'''
    if source.name == "AieyesApp.swift":
        anchor = 'try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)'
        assert text.count(anchor) == 1
        text = text.replace(anchor, anchor + '''
            websiteApplyAppearance(from: model)
            let selection: PetSelection = try await model.engine.call("pets.current")
            model.importedPet = selection.pet
            await model.loadDigimonStatus()

            func captureRealMain(size: NSSize, dark: Bool, dumpAudit: Bool, to url: URL) async throws {
                NSApp.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
                let window = WebsiteMainWindow(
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
                hosting.frame = NSRect(origin: .zero, size: size)
                window.contentView = hosting
                if let screen = websitePickCaptureScreen() {
                    let origin = NSPoint(
                        x: screen.frame.minX + max(8, floor((screen.frame.width - size.width) / 2)),
                        y: screen.frame.minY + max(8, floor((screen.frame.height - size.height) / 2))
                    )
                    window.setFrame(NSRect(origin: origin, size: size), display: false)
                } else {
                    window.setFrame(NSRect(origin: .zero, size: size), display: false)
                }
                let bg = websiteMakeBackdrop(frame: window.frame, dark: dark)
                bg.orderFrontRegardless()
                NSApp.activate(ignoringOtherApps: true)
                window.makeKeyAndOrderFront(nil)
                bg.order(.below, relativeTo: window.windowNumber)
                defer { window.close(); bg.close() }
                try await Task.sleep(nanoseconds: 950_000_000)
                if let contentView = window.contentView { websiteHideScrollbars(in: contentView) }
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
                try await websiteScreencapture(window: window, to: url)
                if dumpAudit, let contentView = window.contentView {
                    try websiteDumpAccessibility(view: contentView, logicalSize: size, title: window.title, to: url.deletingPathExtension().appendingPathExtension("json"))
                }
            }

            func captureRealPanel(page: String, size: NSSize, dark: Bool, dumpAudit: Bool, to url: URL) async throws {
                NSApp.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
                let screen = websitePickCaptureScreen()!
                let bg = websiteMakeBackdrop(frame: screen.frame, dark: dark)
                let anchorWin = WebsiteBackdropWindow(
                    contentRect: NSRect(x: screen.frame.midX - 20, y: screen.frame.maxY - 24, width: 40, height: 10),
                    styleMask: [.borderless],
                    backing: .buffered,
                    defer: false
                )
                anchorWin.isOpaque = false
                anchorWin.backgroundColor = .clear
                anchorWin.isReleasedWhenClosed = false
                anchorWin.contentView = NSView(frame: NSRect(x: 0, y: 0, width: 40, height: 10))
                bg.orderFrontRegardless()
                anchorWin.orderFrontRegardless()

                let pop = PanelPopover()
                pop.behavior = .applicationDefined
                pop.animates = false
                pop.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
                let container = WebsitePanelContainer(model: model, page: page)
                pop.contentViewController = container
                container.loadView()
                container.prepare(size: size)
                pop.contentSize = size
                NSApp.activate(ignoringOtherApps: true)
                pop.show(relativeTo: anchorWin.contentView!.bounds, of: anchorWin.contentView!, preferredEdge: .minY)
                defer { pop.performClose(nil); anchorWin.close(); bg.close() }
                try await Task.sleep(nanoseconds: 950_000_000)
                guard let popWin = pop.contentViewController?.view.window else {
                    throw ClientError.message("Popover window was not created")
                }
                popWin.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
                if let cv = popWin.contentView { websiteHideScrollbars(in: cv) }
                NSApp.activate(ignoringOtherApps: true)
                popWin.makeKeyAndOrderFront(nil)
                popWin.makeFirstResponder(nil)
                bg.order(.below, relativeTo: popWin.windowNumber)
                popWin.displayIfNeeded()
                try await Task.sleep(nanoseconds: 250_000_000)
                try await websiteScreencapture(window: popWin, cropTo: size, to: url)
                if dumpAudit {
                    try websiteDumpAccessibility(view: container.view, logicalSize: size, title: "", to: url.deletingPathExtension().appendingPathExtension("json"))
                }
            }

            func runDemoState(_ spec: String) async throws {
                // name|surface|page|settings tab|general page|agent|sessions expanded|Codex card expanded
                let parts = spec.split(separator: "|", omittingEmptySubsequences: false).map(String.init)
                guard parts.count == 8, ["main", "panel"].contains(parts[1]) else { throw ClientError.message("Invalid demo state") }
                let directory = root.appendingPathComponent("demo")
                try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
                let panel = parts[1] == "panel"
                model.detailPage = parts[2]; model.settingsTab = parts[3]; model.generalPage = parts[4]; model.settingsAgent = parts[5]; model.panelHeight = DEMO_PANEL_HEIGHT
                var preview = UserDefaults.standard.volatileDomain(forName: UserDefaults.argumentDomain)
                preview[NativePanelKey.scoped(.panelSessions, .detailSessions, compact: panel)] = parts[6] == "1"
                preview[NativePanelKey.expansion(.quota, id: "codex:codex", compact: panel)] = parts[7] == "1"
                preview["setup.scene.v1"] = "mixed"; preview["setup.expanded.v2"] = ""
                preview["main.sidebarCollapsed"] = false
                UserDefaults.standard.setVolatileDomain(preview, forName: UserDefaults.argumentDomain)
                NSApp.accessibilitySetValue(true, forAttribute: NSAccessibility.Attribute(rawValue: "AXEnhancedUserInterface"))
                let url = directory.appendingPathComponent(parts[0] + ".png")
                if panel {
                    try await captureRealPanel(page: parts[2], size: NSSize(width: DEMO_PANEL_WIDTH, height: DEMO_PANEL_HEIGHT), dark: true, dumpAudit: true, to: url)
                } else {
                    try await captureRealMain(size: NSSize(width: DEMO_MAIN_WIDTH, height: DEMO_MAIN_HEIGHT), dark: true, dumpAudit: true, to: url)
                }
                print("Captured demo state:", parts[0]); fflush(stdout)
            }

            if let batchPath = ProcessInfo.processInfo.environment["AIEYES_DEMO_BATCH"] {
                let raw = try String(contentsOfFile: batchPath, encoding: .utf8)
                for line in raw.split(separator: "\\n").map(String.init) where !line.isEmpty {
                    try await runDemoState(line)
                }
                model.stop(); NSApp.terminate(nil); return ()
            }
            if let demo = ProcessInfo.processInfo.environment["AIEYES_DEMO_STATE"] {
                try await runDemoState(demo)
                model.stop(); NSApp.terminate(nil); return ()
            }
            if let target = ProcessInfo.processInfo.environment["AIEYES_CAPTURE_TARGET"] {
                let parts = target.split(separator: "-").map(String.init)
                guard parts.count == 3, let width = Int(parts[1]), ["light", "dark"].contains(parts[2]),
                      (parts[0] == "panel" ? [360, 450] : [760, 1120, 1440]).contains(width),
                      ["panel", "overview", "analytics", "servers"].contains(parts[0]) else {
                    throw ClientError.message("Invalid preview capture target")
                }
                let audit = root.appendingPathComponent("audit")
                try FileManager.default.createDirectory(at: audit, withIntermediateDirectories: true)
                let panel = parts[0] == "panel", dark = parts[2] == "dark"
                model.detailPage = parts[0] == "analytics" ? "analysis" : parts[0] == "servers" ? "servers" : "agent"
                model.settingsTab = "integrations"; model.settingsAgent = "codex"; model.panelHeight = 720
                var preview = UserDefaults.standard.volatileDomain(forName: UserDefaults.argumentDomain)
                preview[NativePanelKey.panelSessions.rawValue] = true
                preview[NativePanelKey.expansion(.quota, id: "codex:codex", compact: panel)] = true
                preview["main.sidebarCollapsed"] = false
                UserDefaults.standard.setVolatileDomain(preview, forName: UserDefaults.argumentDomain)
                NSApp.accessibilitySetValue(true, forAttribute: NSAccessibility.Attribute(rawValue: "AXEnhancedUserInterface"))
                let url = audit.appendingPathComponent(target + ".png")
                if panel {
                    try await captureRealPanel(page: "agent", size: NSSize(width: width, height: 720), dark: dark, dumpAudit: true, to: url)
                } else {
                    try await captureRealMain(size: NSSize(width: width, height: 900), dark: dark, dumpAudit: true, to: url)
                }
                model.stop(); NSApp.terminate(nil); return ()
            }
            let shots = [("overview", "agent", "integrations", "appearance"),
                         ("analytics", "analysis", "integrations", "appearance"),
                         ("servers", "servers", "integrations", "appearance")]
            for (feature, page, tab, general) in shots {
                model.detailPage = page; model.settingsTab = tab; model.settingsAgent = "codex"; model.generalPage = general
                var state = UserDefaults.standard.volatileDomain(forName: UserDefaults.argumentDomain)
                state[NativePanelKey.expansion(.quota, id: "codex:codex", compact: false)] = true
                state["main.sidebarCollapsed"] = false
                UserDefaults.standard.setVolatileDomain(state, forName: UserDefaults.argumentDomain)
                try await captureRealMain(size: NSSize(width: 1360, height: 1000), dark: true, dumpAudit: false, to: root.appendingPathComponent("macos-\\(feature).png"))
            }
            model.detailPage = "agent"; model.panelHeight = 720
            var preview = UserDefaults.standard.volatileDomain(forName: UserDefaults.argumentDomain)
            preview[NativePanelKey.panelSessions.rawValue] = true
            preview[NativePanelKey.expansion(.quota, id: "codex:codex", compact: true)] = true
            UserDefaults.standard.setVolatileDomain(preview, forName: UserDefaults.argumentDomain)
            try await captureRealPanel(page: "agent", size: NSSize(width: 450, height: 720), dark: true, dumpAudit: false, to: root.appendingPathComponent("macos-panel.png"))
            model.stop(); NSApp.terminate(nil); return ()
''')
        start = text.index('            if ProcessInfo.processInfo.environment["AIEYES_UI_LAYOUT_ONLY"]')
        end = text.index('        } catch { fputs', start)
        text = text[:start] + text[end:]
    for key, value in DEMO_SWIFT.items():
        text = text.replace(key, str(value))
    (SOURCE / source.name).write_text(text)

(SOURCE / "WebsiteCapture.swift").write_text(WEBSITE_CAPTURE_SWIFT)
if "--prepare" in sys.argv:
    print(SOURCE); sys.exit(0)

# Website demo: one native capture per place the tour or the live Windows frontend can reach.
def demo_state(name, page, surface="main", tab="integrations", general="appearance", agent="codex", sessions=False, card=True):
    return dict(name=name, surface=surface, page=page, tab=tab, general=general, agent=agent, sessions=sessions, card=card)


DEMO_GENERAL = ["appearance", "panel", "desktop", "system", "network", "refresh", "notifications", "webhooks", "channels", "advanced", "updates"]
DEMO_AGENTS = ["codex", "claude", "antigravity"]
general_state = lambda key: "settings" if key == "appearance" else "settings-" + key
agent_state = lambda key: "accounts" if key == "codex" else "accounts-" + key
DEMO_STATES = [
    demo_state("overview", "agent"),
    demo_state("overview-sessions", "agent", sessions=True),
    demo_state("overview-collapsed", "agent", card=False),
    demo_state("overview-sessions-collapsed", "agent", sessions=True, card=False),
    demo_state("analytics", "analysis"),
    demo_state("servers", "servers"),
    demo_state("sessions", "sessions"),
    *[demo_state(agent_state(key), "settings", agent=key) for key in DEMO_AGENTS],
    demo_state("machines", "settings", tab="servers"),
    demo_state("prices", "settings", tab="prices"),
    demo_state("wakeups", "settings", tab="wakeups"),
    *[demo_state(general_state(key), "settings", tab="general", general=key) for key in DEMO_GENERAL],
    demo_state("setup", "setup"),
    demo_state("panel", "agent", surface="panel", sessions=True),
    demo_state("panel-quotas", "agent", surface="panel"),
    demo_state("panel-servers", "servers", surface="panel", sessions=True),
]
DEMO_INITIAL = {"main": "overview", "panel": "panel"}


def write_demo_manifest():
    manifest = {surface: dict(width=size[0], height=size[1], initial=DEMO_INITIAL[surface], states={}) for surface, size in DEMO_SIZE.items()}
    for state in DEMO_STATES:
        name, surface = state["name"], state["surface"]
        width, height = DEMO_SIZE[surface]
        # `view` is where the state sits in the application, in the native application's own terms.
        entry = dict(view={key: state[key] for key in ("page", "tab", "general", "agent", "sessions", "card")}, title={})
        for language in ("en", "zh-CN"):
            dump = OUT / language / "demo" / (name + ".json")
            if not dump.exists():
                raise SystemExit(f"Missing {dump}; render both languages once with --demo --language all.")
            data = json.loads(dump.read_text())
            if (round(data["width"]), round(data["height"])) != (width, height):
                raise SystemExit(f"{dump}: unexpected capture size")
            if not (ROOT / "apps/website/public/demo/macos" / language / (name + ".webp")).exists():
                raise SystemExit(f"Missing encoded image for {language} {name}")
            if surface == "main":
                title = data["title"]
                if not title.endswith(" — Aieyes"):
                    raise SystemExit(f"{dump}: window title was not set ({title!r})")
                entry["title"][language] = title[:-len(" — Aieyes")]
            else:
                # The panel has no title bar; its selected tab names it.
                tabs = [e for e in data["elements"] if e["role"] == "AXRadioButton" and e["frameAvailable"] and e["width"] > 0 and e["height"] > 0][:2]
                if len(tabs) != 2:
                    raise SystemExit(f"{dump}: panel tabs are missing (found {len(tabs)})")
                entry["title"][language] = tabs[0 if state["page"] == "agent" else 1]["label"]
        manifest[surface]["states"][name] = entry
    target = ROOT / "apps/website/demo/macos.json"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print("Wrote demo manifest:", target)


framework = ROOT / ".build/swift/debug"
if not (framework / "Sparkle.framework").exists():
    raise SystemExit("Build the existing macOS target first so its cached Sparkle framework is available.")
binary = APP / "Contents/MacOS/AieyesPreview"
binary.parent.mkdir(parents=True, exist_ok=True)
resources = APP / "Contents/Resources"
resources.mkdir(parents=True, exist_ok=True)
for source in [ROOT / "apps/macos/Resources/Brand.png", ROOT / "apps/macos/Resources/BrandTemplate.png", *(ROOT / "apps/desktop/web").glob("provider-*.png")]:
    shutil.copy2(source, resources / source.name)
with (APP / "Contents/Info.plist").open("wb") as f:
    plistlib.dump(dict(
        CFBundleIdentifier="app.aieyes.marketing-preview",
        CFBundleExecutable="AieyesPreview",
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
command = [
    "swiftc", "-parse-as-library", "-swift-version", "5", "-Onone", "-j", jobs,
    "-target", platform.machine() + "-apple-macosx14.0",
    "-module-cache-path", str(ROOT / ".build/swift-module-cache"),
    "-F", str(framework), "-framework", "Sparkle",
    "-Xlinker", "-rpath", "-Xlinker", str(framework),
    "-o", str(binary),
    *map(str, sorted(SOURCE.glob("*.swift"))),
]
if "--capture" not in sys.argv:
    subprocess.run(command, check=True)

fixture = ROOT / "scripts/website/fixture.py"
fixture.chmod(0o755)
for language in languages:
    output = OUT / language
    output.mkdir(parents=True, exist_ok=True)
    fixture_path = WORK / f"fixture-{language}.json"
    environment = dict(
        os.environ,
        AIEYES_LANGUAGE=language,
        AIEYES_CORE_PATH=str(fixture),
        AIEYES_DATA_DIR=str(WORK / "native-data" / language),
        AIEYES_UI_SCENARIO="website",
        AIEYES_UI_STAMP="1792584000",
        AIEYES_PREVIEW_FIXTURE=str(fixture_path),
        AIEYES_LAYOUT_AUDIT="0",
    )
    for k in ("AIEYES_CAPTURE_TARGET", "AIEYES_DEMO_STATE", "AIEYES_DEMO_BATCH"):
        environment.pop(k, None)
    fixture_path.write_bytes(subprocess.check_output([sys.executable, str(fixture), "--fixture"], env=environment))
    if args.demo:
        shutil.rmtree(output / "demo", ignore_errors=True)
        batch_file = WORK / f"demo-batch-{language}.txt"
        batch_lines = [
            "|".join([s["name"], s["surface"], s["page"], s["tab"], s["general"], s["agent"], str(int(s["sessions"])), str(int(s["card"]))])
            for s in DEMO_STATES
        ]
        batch_file.write_text("\n".join(batch_lines) + "\n", encoding="utf-8")
        demo_env = dict(
            environment,
            AIEYES_LAYOUT_AUDIT="1",
            AIEYES_DEMO_BATCH=str(batch_file),
            AIEYES_DATA_DIR=str(WORK / "native-demo-data" / language),
        )
        subprocess.run([str(binary), "--render", str(output)], env=demo_env, check=True, timeout=300)
        continue
    subprocess.run([str(binary), "--render", str(output)], env=environment, check=True, timeout=180)
    if args.audit_layout:
        for theme in ("light", "dark"):
            targets = [f"{feature}-{width}-{theme}" for width in (760, 1120, 1440) for feature in ("overview", "analytics", "servers")]
            targets += [f"panel-{width}-{theme}" for width in (360, 450)]
            for target in targets:
                audit_env = dict(
                    environment,
                    AIEYES_LAYOUT_AUDIT="1",
                    AIEYES_CAPTURE_TARGET=target,
                    AIEYES_DATA_DIR=str(WORK / "native-audit-data" / language / target),
                )
                subprocess.run([str(binary), "--render", str(output)], env=audit_env, check=True, timeout=45)
                print("Captured native layout:", language, target, flush=True)

if args.demo:
    # The eight gallery screenshots are left as they are; only the demo states are encoded.
    subprocess.run(["node", str(ROOT / "scripts/website/encode.cjs"), "--demo", "--language", args.language], check=True)
    write_demo_manifest()
    sys.exit(0)
subprocess.run(["node", str(ROOT / "scripts/website/encode.cjs"), "--language", args.language], check=True)
print("Rendered native macOS product previews:", OUT)
