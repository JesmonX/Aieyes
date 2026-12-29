import AppKit
import CoreGraphics
import Darwin
import Foundation
import QuartzCore
import SwiftUI
@testable import Aieyes

@MainActor final class PowerCpuMemDelegate: NSObject, NSApplicationDelegate {
    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        Task {
            do {
                try await run()
                NSApp.terminate(nil)
            } catch {
                fputs("verify-power-cpu-mem failed: \(error)\n", stderr)
                exit(1)
            }
        }
    }

    private func cpuMs() -> Double {
        var usage = rusage()
        getrusage(RUSAGE_SELF, &usage)
        return (Double(usage.ru_utime.tv_sec + usage.ru_stime.tv_sec) * 1000.0)
            + (Double(usage.ru_utime.tv_usec + usage.ru_stime.tv_usec) / 1000.0)
    }

    private func memoryBytes() -> (physFootprint: UInt64, rss: UInt64) {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(MemoryLayout.size(ofValue: info) / MemoryLayout<integer_t>.size)
        let kr = withUnsafeMutablePointer(to: &info) { ptr in
            ptr.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
                task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
            }
        }
        return kr == KERN_SUCCESS ? (info.phys_footprint, info.resident_size) : (0, 0)
    }

    private func threadCount() -> Int {
        var list: thread_act_array_t?
        var count: mach_msg_type_number_t = 0
        let kr = task_threads(mach_task_self_, &list, &count)
        guard kr == KERN_SUCCESS, let list else { return 0 }
        let size = vm_size_t(Int(count) * MemoryLayout<thread_act_t>.stride)
        vm_deallocate(mach_task_self_, vm_address_t(bitPattern: list), size)
        return Int(count)
    }

    private func parseTopSizeBytes(_ raw: String) -> Int64 {
        let s = raw.trimmingCharacters(in: CharacterSet(charactersIn: "+- "))
        guard !s.isEmpty, s != "N/A" else { return 0 }
        let last = s.last!
        let mult: Double
        let numStr: String
        switch last {
        case "B", "b": mult = 1; numStr = String(s.dropLast())
        case "K", "k": mult = 1024; numStr = String(s.dropLast())
        case "M", "m": mult = 1024 * 1024; numStr = String(s.dropLast())
        case "G", "g": mult = 1024 * 1024 * 1024; numStr = String(s.dropLast())
        default: mult = 1; numStr = s
        }
        return Int64((Double(numStr) ?? 0) * mult)
    }

    private func childCoreStats(parentPID: pid_t) -> (count: Int, totalRssBytes: Int64, totalPhysBytes: Int64, totalThreads: Int) {
        let pipe = Pipe()
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/bin/ps")
        p.arguments = ["-axo", "pid=,ppid=,rss=,comm="]
        p.standardOutput = pipe
        p.standardError = FileHandle.nullDevice
        try? p.run()
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        let text = String(data: data, encoding: .utf8) ?? ""
        var pids: [Int32] = []
        var totalRss: Int64 = 0
        for line in text.split(separator: "\n") {
            let parts = line.split(whereSeparator: { $0.isWhitespace })
            guard parts.count >= 4, let pid = Int32(parts[0]), let ppid = Int32(parts[1]), ppid == parentPID,
                  let rssKb = Int64(parts[2]) else { continue }
            if parts[3].contains("aieyes-core") {
                pids.append(pid)
                totalRss += rssKb * 1024
            }
        }
        var totalPhys: Int64 = 0
        var totalThreads = 0
        if !pids.isEmpty {
            let tPipe = Pipe()
            let tp = Process()
            tp.executableURL = URL(fileURLWithPath: "/usr/bin/top")
            tp.arguments = ["-l", "1", "-stats", "pid,mem,threads"]
            tp.standardOutput = tPipe
            tp.standardError = FileHandle.nullDevice
            try? tp.run()
            let tData = tPipe.fileHandleForReading.readDataToEndOfFile()
            tp.waitUntilExit()
            let pidSet = Set(pids)
            for line in (String(data: tData, encoding: .utf8) ?? "").split(separator: "\n") {
                let parts = line.split(whereSeparator: { $0.isWhitespace })
                guard parts.count >= 3, let pid = Int32(parts[0]), pidSet.contains(pid) else { continue }
                totalPhys += parseTopSizeBytes(String(parts[1]))
                let thPart = String(parts[2]).split(separator: "/").first.map(String.init) ?? "0"
                totalThreads += Int(thPart.trimmingCharacters(in: CharacterSet(charactersIn: "+-"))) ?? 0
            }
        }
        return (pids.count, totalRss, totalPhys, totalThreads)
    }

    private func makeTestImage(width: Int, height: Int) -> CGImage {
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        let ctx = CGContext(
            data: nil,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: width * 4,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        )!
        ctx.clear(CGRect(x: 0, y: 0, width: width, height: height))
        ctx.setFillColor(CGColor(red: 1, green: 0.4, blue: 0.1, alpha: 1))
        ctx.fillEllipse(in: CGRect(x: width / 4, y: height / 4, width: width / 2, height: height / 2))
        return ctx.makeImage()!
    }

    private func makeVfxAtlasFile(at url: URL) throws {
        let img = makeTestImage(width: 256, height: 256)
        let rep = NSBitmapImageRep(cgImage: img)
        guard let png = rep.representation(using: .png, properties: [:]) else {
            throw ClientError.message("Failed to encode VFX atlas PNG")
        }
        try png.write(to: url)
    }

    /// Visible floating-window compositing benchmark comparing legacy 60fps dynamic shadow-blur
    /// against Phase 2 fixed-radius shadowOpacity (15fps) + vector double-stroke halo (20fps).
    private func runGpuBench(mode: String, seconds: Double) async throws {
        let panel = NSPanel(
            contentRect: NSRect(x: 240, y: 240, width: 320, height: 320),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.level = .floating
        let container = NSView(frame: NSRect(x: 0, y: 0, width: 320, height: 320))
        container.wantsLayer = true
        container.layer?.isOpaque = false
        container.layer?.backgroundColor = nil
        panel.contentView = container

        let spriteImg = makeTestImage(width: 256, height: 256)
        let spriteFrame = NSRect(x: 94, y: 88, width: 132, height: 143)
        let badgePositions = [
            NSPoint(x: 56, y: 220), NSPoint(x: 138, y: 256),
            NSPoint(x: 220, y: 220), NSPoint(x: 246, y: 140),
        ]

        if mode == "legacy" {
            let spriteView = NSView(frame: spriteFrame)
            spriteView.wantsLayer = true
            spriteView.layer?.isOpaque = false
            spriteView.layer?.contents = spriteImg
            spriteView.layer?.masksToBounds = false
            spriteView.layer?.shadowColor = NSColor.white.cgColor
            spriteView.layer?.shadowOffset = .zero
            spriteView.layer?.shadowOpacity = 0.95
            spriteView.layer?.shadowRadius = 8.5
            let opacityAnim = CABasicAnimation(keyPath: "shadowOpacity")
            opacityAnim.fromValue = 0.18; opacityAnim.toValue = 1.0
            let radiusAnim = CABasicAnimation(keyPath: "shadowRadius")
            radiusAnim.fromValue = 3.0; radiusAnim.toValue = 12.0
            let group = CAAnimationGroup()
            group.animations = [opacityAnim, radiusAnim]
            group.duration = 1.15; group.autoreverses = true; group.repeatCount = .infinity
            group.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
            group.isRemovedOnCompletion = false
            spriteView.layer?.add(group, forKey: "pet.evolveGlow")
            container.addSubview(spriteView)

            for (i, pos) in badgePositions.enumerated() {
                let badge = NSView(frame: NSRect(x: pos.x, y: pos.y, width: 44, height: 44))
                badge.wantsLayer = true
                let halo = CAShapeLayer()
                halo.frame = badge.bounds
                halo.fillColor = nil; halo.lineCap = .round; halo.lineWidth = 4.4
                halo.path = CGPath(ellipseIn: badge.bounds.insetBy(dx: 7, dy: 7), transform: nil)
                halo.strokeColor = NSColor.systemBlue.cgColor
                halo.shadowColor = NSColor.systemBlue.cgColor
                halo.shadowOpacity = 0.65; halo.shadowRadius = 4; halo.shadowOffset = .zero
                badge.layer?.addSublayer(halo)
                let op = CABasicAnimation(keyPath: "opacity"); op.fromValue = 0.16; op.toValue = 0.54
                let sc = CABasicAnimation(keyPath: "transform.scale"); sc.fromValue = 0.98; sc.toValue = 1.16
                let g = CAAnimationGroup()
                g.animations = [op, sc]; g.duration = 1.1; g.autoreverses = true; g.repeatCount = .infinity
                g.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
                g.isRemovedOnCompletion = false
                g.beginTime = halo.convertTime(CACurrentMediaTime(), from: nil) - Double(i) * 0.35
                halo.add(g, forKey: "orbit.pulse")
                container.addSubview(badge)
            }
        } else {
            let spriteView = PetLayerImage(frame: spriteFrame)
            let idleState = PetState(behavior: "idle", label: "空闲", row: 0, frames: 1, frameMs: 1000, key: "gpu")
            container.addSubview(spriteView)
            spriteView.configure(images: [spriteImg], state: idleState, identity: "gpu:evolve", playing: true, reduced: false, evolveGlow: true)
            for (i, pos) in badgePositions.enumerated() {
                let badge = PetOrbitPulseLayerView(frame: NSRect(x: pos.x, y: pos.y, width: 44, height: 44))
                container.addSubview(badge)
                badge.configure(color: .blue, needsInput: false, index: i, playing: true, reduced: false)
            }
        }

        panel.orderFrontRegardless()
        print("GPU_BENCH_READY \(ProcessInfo.processInfo.processIdentifier)", terminator: "\n")
        fflush(stdout)
        try await Task.sleep(for: .seconds(seconds))
        panel.orderOut(nil)
    }

    func run() async throws {
        let args = CommandLine.arguments
        if args.count >= 4, args[1] == "--gpu-bench" {
            let mode = args[2]
            let secs = Double(args[3]) ?? 12.0
            try await runGpuBench(mode: mode, seconds: secs)
            return
        }
        let outputPath = args.count > 1 ? args[1] : ".local/perf-exp-20261229/ui-report.json"
        let idleSeconds = args.count > 2 ? (Double(args[2]) ?? 12.0) : 12.0

        // 1. Hit-mask memory & rasterization microbenchmark (8 frames of 512x512 sprite)
        let frames = (0..<8).map { _ in makeTestImage(width: 512, height: 512) }
        let maskView = PetLayerImage(frame: NSRect(x: 0, y: 0, width: 132, height: 143))
        let state8 = PetState(behavior: "running", label: "工作", row: 1, frames: 8, frameMs: 120, key: "bench")
        maskView.configure(images: frames, state: state8, identity: "bench:mask", playing: false, reduced: true)
        let maskMemBefore = memoryBytes().physFootprint
        let maskCpuBefore = cpuMs()
        var centerHit = false
        var cornerHit = false
        for i in 0..<8 {
            let sub = [frames[i]]
            let oneState = PetState(behavior: "idle", label: "空闲", row: 0, frames: 1, frameMs: 1000, key: "f\(i)")
            maskView.configure(images: sub, state: oneState, identity: "bench:f\(i)", playing: false, reduced: true)
            centerHit = maskView.opaque(at: NSPoint(x: 66, y: 71))
            cornerHit = maskView.opaque(at: NSPoint(x: 4, y: 4))
        }
        let multiView = PetLayerImage(frame: NSRect(x: 0, y: 0, width: 132, height: 143))
        let fastState = PetState(behavior: "running", label: "工作", row: 1, frames: 8, frameMs: 30, key: "multi")
        multiView.configure(images: frames, state: fastState, identity: "bench:multi", playing: true, reduced: false)
        for _ in 0..<24 {
            _ = multiView.opaque(at: NSPoint(x: 66, y: 71))
            try await Task.sleep(for: .milliseconds(15))
        }
        let maskCpuDelta = cpuMs() - maskCpuBefore
        let maskMemDelta = Int64(memoryBytes().physFootprint) - Int64(maskMemBefore)
        precondition(centerHit && !cornerHit, "Hit mask center must be opaque and corner transparent")

        // 2. DigimonVfxController CPU/wakeup benchmark (waiting + burst over 4s)
        let tmpDir = FileManager.default.temporaryDirectory.appendingPathComponent("aieyes-vfx-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: tmpDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tmpDir) }
        let atlasURL = tmpDir.appendingPathComponent("vfx.png")
        try makeVfxAtlasFile(at: atlasURL)

        let dummyPetWin = NSWindow(
            contentRect: NSRect(x: 300, y: 300, width: 144, height: 168),
            styleMask: [.borderless],
            backing: .buffered,
            defer: false
        )
        dummyPetWin.isOpaque = false
        dummyPetWin.backgroundColor = .clear
        dummyPetWin.orderFrontRegardless()
        let vfx = DigimonVfxController()
        let vfxState = PetState(
            behavior: "running",
            label: "工作",
            row: 1,
            frames: 8,
            frameMs: 250,
            key: "vfx-bench",
            vfx: DigimonVfxSpec(kind: "fireball", triggerFrame: 5, originX: 0.7, originY: 0.4, reach: 180, durationMs: 650, scale: 1.0, accentHex: "#ff6b2b")
        )
        let vfxEpoch = CACurrentMediaTime()
        vfx.update(
            enabled: true,
            vfxSpritePath: atlasURL.path,
            state: vfxState,
            scale: 1.0,
            flippedLeft: false,
            spriteRectProvider: { NSRect(x: 300, y: 300, width: 132, height: 143) },
            screenFrame: NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900),
            petWindow: dummyPetWin,
            epochProvider: { vfxEpoch }
        )
        let vfxCpuBefore = cpuMs()
        try await Task.sleep(for: .seconds(4))
        let vfxCpuDelta = cpuMs() - vfxCpuBefore
        vfx.stop()
        dummyPetWin.orderOut(nil)

        // 3. AppModel steady-state idle with real aieyes-core (measures child process fleet + idle polling)
        var overrides = NativePanelKey.snapshotOverrides()
        overrides["aieyes.pet.enabled"] = false
        UserDefaults.standard.setVolatileDomain(overrides, forName: UserDefaults.argumentDomain)

        let model = AppModel(autostart: true)
        defer { model.stop() }
        for _ in 0..<80 {
            if model.settingsLoaded { break }
            try await Task.sleep(for: .milliseconds(100))
        }
        try await Task.sleep(for: .seconds(2))

        let selfPid = ProcessInfo.processInfo.processIdentifier
        let idleCpuBefore = cpuMs()
        let idleMemBefore = memoryBytes()
        let childrenStart = childCoreStats(parentPID: selfPid)
        let threadsStart = threadCount()

        try await Task.sleep(for: .seconds(idleSeconds))

        let idleCpuDelta = cpuMs() - idleCpuBefore
        let idleMemAfter = memoryBytes()
        let childrenEnd = childCoreStats(parentPID: selfPid)
        let threadsEnd = threadCount()

        let report: [String: Any] = [
            "hitMask": [
                "cpuMs": (maskCpuDelta * 100).rounded() / 100,
                "physFootprintDeltaBytes": maskMemDelta,
                "centerHit": centerHit,
                "cornerHit": cornerHit,
            ],
            "digimonVfx4s": [
                "cpuMs": (vfxCpuDelta * 100).rounded() / 100,
            ],
            "appModelIdle": [
                "durationSec": idleSeconds,
                "uiCpuMs": (idleCpuDelta * 100).rounded() / 100,
                "uiPhysFootprintBytes": idleMemAfter.physFootprint,
                "uiPhysFootprintDeltaBytes": Int64(idleMemAfter.physFootprint) - Int64(idleMemBefore.physFootprint),
                "uiRssBytes": idleMemAfter.rss,
                "uiThreadsStart": threadsStart,
                "uiThreadsEnd": threadsEnd,
                "coreChildCountStart": childrenStart.count,
                "coreChildCountEnd": childrenEnd.count,
                "coreChildrenTotalRssBytesStart": childrenStart.totalRssBytes,
                "coreChildrenTotalRssBytesEnd": childrenEnd.totalRssBytes,
                "coreChildrenTotalPhysBytesStart": childrenStart.totalPhysBytes,
                "coreChildrenTotalPhysBytesEnd": childrenEnd.totalPhysBytes,
                "coreChildrenTotalThreadsEnd": childrenEnd.totalThreads,
            ],
        ]
        let outURL = URL(fileURLWithPath: outputPath)
        try FileManager.default.createDirectory(at: outURL.deletingLastPathComponent(), withIntermediateDirectories: true)
        let data = try JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys])
        try data.write(to: outURL)
    }
}

@main struct PowerCpuMemMain {
    static func main() {
        let app = NSApplication.shared
        let delegate = PowerCpuMemDelegate()
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }
}
