import Foundation
import AppKit
import Metal
import Darwin
@testable import Aieyes
@main struct VerifyPets {
    static func checkpoint(_ message: String) {
        FileHandle.standardOutput.write(Data((message + "\n").utf8))
    }
    static func unsupportedRenderer(virtualIntelCI: Bool, requireGraphics: Bool, signal: Int32?, diagnostic: String) -> Bool {
        virtualIntelCI && !requireGraphics && signal == SIGABRT
            && diagnostic.contains("+[MTLLoader sliceIDForDevice:")
            && diagnostic.contains("Target device architecture is nil")
    }
    @MainActor static func pump(_ duration: TimeInterval = 0.2) {
        let until = Date().addingTimeInterval(duration)
        while Date() < until {
            if let event = NSApp.nextEvent(matching: .any, until: Date().addingTimeInterval(0.01), inMode: .default, dequeue: true) { NSApp.sendEvent(event) }
            RunLoop.main.run(until: Date().addingTimeInterval(0.005))
        }
    }
    @MainActor static func waitUntil(_ message: String, condition: () -> Bool) {
        let deadline = Date().addingTimeInterval(5)
        while !condition() && Date() < deadline { pump(0.05) }
        if !condition() {
            checkpoint("Window diagnostic: active=\(NSApp.isActive), hidden=\(NSApp.isHidden), policy=\(NSApp.activationPolicy().rawValue), screens=\(NSScreen.screens.map(\.frame))")
            for window in NSApp.windows { checkpoint("Window diagnostic: visible=\(window.isVisible), occlusion=\(window.occlusionState.rawValue), frame=\(window.frame), screen=\(String(describing: window.screen?.frame))") }
        }
        precondition(condition(), message)
    }
    @MainActor static func show(_ window: NSWindow) {
        window.orderFrontRegardless()
        waitUntil("Animation test window did not become visible", condition: {
            window.isVisible && window.occlusionState.contains(.visible)
        })
    }
    @MainActor static func main() throws {
        precondition(NativeContextMenu.entries(pet: true, visible: true).map { $0.1 } == ["open-panel", "open", "settings", "pet-settings", "separator", "check-updates", "hide", "separator", "quit"])
        precondition(NativeContextMenu.entries(pet: false, visible: false, sampling: true).map { $0.0 } == ["打开悬浮面板", "打开主窗口", "设置…", "管理采样…", "", "检查更新", "显示桌宠", "", "退出 Aieyes"])

        if CommandLine.arguments.contains("--window-tests") {
            _ = NSApplication.shared
            NSApp.finishLaunching()
            try verifyWindow()
            return
        }
        let metalDevice = MTLCreateSystemDefaultDevice()
        let canRenderSymbolEffects = metalDevice != nil && !CommandLine.arguments.contains("--without-metal-device")
        if CommandLine.arguments.contains("--require-metal-device") {
            precondition(canRenderSymbolEffects, "The graphics acceptance run requires a Metal device")
        }
        checkpoint("Pet graphics environment: Metal device = \(metalDevice?.name ?? "none")")
        let driverAbort = "+[MTLLoader sliceIDForDevice:legacyDriverVersion:airntDriverVersion:]: Target device architecture is nil"
        precondition(unsupportedRenderer(virtualIntelCI: true, requireGraphics: false, signal: SIGABRT, diagnostic: driverAbort))
        precondition(!unsupportedRenderer(virtualIntelCI: false, requireGraphics: false, signal: SIGABRT, diagnostic: driverAbort))
        precondition(!unsupportedRenderer(virtualIntelCI: true, requireGraphics: true, signal: SIGABRT, diagnostic: driverAbort))
        precondition(!unsupportedRenderer(virtualIntelCI: true, requireGraphics: false, signal: SIGILL, diagnostic: driverAbort))
        precondition(!unsupportedRenderer(virtualIntelCI: true, requireGraphics: false, signal: SIGABRT, diagnostic: "Precondition failed"))
        precondition(!unsupportedRenderer(virtualIntelCI: true, requireGraphics: false, signal: nil, diagnostic: driverAbort))
        let idleCadence = [1, 279, 281, 391, 501, 641, 781, 1101].map { PetState.idle.frame(elapsed: Double($0) / 1000, reduced: false) }
        precondition(idleCadence == [0,0,1,2,3,4,5,0])
        precondition(PetState.unknown.frameMs == PetState.idle.frameMs)
        for (row, values) in CoreContract.petFrameDurations.enumerated() {
            let pet = PetState(behavior: "fixture", label: "Fixture", row: row, frames: values.count, frameMs: 100, key: "fixture", frameDurationsMs: values)
            precondition(pet.frame(elapsed: 0, reduced: false) == row * 8)
            precondition(pet.frame(elapsed: 100, reduced: true) == row * 8)
            let cycle = values.reduce(0, +)
            for repetition in 0..<4 {
                var boundary = repetition * cycle
                for (index, duration) in values.enumerated() {
                    precondition(pet.frame(elapsed: Double(boundary + 1) / 1000, reduced: false) == row * 8 + index)
                    precondition(pet.frame(elapsed: Double(boundary + duration - 1) / 1000, reduced: false) == row * 8 + index)
                    boundary += duration
                }
            }
        }
        let legacyShort = PetState(behavior: "fixture", label: "Fixture", row: 0, frames: 2, frameMs: 90, key: "fixture")
        precondition(legacyShort.frame(elapsed: 0.091, reduced: false) == 1 && legacyShort.frame(elapsed: 0.181, reduced: false) == 0)
        var emptyDurations = PetState.idle
        emptyDurations.frameDurationsMs = []
        precondition(emptyDurations.frame(elapsed: 0.15, reduced: false) == 0, "Empty legacy durations share the row timing")
        emptyDurations.frameDurationsMs = [0]
        precondition(emptyDurations.frame(elapsed: 0.15, reduced: false) == 1, "Malformed explicit durations fall back to frameMs")
        let area = NSRect(x: 0, y: 24, width: 1440, height: 850)
        precondition(PetWindowGeometry.origin(frame: NSRect(x: 48, y: 200, width: 144, height: 168), areas: [area], snap: true).x == 0)
        precondition(PetWindowGeometry.origin(frame: NSRect(x: 49, y: 200, width: 144, height: 168), areas: [area], snap: true).x == 49)
        precondition(PetWindowGeometry.origin(frame: NSRect(x: 1250, y: 200, width: 144, height: 168), areas: [area], snap: true).x == 1296)
        let otherArea = NSRect(x: -1280, y: 0, width: 1280, height: 800)
        let onOtherScreen = PetWindowGeometry.origin(frame: NSRect(x: -1250, y: 40, width: 288, height: 336), areas: [area, otherArea], snap: true, preferredPoint: NSPoint(x: -1200, y: 80))
        precondition(onOtherScreen == NSPoint(x: -1280, y: 0), "Snapping uses each display's work area and logical points at every pet scale")
        let libraryViewport = CGRect(x: 200, y: 100, width: 360, height: 260)
        let settingsViewport = CGRect(x: 180, y: 80, width: 400, height: 400)
        precondition(PetPreviewVisibility.isVisible(CGRect(x: 204, y: 112, width: 352, height: 92), viewport: libraryViewport, enclosing: settingsViewport))
        precondition(!PetPreviewVisibility.isVisible(CGRect(x: 204, y: 364, width: 352, height: 92), viewport: libraryViewport, enclosing: settingsViewport), "Rows beyond the library viewport must stop")
        precondition(!PetPreviewVisibility.isVisible(CGRect(x: 204, y: 520, width: 352, height: 92), viewport: libraryViewport.offsetBy(dx: 0, dy: 420), enclosing: settingsViewport), "The entire library scrolled outside Settings must stop")
        _ = NSApplication.shared
        NSApp.finishLaunching()
        let context = CGContext(data: nil, width: 8, height: 8, bitsPerComponent: 8, bytesPerRow: 32, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        let images = (0..<8).map { frame -> CGImage in context.setFillColor(CGColor(gray: Double(frame)/8, alpha: 1)); context.fill(CGRect(x:0,y:0,width:8,height:8)); return context.makeImage()! }
        precondition(PetPlaybackSpeed.resolve("normal", digimon: true) == .normal)
        precondition(PetPlaybackSpeed.resolve("half", digimon: true) == .half)
        if !UserDefaults.standard.bool(forKey: "aieyes.pet.halfSpeed") {
            precondition(PetPlaybackSpeed.resolve("", digimon: true) == .twoThirds)
            precondition(PetPlaybackSpeed.resolve("", digimon: false) == .normal)
        }
        let tomahawk = [116, 85, 90, 118, 98, 85, 92, 115]
        let slower = PetWideGeometry.playbackDurations(tomahawk, speed: .twoThirds)
        precondition(slower == [174, 128, 135, 177, 147, 127, 138, 173])
        precondition(slower.reduce(0, +) == (tomahawk.reduce(0, +) * 3 + 1) / 2)
        precondition(PetWideGeometry.playbackDurations([510], speed: .twoThirds) == [540])
        precondition(PetWideGeometry.playbackDurations(tomahawk, speed: .half) == tomahawk.map { $0 * 2 })
        precondition(PetWideGeometry.playbackDurations([510], speed: .half) == [720])
        precondition(PetWideGeometry.playbackDurations([510], wide: false, speed: .half) == [1020])
        precondition(PetWideGeometry.playbackDurations([760, 510, 300, 230, 260, 230]) == [360, 360, 300, 230, 260, 230])
        for durations in CoreContract.petFrameDurations {
            let animation = PetLayerImage.keyframes(images: images, durations: durations)!
            precondition(animation.calculationMode == .discrete && animation.values?.count == durations.count)
            precondition(animation.duration == Double(durations.reduce(0,+))/1000 && animation.repeatCount == .infinity)
            var point = [Float](repeating:0,count:2)
            for index in [1,2] { animation.timingFunction!.getControlPoint(at:index,values:&point);precondition(abs(point[0]-point[1])<1e-6,"Global timing must remain linear so frame durations are exact") }
            var cumulative = 0
            for (index, duration) in durations.enumerated() { cumulative += duration; precondition(abs(animation.keyTimes![index+1].doubleValue - Double(cumulative)/Double(durations.reduce(0,+))) < 1e-12) }
        }
        checkpoint("Pet frame timing and Core Animation keyframe configuration passed")
        let maskContext = CGContext(data:nil,width:8,height:8,bitsPerComponent:8,bytesPerRow:32,space:CGColorSpaceCreateDeviceRGB(),bitmapInfo:CGImageAlphaInfo.premultipliedLast.rawValue)!
        maskContext.setFillColor(CGColor(gray:1,alpha:1)); maskContext.fill(CGRect(x:0,y:6,width:2,height:2))
        let hitSprite = PetLayerImage(frame:NSRect(x:0,y:0,width:80,height:80))
        hitSprite.configure(images:[maskContext.makeImage()!],state:.idle,identity:"alpha-corner",playing:false,reduced:true)
        precondition(hitSprite.opaque(at:NSPoint(x:10,y:70)), "The visible upper-left pixels must accept input")
        precondition(!hitSprite.opaque(at:NSPoint(x:10,y:10)) && !hitSprite.opaque(at:NSPoint(x:70,y:70)), "Transparent pixels must pass input through, without vertically mirroring the mask")
        precondition(!hitSprite.opaque(at:NSPoint(x:-1,y:70)))
        checkpoint("Pet alpha mask orientation and transparent pixel hit testing passed")
        let animationWindow = NSWindow(contentRect: NSRect(x:200,y:200,width:144,height:168), styleMask: [.titled], backing: .buffered, defer: false)
        animationWindow.isReleasedWhenClosed = false; animationWindow.level = .statusBar
        let sprite = PetLayerImage(); animationWindow.contentView = sprite
        show(animationWindow)
        var clockState = PetState.idle
        func configure() { sprite.configure(images: images, state: clockState, identity: clockState.animationIdentity, playing: true, reduced: false) }
        configure(); let starts = sprite.animationStarts
        precondition(starts > 0)
        for count in 0..<30 { clockState.activeCount = count; configure() }
        precondition(sprite.animationStarts == starts, "Unrelated state updates must not restart keyframes")
        clockState.key = "a-new-turn"; configure(); precondition(sprite.animationStarts == starts)
        for timings in [CoreContract.petFrameDurations[0], Array(repeating: 100, count: 6)] {
            clockState.frameDurationsMs = timings
            configure()
            // Pause the layer clock at each frame midpoint: Core Animation still evaluates the presented keyframes,
            // including the last frame, without depending on how promptly a loaded machine runs the sampler.
            guard let layer = sprite.layer, let frames = layer.animation(forKey: "pet.frames") else { preconditionFailure("Playing sprite has no frame animation") }
            let (speed, offset) = (layer.speed, layer.timeOffset)
            var boundary = 0.0
            for (index, duration) in timings.enumerated() {
                // A presentation copy reflects committed layer timing, so commit the paused clock before sampling it.
                layer.speed = 0; layer.timeOffset = frames.beginTime + (boundary + Double(duration) / 2) / 1000; CATransaction.flush()
                guard let contents = layer.presentation()?.contents else { preconditionFailure("Visible sprite has no presentation image") }
                let displayed = (contents as! CGImage).dataProvider?.data
                precondition(displayed == images[index].dataProvider?.data, "Presentation image must match the variable frame timing, including the last frame: frame \(index) of \(timings) showed \(images.firstIndex { $0.dataProvider?.data == displayed }.map(String.init) ?? "an unknown image")")
                boundary += Double(duration)
            }
            layer.speed = speed; layer.timeOffset = offset; CATransaction.flush()
        }
        checkpoint("Pet presentation images match normal and uniform frame timing")
        sprite.configure(images: images, state: clockState, identity: clockState.animationIdentity, playing: true, reduced: true)
        precondition(sprite.layer?.animation(forKey:"pet.frames") == nil, "Reduced motion retains the first frame")
        configure(); animationWindow.orderOut(nil)
        waitUntil("Hidden windows stop animation", condition: { sprite.layer?.animation(forKey: "pet.frames") == nil })
        animationWindow.close()
        checkpoint("Pet keyframe reuse, reduced motion and hidden-window pause passed")
        // Verify orbit layout geometry, grouping, quota matching, and breathing pulse lifecycle.
        for count in 1...PetOrbitLayout.maxSlots {
            let slots = PetOrbitLayout.slots(count: count, scale: 1)
            precondition(slots.count == count)
            let width = PetAppearance.width(hasOrbit: true, scale: 1)
            let half = PetOrbitLayout.nodeSize / 2
            for slot in slots {
                precondition(slot.cx - half >= 6 && slot.cx + half <= width - 6, "Orbit slot \(slot) exceeded horizontal bounds")
                precondition(slot.cy - half >= 6, "Orbit slot \(slot) exceeded top bounds")
            }
        }
        precondition(PetOrbitLayout.preferredEdge(for: PetOrbitLayout.slots(count: 3)[0]) == .minX)
        precondition(PetOrbitLayout.preferredEdge(for: PetOrbitLayout.slots(count: 3)[1]) == .minY)
        precondition(PetOrbitLayout.preferredEdge(for: PetOrbitLayout.slots(count: 3)[2]) == .maxX)
        let now = Date(timeIntervalSince1970: 1_000_000)
        let quotaA = Quota(sourceId: "src-a", accountId: "acct-a", provider: "codex", name: "Codex A", updatedAt: 1_000_000, origin: "local",
                           windows: [QuotaWindow(name: "5h", usedPercent: 10, windowMinutes: CoreContract.fiveHourMinutes, resetsAt: 1_003_600)],
                           bankReset: nil, bankUpdatedAt: nil, plan: "plus", error: nil)
        let quotaB = Quota(sourceId: "src-codex-b", accountId: "acct-b", provider: "codex", name: "Codex B", updatedAt: 1_000_000, origin: "local",
                           windows: [QuotaWindow(name: "5h", usedPercent: 35, windowMinutes: CoreContract.fiveHourMinutes, resetsAt: 1_007_200),
                                     QuotaWindow(name: "7d", usedPercent: 42, windowMinutes: CoreContract.weekMinutes, resetsAt: nil)],
                           bankReset: nil, bankUpdatedAt: nil, plan: "pro", error: nil)
        var s1 = LiveSession(id: "s1", source: "claude", phase: .working, updatedAt: now); s1.provider = "claude"
        var s2 = LiveSession(id: "s2", source: "codex", phase: .thinking, updatedAt: now); s2.provider = "codex"; s2.quotaAccountKey = "codex:acct-b"
        var s3 = LiveSession(id: "s3", source: "work", phase: .needsInput, updatedAt: now); s3.provider = "chatgpt-work"
        var s4 = LiveSession(id: "s4", source: "cursor", phase: .complete, updatedAt: now); s4.provider = "cursor"
        let projectedOrbit = PetOrbitStore.project(sessions: [s1, s2, s3, s4], quotas: [quotaA, quotaB], now: now)
        precondition(projectedOrbit.count == 2 && projectedOrbit[0].provider == "codex" && projectedOrbit[0].activeCount == 2 && projectedOrbit[0].phase == SessionPhase.needsInput)
        precondition(projectedOrbit[0].quota?.accountName == "Codex B" && projectedOrbit[0].quota?.summary == "5h 65% (2h) · 7d 58%")
        precondition(projectedOrbit[1].provider == "claude" && projectedOrbit[1].quota == nil)
        precondition(PetOrbitStore.project(sessions: [s2, s3], quotas: [quotaA], now: now).first?.quota == nil)
        let manyProviders = ["codex", "claude", "antigravity", "cursor", "opencode", "kimi", "qoder", "grok", "pi"]
        let manySessions: [LiveSession] = manyProviders.enumerated().map { idx, prov in
            var s = LiveSession(id: "m-\(idx)", source: prov, phase: prov == "pi" ? .needsInput : .working, updatedAt: now)
            s.provider = prov
            return s
        }
        let foldedOrbit = PetOrbitStore.project(sessions: manySessions, quotas: [], now: now)
        precondition(foldedOrbit.count == PetOrbitLayout.maxSlots && foldedOrbit.last?.isOverflow == true && foldedOrbit.last?.overflowProviders.count == 3 && foldedOrbit.last?.phase == SessionPhase.needsInput)
        let pulseWindow = NSWindow(contentRect: NSRect(x: 220, y: 220, width: 44, height: 44), styleMask: [.titled], backing: .buffered, defer: false)
        pulseWindow.isReleasedWhenClosed = false; pulseWindow.level = .statusBar
        let pulseView = PetOrbitPulseLayerView(frame: NSRect(x: 0, y: 0, width: 44, height: 44))
        pulseWindow.contentView = pulseView
        show(pulseWindow)
        pulseView.configure(color: Palette.accent, needsInput: false, index: 0, playing: true, reduced: false)
        let pulseStarts = pulseView.animationStarts
        precondition(pulseStarts > 0, "Visible orbit pulse must start GPU animation")
        pulseView.configure(color: Palette.accent, needsInput: false, index: 0, playing: true, reduced: true)
        pulseView.configure(color: Palette.accent, needsInput: false, index: 0, playing: true, reduced: false)
        pulseWindow.orderOut(nil)
        pulseWindow.close()
        checkpoint("Pet orbit geometry, grouping, quota matching and pulse lifecycle passed")
        if CommandLine.arguments.contains("--without-metal-device") {
            checkpoint("SKIP Metal/SwiftUI graphics integration: forced no-GPU fixture; timing, geometry and layer lifecycle checks passed")
            return
        }
        let log = FileManager.default.temporaryDirectory.appendingPathComponent("aieyes-pet-window-" + UUID().uuidString + ".log")
        _ = FileManager.default.createFile(atPath: log.path, contents: nil)
        defer { try? FileManager.default.removeItem(at: log) }
        let output = try FileHandle(forWritingTo: log)
        let child = Process()
        child.executableURL = URL(fileURLWithPath: CommandLine.arguments[0])
        child.arguments = ["--window-tests"]
        child.standardOutput = output; child.standardError = output
        try child.run(); child.waitUntilExit(); try output.close()
        let diagnostic = try String(contentsOf: log, encoding: .utf8)
        FileHandle.standardOutput.write(Data(diagnostic.utf8))
        guard child.terminationStatus != 0 else { return }
        #if arch(x86_64)
        let virtualIntelCI = ProcessInfo.processInfo.environment["CI"] == "true"
            && (metalDevice == nil || metalDevice!.name.localizedCaseInsensitiveContains("paravirtual"))
        #else
        let virtualIntelCI = false
        #endif
        guard unsupportedRenderer(virtualIntelCI: virtualIntelCI,
            requireGraphics: CommandLine.arguments.contains("--require-metal-device"),
            signal: child.terminationReason == .uncaughtSignal ? child.terminationStatus : nil,
            diagnostic: diagnostic) else {
            throw NSError(domain: "Aieyes.PetWindowTests", code: Int(child.terminationStatus),
                userInfo: [NSLocalizedDescriptionKey: "Pet window integration failed; see child process diagnostics above"])
        }
        checkpoint("SKIP Metal/SwiftUI graphics integration: Intel CI virtual GPU cannot load the required Metal architecture; timing, geometry and Core Animation layer lifecycle checks passed")
    }
    @MainActor static func verifyWindow() throws {
        let canRenderSymbolEffects = MTLCreateSystemDefaultDevice() != nil
        // Keep both symbol effects and SwiftUI rendering in the graphics child:
        // driver shader compilation may complete after a view is closed.
        if canRenderSymbolEffects {
            let menuWindow = NSWindow(contentRect: NSRect(x:200,y:200,width:22,height:22), styleMask: [.borderless], backing: .buffered, defer: false)
            menuWindow.isReleasedWhenClosed = false; menuWindow.level = .statusBar
            let menuImage = MenuActivityImage(); menuWindow.contentView = menuImage
            show(menuWindow)
            menuImage.configure(phase:.working,playing:true);let pulses = menuImage.animationStarts
            precondition(pulses > 0)
            for _ in 0..<30 { menuImage.configure(phase:.working,playing:true) }
            precondition(menuImage.animationStarts == pulses, "Stable menu snapshots must not restart the system pulse")
            menuImage.configure(phase:.working,playing:false); menuWindow.close()
            checkpoint("Menu system pulse start, reuse and stop passed")
        } else {
            checkpoint("SKIP live menu symbol effect: no usable Metal device; SwiftUI window capability probe continues")
        }
        let defaults = UserDefaults.standard
        let savedEnabled = defaults.object(forKey: "aieyes.pet.enabled")
        let savedPosition = defaults.object(forKey: "aieyes.pet.position")
        let savedScale = defaults.object(forKey: "aieyes.pet.scale")
        let savedFullscreen = defaults.object(forKey: "aieyes.pet.hideInFullscreen")
        defer {
            defaults.set(savedEnabled, forKey: "aieyes.pet.enabled")
            defaults.set(savedPosition, forKey: "aieyes.pet.position")
            defaults.set(savedScale, forKey: "aieyes.pet.scale")
            defaults.set(savedFullscreen, forKey: "aieyes.pet.hideInFullscreen")
        }
        defaults.set(false, forKey: "aieyes.pet.enabled")
        defaults.set(1.0, forKey: "aieyes.pet.scale")
        defaults.set("{100000, 100000}", forKey: "aieyes.pet.position")
        var opens = 0
        let model = AppModel(autostart: false)
        let fixture = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: fixture) }
        let process = Process(), output = Pipe()
        process.executableURL = URL(fileURLWithPath: FileManager.default.currentDirectoryPath + "/target/debug/aieyes-core")
        process.arguments = ["--data-dir", fixture.path, "--call", "pets.current"]
        process.standardOutput = output; process.standardError = FileHandle.nullDevice
        try process.run(); let data = output.fileHandleForReading.readDataToEndOfFile(); process.waitUntilExit()
        model.importedPet = try JSONDecoder().decode(PetSelection.self, from: data).pet
        precondition(model.importedPet != nil)
        checkpoint("Starting production SwiftUI pet window integration")
        var updateChecks = 0
        let controller = PetWindowController(model: model, checkUpdates: { updateChecks += 1 }) { _, toggles in precondition(!toggles); opens += 1 }
        withExtendedLifetime(controller) {
            guard let panel = NSApplication.shared.windows.first(where: { $0.title == "Aieyes 宠物" }) else { fatalError("missing pet panel") }
            precondition(!panel.isVisible && !panel.canBecomeKey && !panel.isOpaque)
            precondition(panel.frame.width == 144 && panel.frame.height >= 143 + 14, "The status label needs a readable line below the sprite")
            precondition(NSScreen.screens.isEmpty || NSScreen.screens.contains { $0.visibleFrame.contains(panel.frame) }, "The pet must be inside a display's work area")
            defaults.set(true, forKey: "aieyes.pet.enabled")
            NotificationCenter.default.post(name: UserDefaults.didChangeNotification, object: defaults)
            precondition(panel.isVisible)
            func hasBackdropLayer(_ layer: CALayer) -> Bool {
                let name = String(describing: type(of: layer))
                if name.contains("Backdrop") || name.contains("Chameleon") { return true }
                return (layer.sublayers ?? []).contains(where: hasBackdropLayer)
            }
            pump(0.1)
            if let rootLayer = panel.contentView?.superview?.layer {
                precondition(!hasBackdropLayer(rootLayer), "Animated transparent pet panel must not host CABackdropLayer/CAChameleonLayer")
            }
            let sample = LiveSessionState()
            var dual = model.importedPet!
            dual.dragAnimation = .idle
            dual.alternateDragAnimation = .unknown
            sample.asset = dual
            sample.beginPetDrag(alternate: true)
            sample.beginPetDrag(alternate: false)
            precondition(sample.spriteState == .unknown)
            sample.endPetDrag()
            sample.beginPetDrag(alternate: false)
            sample.pet = .unknown
            precondition(sample.spriteState == .idle)
            sample.endPetDrag()
            precondition(sample.spriteState == .unknown)
            dual.alternateDragAnimation = nil
            sample.asset = dual
            sample.beginPetDrag(alternate: true)
            precondition(sample.spriteState == .idle)
            sample.endPetDrag()
            var work = PetState.idle
            work.behavior = "running"; work.row = 1
            var entry = work
            entry.behavior = "workEntry"; entry.row = 12; entry.frames = 2; entry.frameDurationsMs = [55, 95]
            var exit = entry
            exit.behavior = "workExit"; exit.row = 13
            dual.workEntryAnimation = entry; dual.workExitAnimation = exit
            dual.alternateDragAnimation = .unknown
            sample.asset = dual
            sample.pet = .idle
            sample.pet = work
            if !Motion.reduced {
                precondition(sample.spriteState == entry)
                work.label = "refreshed"
                sample.pet = work
                precondition(sample.spriteState == entry)
                waitUntil("Work entry must finish") { sample.spriteState == work }
                sample.beginPetDrag(alternate: true)
                precondition(sample.spriteState == .unknown)
                sample.endPetDrag()
                precondition(sample.spriteState == work)
                sample.pet = .idle
                precondition(sample.spriteState == exit)
                waitUntil("Work exit must finish") { sample.spriteState == .idle }
                sample.pet = work
                sample.pet = .unknown
                sample.pet = work
                precondition(sample.spriteState == work)
                pump(0.2)
                precondition(sample.spriteState == work)
                var draws = 0
                sample.chooseSkill = { choices in
                    precondition(choices.count == 3)
                    draws += 1
                    return draws <= 2 ? 2 : 0
                }
                work.extraRows = [PetAnimationRow(row: 2, frames: 2), PetAnimationRow(row: 9, frames: 2, frameDurationsMs: [100, 100])]
                sample.pet = work
                precondition(sample.spriteState.row == 9 && sample.spriteState.resolvedExtraRows.isEmpty)
                work.label = "same activity"
                sample.pet = work
                precondition(draws == 1)
                waitUntil("Repeated skill must be allowed") { draws >= 2 }
                precondition(sample.spriteState.row == 9)
                waitUntil("Primary skill remains selectable") { draws >= 3 }
                precondition(sample.spriteState.row == 1)
                sample.pet = .idle
                precondition(sample.spriteState == exit)
                waitUntil("Work exit must return to idle") { sample.spriteState == .idle }
                precondition(draws == 3)
                checkpoint("Independent random skills, repeats, refresh, drag, exit and interruption passed")
            }
            let original = model.live.asset
            var wide = model.importedPet!
            wide.anchorWidth = wide.cellWidth / 2
            wide.anchorX = 0
            model.live.asset = wide
            @MainActor func overlay() -> NSWindow? {
                panel.childWindows?.first { $0.isVisible && $0.contentView?.subviews.first is PetLayerImage }
            }
            @MainActor func animating() -> Bool {
                overlay()?.contentView?.subviews.first?.layer?.animation(forKey: "pet.frames") != nil
            }
            waitUntil("Wide asset must appear without a click") { overlay() != nil }
            if !Motion.reduced {
                waitUntil("Wide playback must start without input") { animating() }
                model.live.suspended = true
                waitUntil("Suspension must stop the wide clock") { !animating() }
                model.live.suspended = false
                waitUntil("Resume must restart the wide clock without input") { animating() }
            }
            for scale in [1.5, 1.0] {
                defaults.set(scale, forKey: "aieyes.pet.scale")
                NotificationCenter.default.post(name: UserDefaults.didChangeNotification, object: defaults)
                pump(0.1)
                let body = NSRect(x: panel.frame.minX + 6 * scale, y: panel.frame.maxY - 143 * scale,
                                  width: 132 * scale, height: 143 * scale)
                let expected = PetWideGeometry.frame(asset: wide, bodyScreenRect: body, flippedLeft: false)
                let actual = overlay()!.frame.insetBy(dx: 18, dy: 18)
                checkpoint("Wide geometry panel=\(panel.frame), expected=\(expected), actual=\(actual), scale=\(scale)")
                precondition(abs(actual.minX - expected.minX) <= 1 && abs(actual.maxY - expected.maxY) <= 1)
            }
            var narrow = wide
            narrow.anchorWidth = nil
            narrow.anchorHeight = nil
            model.live.asset = narrow
            waitUntil("Leaving a wide asset must remove its overlay without input") { overlay() == nil }
            model.live.asset = original
            checkpoint("Wide asset switching, scaling and suspension passed")
            var settled = false
            _ = PetWindowController.settle(panel, preferredPoint: panel.frame.origin) { settled = true }
            waitUntil("PetWindowController.settle must invoke its completion handler", condition: { settled })
            panel.level = .normal
            NSWorkspace.shared.notificationCenter.post(name: NSWorkspace.didActivateApplicationNotification, object: nil)
            precondition(panel.level == .floating && panel.isVisible, "Application switches restore pet ordering synchronously")
            let popover = PanelPopover()
            popover.behavior = .applicationDefined
            popover.animates = false
            popover.contentViewController = PanelContainer(model: model)
            (popover.contentViewController as? PanelContainer)?.prepare(size: NSSize(width: 450, height: 540))
            popover.show(relativeTo: panel.contentView!.bounds, of: panel.contentView!, preferredEdge: .minY)
            pump(0.1)
            let overlay = popover.contentViewController!.view.window!
            precondition(overlay.level == .statusBar && !overlay.hidesOnDeactivate, "Pet-anchored panel remains above applications")
            precondition(overlay.collectionBehavior.contains(.canJoinAllSpaces))
            popover.performClose(nil)
            precondition(panel.contentView?.accessibilityPerformPress() == true && opens == 1)
            let event = NSEvent.mouseEvent(with: .rightMouseDown, location: NSPoint(x: 30, y: 30), modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: panel.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 0)!
            let menu = panel.contentView!.menu(for: event)!
            menu.update()
            precondition(!menu.autoenablesItems && menu.items.map(\.title) == ["打开悬浮面板", "打开主窗口", "设置…", "桌宠设置", "", "检查更新", "隐藏桌宠", "", "退出 Aieyes"] && menu.items.filter { !$0.isSeparatorItem }.allSatisfy(\.isEnabled))
            precondition(menu.items.last?.target === NSApp && menu.items.last?.action == #selector(NSApplication.terminate(_:)))
            menu.performActionForItem(at: 0); menu.performActionForItem(at: 0)
            precondition(opens == 3, "The context menu always requests opening, never toggling")
            var mainPage: String?
            model.showDetailPage = { mainPage = $0 }
            menu.performActionForItem(at: 1)
            precondition(mainPage == "agent")
            menu.performActionForItem(at: 2)
            precondition(model.settingsTab == "general", "The generic Settings action opens preferences")
            menu.performActionForItem(at: 3)
            precondition(model.settingsTab == "pets")
            menu.performActionForItem(at: 5)
            precondition(updateChecks == 1, "The native context menu invokes the update callback")
            menu.performActionForItem(at: 6)
            precondition(!defaults.bool(forKey: "aieyes.pet.enabled"))
            NotificationCenter.default.post(name: UserDefaults.didChangeNotification, object: defaults)
            precondition(!panel.isVisible)
            for scale in [0.5, 1.0, 1.25, 1.5, 2.0] {
                defaults.set(scale, forKey: "aieyes.pet.scale")
                NotificationCenter.default.post(name: UserDefaults.didChangeNotification, object: defaults)
                precondition(panel.frame.width == 144 * scale && panel.frame.height - 143 * scale >= 13, "The label keeps readable height even at 50% scale")
                precondition(NSScreen.screens.isEmpty || NSScreen.screens.contains { $0.visibleFrame.contains(panel.frame) }, "Scaled pets must remain inside their display's work area")
            }
            var pet = PetState.idle; pet.label = "等待1 · 工作2\n思考1"
            model.live.pet = pet
            precondition(panel.frame.height > 143 * 2 + 40, "Two status lines must expand the window")
            precondition(PetAppearance.scale(.nan) == 1 && PetAppearance.scale(0) == 0.5 && PetAppearance.scale(5) == 2)
            defaults.set(1.0, forKey: "aieyes.pet.scale")
            NotificationCenter.default.post(name: UserDefaults.didChangeNotification, object: defaults)
            model.live.pet = .idle
            pump(0.05)
            let idleFrame = panel.frame
            precondition(idleFrame.width == 144, "Idle pet keeps compact 144pt width")
            var activeSession = LiveSession(id: "orbit-live-1", source: "codex", phase: .working, updatedAt: Date())
            activeSession.provider = "codex"
            model.live.sessions = [activeSession]
            waitUntil("Running session expands pet window for orbit badges", condition: { panel.frame.width == 232 })
            precondition(abs(panel.frame.height - (idleFrame.height + PetOrbitLayout.padTop)) < 1, "Orbit expansion adds only top padding")
            let contentView = panel.contentView!
            contentView.layoutSubtreeIfNeeded()
            let topSlot = PetOrbitLayout.slots(count: 1, scale: 1)[0]
            // hitTest receives points in superview (unflipped NSThemeFrame) coordinates.
            let slotInSuperview = NSPoint(x: topSlot.cx, y: contentView.bounds.height - topSlot.cy)
            let justOutsideInSuperview = NSPoint(x: topSlot.cx + PetOrbitLayout.hitRadius + 4, y: contentView.bounds.height - topSlot.cy)
            precondition(contentView.hitTest(slotInSuperview) === contentView, "Clicking the top orbit circle center must hit PetHost in superview coordinates")
            precondition(contentView.hitTest(justOutsideInSuperview) == nil, "Transparent pixels right outside the orbit circle must pass through")
            model.live.sessions = []
            waitUntil("Ending sessions shrinks pet window back to compact width", condition: { panel.frame.width == 144 })
            checkpoint("Pet orbit dynamic canvas expansion, exact hitTest alignment, and shrink passed")
            defaults.set(true, forKey: "aieyes.pet.enabled")
            NotificationCenter.default.post(name: UserDefaults.didChangeNotification, object: defaults)
            RunLoop.main.run(until: Date().addingTimeInterval(0.15))
            if let screen = panel.screen ?? NSScreen.screens.first {
                defaults.set(true, forKey: "aieyes.pet.hideInFullscreen")
                NotificationCenter.default.post(name: UserDefaults.didChangeNotification, object: defaults)
                let cover = NSWindow(contentRect:screen.frame,styleMask:[.borderless],backing:.buffered,defer:false)
                cover.isReleasedWhenClosed = false
                cover.level = .normal
                cover.orderFrontRegardless()
                waitUntil("A fullscreen surface on the pet's display must hide it", condition:{ !panel.isVisible })
                cover.orderOut(nil)
                waitUntil("Leaving fullscreen restores the pet", condition:{ panel.isVisible })
                cover.orderFrontRegardless()
                waitUntil("Reentering fullscreen hides the pet", condition:{ !panel.isVisible })
                defaults.set(false, forKey:"aieyes.pet.enabled")
                NotificationCenter.default.post(name:UserDefaults.didChangeNotification,object:defaults)
                cover.close()
                pump(1.2)
                precondition(!panel.isVisible, "Leaving fullscreen must not undo a manual disable")
                defaults.set(true, forKey:"aieyes.pet.enabled")
                NotificationCenter.default.post(name:UserDefaults.didChangeNotification,object:defaults)
                waitUntil("Reenabling the pet restores it",condition:{panel.isVisible})
                checkpoint("Pet fullscreen hide/restore and manual disable precedence passed")
            }
            checkpoint("Pet window visibility, actions and scaled geometry passed; capturing sprite previews")
            let directory = URL(fileURLWithPath: FileManager.default.currentDirectoryPath + "/.local/pets/native")
            try! FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            for scale in [0.5, 1.0, 1.25, 1.5, 2.0] {
                defaults.set(scale, forKey: "aieyes.pet.scale")
                NotificationCenter.default.post(name: UserDefaults.didChangeNotification, object: defaults)
                for row in 0..<9 {
                    model.petState = PetState(behavior: "fixture", label: "动作 \(row + 1)", row: row, frames: 1, frameMs: 100, key: "fixture-\(row)")
                    RunLoop.main.run(until: Date().addingTimeInterval(0.15))
                    let view = panel.contentView!
                    view.layoutSubtreeIfNeeded(); view.displayIfNeeded()
                    precondition(panel.frame.width == 144 * scale && panel.frame.height - 143 * scale >= 13)
                    precondition(view.bounds.size == panel.frame.size, "The click surface must follow the controller's scaled geometry")
                    let bitmap = view.bitmapImageRepForCachingDisplay(in: view.bounds)!
                    view.cacheDisplay(in: view.bounds, to: bitmap)
                    for dark in [false, true] {
                        let context = CGContext(data: nil, width: bitmap.pixelsWide, height: bitmap.pixelsHigh, bitsPerComponent: 8, bytesPerRow: bitmap.pixelsWide * 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
                        let bounds = CGRect(x: 0, y: 0, width: bitmap.pixelsWide, height: bitmap.pixelsHigh)
                        context.setFillColor(CGColor(gray: dark ? 0.08 : 1, alpha: 1)); context.fill(bounds)
                        context.draw(bitmap.cgImage!, in: bounds)
                        let encoded = NSBitmapImageRep(cgImage: context.makeImage()!).representation(using: .png, properties: [:])!
                        try! encoded.write(to: directory.appendingPathComponent("\(scale)-row\(row)-\(dark ? "dark" : "light").png"))
                    }
                }
            }
        }
        print("Pet native window defaults, visibility, geometry, accessibility activation passed")
        print("Pet shared variable frame timing, persistent state, logical snapping and reduced motion passed")
    }
}
