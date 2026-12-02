import AppKit
import SwiftUI
import ApplicationServices
@testable import Aieyes

@MainActor private final class AgentStripState: ObservableObject {
    @Published var selection = 0
}
private struct AgentStripFixture: View {
    @ObservedObject var state: AgentStripState
    var body: some View {
        EdgeFadingScroller(selection: state.selection, edgeControls: true) {
            HStack(spacing: 8) {
                ForEach(0..<10) { index in
                    Button("Agent \(index)") { state.selection = index }.id(index)
                }
            }
        }.frame(height: 40).padding(20)
    }
}

@MainActor private final class AgentStripChecks: NSObject, NSApplicationDelegate {
    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        AXUIElementSetAttributeValue(AXUIElementCreateApplication(getpid()), "AXManualAccessibility" as CFString, kCFBooleanTrue)
        Task {
            do {
                try await run()
                print("Native Agent overflow: right/left controls, scrolling, selection visibility and wide-window reset passed")
                NSApp.terminate(nil)
            } catch {
                fputs("Native Agent overflow failed: \(error)\n", stderr)
                exit(1)
            }
        }
    }

    func value(_ node: NSObject, _ name: String) -> AnyObject? {
        let selector = NSSelectorFromString(name)
        return node.responds(to: selector) ? node.perform(selector)?.takeUnretainedValue() : nil
    }

    func nodes(in root: NSObject) -> [NSObject] {
        var visited = Set<ObjectIdentifier>()
        func visit(_ node: NSObject, depth: Int) -> [NSObject] {
            guard depth < 40, visited.insert(ObjectIdentifier(node)).inserted else { return [] }
            let children = ((value(node, "accessibilityChildren") as? [NSObject]) ?? []) + ((node as? NSView)?.subviews ?? [])
            return [node] + children.flatMap { visit($0, depth: depth + 1) }
        }
        return visit(root, depth: 0)
    }

    func button(in root: NSObject, label: String) -> NSObject? {
        nodes(in: root).first {
            value($0, "accessibilityRole") as? String == "AXButton" && value($0, "accessibilityLabel") as? String == label
        }
    }

    func press(_ node: NSObject) throws {
        let selector = NSSelectorFromString("accessibilityPerformPress")
        guard node.responds(to: selector), let implementation = node.method(for: selector) else {
            throw ClientError.message("Expected an accessible press action")
        }
        typealias Action = @convention(c) (AnyObject, Selector) -> Bool
        guard unsafeBitCast(implementation, to: Action.self)(node, selector) else {
            throw ClientError.message("The Agent strip rejected a press")
        }
    }

    func settle(_ host: NSView) async throws {
        try await Task.sleep(for: .milliseconds(150))
        host.layoutSubtreeIfNeeded()
    }

    func run() async throws {
        UserDefaults.standard.setVolatileDomain(["aieyes.language": "zh-CN"], forName: UserDefaults.argumentDomain)
        let state = AgentStripState(), host = NSHostingView(rootView: AgentStripFixture(state: state))
        let window = NSWindow(contentRect: NSRect(x: 100, y: 100, width: 360, height: 100), styleMask: [.titled, .resizable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = host
        window.orderFront(nil)
        defer { window.close() }
        func ready(_ label: String) async throws -> NSObject {
            for _ in 0..<15 {
                try await settle(host)
                if let found = button(in: host, label: label) { return found }
            }
            let labels = nodes(in: host).compactMap { value($0, "accessibilityLabel") as? String }
            throw ClientError.message("Missing \(label); labels: \(labels)")
        }
        let right = try await ready("向右查看更多")
        guard button(in: host, label: "向左查看更多") == nil else { throw ClientError.message("Unexpected initial left arrow") }
        try press(right)
        _ = try await ready("向左查看更多")
        try await Task.sleep(for: .milliseconds(500))
        guard button(in: host, label: "向右查看更多") == nil else { throw ClientError.message("Right arrow persists at end") }
        state.selection = 1
        _ = try await ready("向右查看更多")
        try await Task.sleep(for: .milliseconds(500))
        window.setContentSize(NSSize(width: 1400, height: 100))
        try await settle(host)
        try await settle(host)
        guard button(in: host, label: "向右查看更多") == nil && button(in: host, label: "向左查看更多") == nil else { throw ClientError.message("Wide row still shows overflow arrows") }
    }

}

@main private struct VerifyAgentOverflow {
    static func main() {
        let app = NSApplication.shared, delegate = AgentStripChecks()
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }
}
