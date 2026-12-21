import AppKit

// A Finder/Dock entry point. The application process is the existing Hub,
// whose lifetime (and isolated login cleanup) remains managed by the core.
@MainActor final class Launcher: NSObject, NSApplicationDelegate {
    private var child: Process?
    private var runtime: URL?
    private var diagnostic = ""

    private func activateHub() -> Bool {
        guard let runtime else { return false }
        guard let hub = NSWorkspace.shared.runningApplications.first(where: {
            $0.executableURL?.standardizedFileURL == runtime.standardizedFileURL && !$0.isTerminated
        }) else { return false }
        hub.unhide()
        hub.activate(options: [.activateAllWindows])
        return true
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
        _ = activateHub()
        return true
    }

    private func fail(_ message: String) {
        FileHandle.standardError.write(Data((message + "\n").utf8))
        NSApp.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.messageText = "无法打开 Antigravity Aieyes"
        alert.informativeText = message
        alert.runModal()
        NSApp.terminate(nil)
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let info = Bundle.main.infoDictionary ?? [:]
        guard let core = info["AieyesCore"] as? String,
              let data = info["AieyesData"] as? String,
              let executable = info["AieyesRuntime"] as? String,
              let paths = info["AieyesPath"] as? [String] else {
            fail("入口配置不完整，请重新安装。")
            return
        }
        runtime = URL(fileURLWithPath: executable)
        if activateHub() { NSApp.terminate(nil); return }
        let files = FileManager.default
        guard files.isExecutableFile(atPath: core), files.fileExists(atPath: data) else {
            fail("找不到 Aieyes 核心或数据目录，请检查安装位置。")
            return
        }
        // Do not forward LaunchServices identity or Electron overrides to the Hub.
        let allowed = ["HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "PATH", "LANG", "SSH_AUTH_SOCK"]
        var env = ProcessInfo.processInfo.environment.filter { allowed.contains($0.key) }
        env["PATH"] = (paths + [env["PATH"] ?? "/usr/bin:/bin"]).joined(separator: ":")
        let task = Process()
        task.environment = env
        task.currentDirectoryURL = files.homeDirectoryForCurrentUser
        task.executableURL = URL(fileURLWithPath: core)
        task.arguments = ["--agy-orchestrator", data, "--aieyes-desktop"]
        task.standardInput = FileHandle.nullDevice
        task.standardOutput = FileHandle.nullDevice
        let errors = Pipe()
        task.standardError = errors
        errors.fileHandleForReading.readabilityHandler = { reader in
            let data = reader.availableData
            if data.isEmpty { reader.readabilityHandler = nil; return }
            // Ignore third-party logs. Only show the core's own failure reason.
            for line in String(decoding: data, as: UTF8.self).split(separator: "\n") where line.hasPrefix("Aieyes: ") {
                let message = String(line.prefix(320))
                Task { @MainActor [weak self] in self?.diagnostic = message }
            }
        }
        task.terminationHandler = { process in
            let code = process.terminationStatus
            Task { @MainActor [weak self] in
                guard let self else { return }
                if code != 0 && !self.activateHub() {
                    self.fail(self.diagnostic.isEmpty ? "启动失败（退出码 \(code)）。请在 Aieyes 中复制桌面启动命令查看原因。" : self.diagnostic)
                } else { NSApp.terminate(nil) }
            }
        }
        do { try task.run(); child = task }
        catch { fail(error.localizedDescription) }
    }
}

@main struct Main {
    @MainActor static func main() {
        let app = NSApplication.shared
        let launcher = Launcher()
        app.delegate = launcher
        withExtendedLifetime(launcher) { app.run() }
    }
}
