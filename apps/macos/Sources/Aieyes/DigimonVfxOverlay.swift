import AppKit
import CoreGraphics
import Foundation

/// Click-through 60fps cel-shaded VFX overlay for Digimon ranged & sustained skills.
/// Stays completely hidden with zero timer activity when idle, reduced-motion, hidden, or disabled.
private final class DigimonVfxPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

private enum DigimonVfxAtlas {
    private final class Cells {
        let images: [CGImage]
        init(_ images: [CGImage]) { self.images = images }
    }
    private static let cache: NSCache<NSString, Cells> = {
        let c = NSCache<NSString, Cells>()
        c.countLimit = 4
        return c
    }()
    private static let queue = DispatchQueue(label: "app.aieyes.digimon.vfx", qos: .utility)

    static func cached(path: String) -> [CGImage]? {
        cache.object(forKey: path as NSString)?.images
    }

    static func load(path: String, completion: @escaping @Sendable ([CGImage]) -> Void) {
        if let existing = cached(path: path) {
            completion(existing)
            return
        }
        queue.async {
            guard let image = NSImage(contentsOfFile: path),
                  let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil),
                  cg.width >= 64, cg.height >= 64 else {
                completion([])
                return
            }
            let cols = 4, rows = 4
            let cw = cg.width / cols
            let ch = cg.height / rows
            var cells: [CGImage] = []
            cells.reserveCapacity(cols * rows)
            for row in 0..<rows {
                for col in 0..<cols {
                    if let cropped = cg.cropping(to: CGRect(x: col * cw, y: row * ch, width: cw, height: ch)) {
                        cells.append(cropped)
                    }
                }
            }
            if cells.count == cols * rows {
                cache.setObject(Cells(cells), forKey: path as NSString)
                completion(cells)
            } else {
                completion([])
            }
        }
    }
}

enum DigimonVfxDirection {
    /// Automatically flips Digimon to face left when docked near the right edge of the monitor
    /// so ranged attacks fly inward across open desktop space instead of clipping off-screen.
    static func shouldFlipLeft(
        digimonEnabled: Bool,
        petFrame: NSRect,
        screenVisibleFrame: NSRect,
        maxReach: CGFloat,
        scale: CGFloat
    ) -> Bool {
        guard digimonEnabled else { return false }
        let spaceRight = max(0, screenVisibleFrame.maxX - petFrame.maxX)
        let spaceLeft = max(0, petFrame.minX - screenVisibleFrame.minX)
        let needed = max(180 * scale, min(max(maxReach, 220) * scale, 260 * scale))
        return spaceRight < needed && spaceLeft > spaceRight + 32 * scale
    }
}

private enum VfxDrawCmd {
    case glow(x: CGFloat, y: CGFloat, radius: CGFloat, color: NSColor, alpha: CGFloat)
    case tether(x0: CGFloat, y0: CGFloat, cx: CGFloat, cy: CGFloat, x1: CGFloat, y1: CGFloat, thickness: CGFloat, alpha: CGFloat)
    case sprite(cell: Int, x: CGFloat, y: CGFloat, w: CGFloat, h: CGFloat, alpha: CGFloat, rotation: CGFloat, flipX: Bool)
}

private struct VfxBurst {
    let spec: DigimonVfxSpec
    let startedAt: CFTimeInterval
    let spawnAnchorScreen: NSPoint
    let dir: CGFloat
    let scale: CGFloat
    let seed: UInt64

    var durationSec: CFTimeInterval { max(0.2, spec.durationMs / 1000.0) }
}

private final class DigimonVfxCanvasView: NSView {
    var cells: [CGImage] = []
    var commands: [VfxDrawCmd] = []

    override var isFlipped: Bool { true }
    override var isOpaque: Bool { false }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func draw(_ dirtyRect: NSRect) {
        guard let ctx = NSGraphicsContext.current?.cgContext, !commands.isEmpty else { return }
        ctx.interpolationQuality = .high
        for cmd in commands {
            switch cmd {
            case let .glow(x, y, radius, color, alpha):
                guard alpha > 0.01, radius > 1 else { continue }
                let colors = [
                    color.withAlphaComponent(alpha).cgColor,
                    color.withAlphaComponent(alpha * 0.32).cgColor,
                    color.withAlphaComponent(0).cgColor,
                ] as CFArray
                if let gradient = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors, locations: [0, 0.45, 1]) {
                    ctx.saveGState()
                    ctx.drawRadialGradient(
                        gradient,
                        startCenter: CGPoint(x: x, y: y),
                        startRadius: 0,
                        endCenter: CGPoint(x: x, y: y),
                        endRadius: radius,
                        options: []
                    )
                    ctx.restoreGState()
                }

            case let .tether(x0, y0, cx, cy, x1, y1, thickness, alpha):
                guard alpha > 0.01 else { continue }
                let dx = x1 - x0
                let dy = y1 - y0
                let len = hypot(dx, dy)
                guard len > 2 else { continue }
                ctx.saveGState()
                ctx.setAlpha(alpha)
                ctx.setLineCap(.round)
                // Bold dark anime ink casing
                ctx.setStrokeColor(NSColor(calibratedRed: 0.11, green: 0.10, blue: 0.09, alpha: 1).cgColor)
                ctx.setLineWidth(thickness * 1.9)
                ctx.move(to: CGPoint(x: x0, y: y0))
                ctx.addQuadCurve(to: CGPoint(x: x1, y: y1), control: CGPoint(x: cx, y: cy))
                ctx.strokePath()
                // Brushed steel cable core
                ctx.setStrokeColor(NSColor(calibratedRed: 0.78, green: 0.83, blue: 0.89, alpha: 1).cgColor)
                ctx.setLineWidth(thickness * 0.95)
                ctx.move(to: CGPoint(x: x0, y: y0))
                ctx.addQuadCurve(to: CGPoint(x: x1, y: y1), control: CGPoint(x: cx, y: cy))
                ctx.strokePath()
                // Segmented mechanical cable ridges
                let dash: [CGFloat] = [max(3, thickness * 1.1), max(4, thickness * 1.4)]
                ctx.setLineDash(phase: 0, lengths: dash)
                ctx.setStrokeColor(NSColor(calibratedRed: 0.28, green: 0.34, blue: 0.42, alpha: 0.85).cgColor)
                ctx.setLineWidth(thickness * 0.9)
                ctx.move(to: CGPoint(x: x0, y: y0))
                ctx.addQuadCurve(to: CGPoint(x: x1, y: y1), control: CGPoint(x: cx, y: cy))
                ctx.strokePath()
                ctx.restoreGState()

            case let .sprite(cell, x, y, w, h, alpha, rotation, flipX):
                guard alpha > 0.01, w > 1, h > 1, cells.indices.contains(cell) else { continue }
                let image = cells[cell]
                ctx.saveGState()
                ctx.setAlpha(min(1, max(0, alpha)))
                ctx.translateBy(x: x, y: y)
                if rotation != 0 { ctx.rotate(by: rotation) }
                // Flip vertically so CGImage draws right-side-up inside our flipped NSView
                ctx.scaleBy(x: flipX ? -1 : 1, y: -1)
                ctx.draw(image, in: CGRect(x: -w / 2, y: -h / 2, width: w, height: h))
                ctx.restoreGState()
            }
        }
    }
}

@MainActor
final class DigimonVfxController {
    private var panel: NSPanel?
    private let canvas = DigimonVfxCanvasView(frame: .zero)
    private var timer: Timer?
    private var timerInterval: TimeInterval = 0
    private var atlasPath = ""
    private var cells: [CGImage] = []
    private var bursts: [VfxBurst] = []
    private var lastAnimationID = ""
    private var lastFiredKey = ""
    private var burstCounter: UInt64 = 1

    private var active = false
    private var petState = PetState.idle
    private var scale: CGFloat = 1
    private var flippedLeft = false
    private var spriteScreenRect = NSRect.zero
    private var screenFrame = NSRect.zero
    private weak var petWindow: NSWindow?
    private var spriteRectProvider: (() -> NSRect)?
    private var epochProvider: (() -> CFTimeInterval)?

    func stop() {
        timer?.invalidate()
        timer = nil
        timerInterval = 0
        bursts.removeAll()
        canvas.commands = []
        panel?.orderOut(nil)
    }

    func update(
        enabled: Bool,
        vfxSpritePath: String?,
        state: PetState,
        scale: Double,
        flippedLeft: Bool,
        spriteRectProvider: @escaping () -> NSRect,
        screenFrame: NSRect,
        petWindow: NSWindow,
        epochProvider: @escaping () -> CFTimeInterval
    ) {
        self.petWindow = petWindow
        self.scale = CGFloat(PetAppearance.scale(scale))
        self.flippedLeft = flippedLeft
        self.spriteRectProvider = spriteRectProvider
        self.spriteScreenRect = spriteRectProvider()
        self.screenFrame = screenFrame
        self.epochProvider = epochProvider

        let hasSpec = state.vfx != nil || state.altVfx != nil
        let shouldRun = enabled && !Motion.reduced && (hasSpec || !bursts.isEmpty)
        self.active = enabled && !Motion.reduced

        if let path = vfxSpritePath, !path.isEmpty, path != atlasPath {
            atlasPath = path
            if let cached = DigimonVfxAtlas.cached(path: path) {
                cells = cached
                canvas.cells = cached
            } else {
                DigimonVfxAtlas.load(path: path) { [weak self] loaded in
                    DispatchQueue.main.async {
                        guard let self, self.atlasPath == path else { return }
                        self.cells = loaded
                        self.canvas.cells = loaded
                    }
                }
            }
        }

        let animID = state.animationIdentity + "|\(state.vfx?.kind ?? "")|\(state.altVfx?.kind ?? "")"
        if animID != lastAnimationID {
            lastAnimationID = animID
            lastFiredKey = ""
        }
        self.petState = state

        if !shouldRun {
            stop()
            return
        }

        if !bursts.isEmpty {
            ensureBurstTimer()
        } else {
            scheduleNextTriggerCheck()
        }
    }

    private func ensureBurstTimer() {
        let wanted: TimeInterval = 1.0 / 30.0
        if timer != nil && abs(timerInterval - wanted) < 0.002 { return }
        timer?.invalidate()
        timerInterval = wanted
        let t = Timer(timeInterval: wanted, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.tick() }
        }
        t.tolerance = 0.004
        RunLoop.main.add(t, forMode: .common)
        timer = t
    }

    private func delayUntilNextTrigger(now: CFTimeInterval) -> TimeInterval {
        let primary = petState.primaryDurations
        guard !primary.isEmpty else { return 0.25 }
        let epoch = epochProvider?() ?? now
        let elapsedMs = max(0.0, (now - epoch) * 1000.0)
        let extras = petState.resolvedExtraRows
        var segments: [(durations: [Int], vfx: DigimonVfxSpec?)] = [(primary, petState.vfx)]
        for (idx, row) in extras.enumerated() {
            let durs = row.frameDurationsMs ?? Array(repeating: max(1, Int(petState.frameMs)), count: max(1, row.frames))
            segments.append((durs, idx == 0 ? petState.altVfx : nil))
        }
        let totalMs = Double(segments.reduce(0) { $0 + $1.durations.reduce(0, +) })
        guard totalMs > 0 else { return 0.25 }
        let pos = elapsedMs.truncatingRemainder(dividingBy: totalMs)
        var bestDelayMs = totalMs
        var offsetMs = 0.0
        for seg in segments {
            let segTotal = Double(seg.durations.reduce(0, +))
            if let spec = seg.vfx {
                let triggerFrame = min(max(0, spec.triggerFrame), max(0, seg.durations.count - 1))
                let triggerOffset = offsetMs + Double(seg.durations.prefix(triggerFrame).reduce(0, +))
                var delta = triggerOffset - pos
                if delta <= 0 { delta += totalMs }
                if delta < bestDelayMs { bestDelayMs = delta }
            }
            offsetMs += segTotal
        }
        return min(0.5, max(0.03, bestDelayMs / 1000.0))
    }

    private func scheduleNextTriggerCheck() {
        timer?.invalidate()
        timerInterval = 0
        let delay = delayUntilNextTrigger(now: CACurrentMediaTime())
        let t = Timer(timeInterval: delay, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated { self?.tick() }
        }
        t.tolerance = min(0.05, delay * 0.15)
        RunLoop.main.add(t, forMode: .common)
        timer = t
    }

    private func anchorScreen(for spec: DigimonVfxSpec, flipped: Bool) -> NSPoint {
        let ox = flipped ? (1.0 - spec.originX) : spec.originX
        let x = spriteScreenRect.minX + spriteScreenRect.width * ox
        // spriteScreenRect is AppKit bottom-left; originY is 0=top, 1=bottom
        let y = spriteScreenRect.maxY - spriteScreenRect.height * spec.originY
        return NSPoint(x: x, y: y)
    }

    private func tick() {
        let now = CACurrentMediaTime()
        if let rect = spriteRectProvider?() {
            spriteScreenRect = rect
        }

        if active, !cells.isEmpty, petState.vfx != nil || petState.altVfx != nil {
            let epoch = epochProvider?() ?? now
            let elapsed = max(0, now - epoch)
            let cursor = petState.animationCursor(elapsed: elapsed)
            let activeSpec = cursor.isAlt ? petState.altVfx : petState.vfx
            if let spec = activeSpec, cursor.frameInRow >= spec.triggerFrame {
                let fireKey = "\(lastAnimationID)#\(cursor.cycle)#\(cursor.isAlt ? 1 : 0)"
                if fireKey != lastFiredKey {
                    lastFiredKey = fireKey
                    let dir: CGFloat = flippedLeft ? -1 : 1
                    let anchor = anchorScreen(for: spec, flipped: flippedLeft)
                    burstCounter &+= 1
                    bursts.append(
                        VfxBurst(
                            spec: spec,
                            startedAt: now,
                            spawnAnchorScreen: anchor,
                            dir: dir,
                            scale: scale,
                            seed: burstCounter
                        )
                    )
                    if bursts.count > 4 { bursts.removeFirst(bursts.count - 4) }
                }
            }
        }

        bursts.removeAll { now - $0.startedAt >= $0.durationSec }

        guard !bursts.isEmpty, !cells.isEmpty else {
            canvas.commands = []
            panel?.orderOut(nil)
            if active && (petState.vfx != nil || petState.altVfx != nil) {
                scheduleNextTriggerCheck()
            } else {
                stop()
            }
            return
        }

        ensureBurstTimer()
        let overlayFrame = computeCorridorFrame()
        guard overlayFrame.width > 8, overlayFrame.height > 8 else {
            panel?.orderOut(nil)
            return
        }
        let targetPanel = ensurePanel(frame: overlayFrame)
        if targetPanel.frame != overlayFrame {
            targetPanel.setFrame(overlayFrame, display: false)
            canvas.frame = NSRect(origin: .zero, size: overlayFrame.size)
        }

        var commands: [VfxDrawCmd] = []
        commands.reserveCapacity(48)
        for burst in bursts {
            let liveAnchor = (burst.spec.kind == "tether_claw" || burst.spec.kind == "flame_stream")
                ? anchorScreen(for: burst.spec, flipped: burst.dir < 0)
                : burst.spawnAnchorScreen
            let localX = liveAnchor.x - overlayFrame.minX
            // Convert AppKit bottom-left screen Y to flipped overlay top-left Y
            let localY = overlayFrame.maxY - liveAnchor.y
            appendBurstCommands(burst, now: now, ox: localX, oy: localY, into: &commands)
        }
        canvas.commands = commands
        canvas.needsDisplay = true

        if !targetPanel.isVisible {
            if let petWindow, petWindow.isVisible {
                targetPanel.order(.above, relativeTo: petWindow.windowNumber)
            } else {
                targetPanel.orderFrontRegardless()
            }
        }
    }

    private func computeCorridorFrame() -> NSRect {
        let maxReachSpec = bursts.map { CGFloat($0.spec.reach) * $0.scale }.max()
            ?? max(CGFloat(petState.vfx?.reach ?? 0), CGFloat(petState.altVfx?.reach ?? 0)) * scale
        let reachPad = maxReachSpec + 150 * scale
        let backPad = 85 * scale
        let vertTop = 140 * scale
        let vertBottom = 135 * scale

        let raw: NSRect
        if flippedLeft {
            raw = NSRect(
                x: spriteScreenRect.minX - reachPad,
                y: spriteScreenRect.minY - vertBottom,
                width: spriteScreenRect.width + reachPad + backPad,
                height: spriteScreenRect.height + vertTop + vertBottom
            )
        } else {
            raw = NSRect(
                x: spriteScreenRect.minX - backPad,
                y: spriteScreenRect.minY - vertBottom,
                width: spriteScreenRect.width + reachPad + backPad,
                height: spriteScreenRect.height + vertTop + vertBottom
            )
        }
        let clipped = screenFrame.isEmpty ? raw : raw.intersection(screenFrame)
        return clipped.isNull ? raw : clipped.integral
    }

    private func ensurePanel(frame: NSRect) -> NSPanel {
        if let existing = panel { return existing }
        let created = DigimonVfxPanel(
            contentRect: frame,
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        created.isOpaque = false
        created.backgroundColor = .clear
        created.hasShadow = false
        created.ignoresMouseEvents = true
        created.level = .floating
        created.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
        created.hidesOnDeactivate = false
        canvas.frame = NSRect(origin: .zero, size: frame.size)
        canvas.cells = cells
        created.contentView = canvas
        panel = created
        return created
    }

    // MARK: - 6 Anime VFX Archetypes

    private func appendBurstCommands(
        _ burst: VfxBurst,
        now: CFTimeInterval,
        ox: CGFloat,
        oy: CGFloat,
        into out: inout [VfxDrawCmd]
    ) {
        let elapsed = max(0, now - burst.startedAt)
        let p = min(1, max(0, CGFloat(elapsed / burst.durationSec)))
        let s = burst.scale
        let sc = s * CGFloat(burst.spec.scale)
        let reach = CGFloat(burst.spec.reach) * s
        let dir = burst.dir
        let flip = dir < 0

        switch burst.spec.kind {
        case "missile_salvo":
            // Two staggered organic shark missiles with smoke trails and 4-frame anime explosions
            let launches: [(delay: CGFloat, dy: CGFloat, arc: CGFloat, reachMul: CGFloat)] = [
                (0.00, -10 * s, -18 * s, 1.00),
                (0.11,  12 * s,  15 * s, 0.90),
            ]
            for (idx, item) in launches.enumerated() {
                let localT = (p - item.delay) / (1.0 - item.delay)
                guard localT > 0 else { continue }
                let mReach = reach * item.reachMul
                let flightEnd: CGFloat = 0.62

                // Chest-hatch launch flash
                if localT < 0.14 {
                    let f = 1 - localT / 0.14
                    out.append(.sprite(cell: 8, x: ox + dir * 10 * s, y: oy + item.dy, w: 46 * sc * (0.7 + 0.5 * f), h: 46 * sc * (0.7 + 0.5 * f), alpha: f * 0.9, rotation: 0, flipX: flip))
                }

                if localT < flightEnd {
                    let u = localT / flightEnd
                    let accel = 0.18 * u + 0.82 * u * u
                    let mx = ox + dir * mReach * accel
                    let my = oy + item.dy + item.arc * sin(u * .pi)
                    // Pitch follows curve slope
                    let slopeY = item.arc * .pi * cos(u * .pi)
                    let slopeX = max(1, mReach * (0.18 + 1.64 * u))
                    let pitch = atan2(slopeY, slopeX) * dir

                    // Billowing rocket exhaust smoke puffs
                    for k in 1...4 {
                        let tu = u - CGFloat(k) * 0.095
                        guard tu > 0 else { continue }
                        let tAccel = 0.18 * tu + 0.82 * tu * tu
                        let sx = ox + dir * (mReach * tAccel - 20 * sc)
                        let sy = oy + item.dy + item.arc * sin(tu * .pi) - CGFloat(k) * 1.8 * s
                        let puffSize = (18 + CGFloat(k) * 6) * sc
                        let puffAlpha = max(0, (1 - CGFloat(k) * 0.2) * (1 - u * 0.15) * 0.74)
                        out.append(.sprite(cell: 12, x: sx, y: sy, w: puffSize, h: puffSize, alpha: puffAlpha, rotation: CGFloat(k) * 0.4, flipX: false))
                    }
                    // Jet embers behind tail
                    out.append(.sprite(cell: 14, x: mx - dir * 28 * sc, y: my, w: 30 * sc, h: 26 * sc, alpha: 0.88, rotation: 0, flipX: flip))
                    // Compact sleek shark missile (slightly larger than original!)
                    out.append(.sprite(cell: 0, x: mx, y: my, w: 82 * sc, h: 82 * sc, alpha: 1.0, rotation: pitch, flipX: flip))
                } else {
                    let e = (localT - flightEnd) / (1 - flightEnd)
                    let ex = ox + dir * mReach
                    let ey = oy + item.dy
                    let ringSize = (36 + 76 * e) * sc
                    out.append(.glow(x: ex, y: ey, radius: (42 + 28 * e) * sc, color: NSColor(calibratedRed: 1.0, green: 0.45, blue: 0.1, alpha: 1), alpha: (1 - e) * 0.38))
                    if e < 0.70 {
                        out.append(.sprite(cell: 15, x: ex, y: ey, w: ringSize, h: ringSize, alpha: (1 - e / 0.70) * 0.88, rotation: CGFloat(idx) * 0.7, flipX: false))
                    }
                    let expCell: Int = e < 0.18 ? 8 : e < 0.44 ? 9 : e < 0.74 ? 10 : 11
                    let expSize = (82 + 28 * sin(min(1, e * 1.2) * .pi * 0.5)) * sc
                    let expAlpha = e < 0.78 ? 1.0 : (1 - (e - 0.78) / 0.22)
                    out.append(.sprite(cell: expCell, x: ex, y: ey, w: expSize, h: expSize, alpha: expAlpha, rotation: 0, flipX: false))
                    if e > 0.35 {
                        let se = (e - 0.35) / 0.65
                        out.append(.sprite(cell: 12, x: ex - dir * 16 * sc * se, y: ey - 20 * sc * se, w: 42 * sc * (0.8 + 0.4 * se), h: 42 * sc * (0.8 + 0.4 * se), alpha: (1 - se) * 0.65, rotation: se, flipX: false))
                    }
                }
            }

        case "flame_stream":
            // Sustained roaring anime flamethrower torrent (Mega Flame / Giga Storm)
            let extend = min(1, p / 0.16)
            let tailCut: CGFloat = p > 0.76 ? (p - 0.76) / 0.24 : 0
            let fade: CGFloat = p > 0.80 ? (1 - (p - 0.80) / 0.20) : 1.0
            let activeLen = reach * extend
            let timeSec = CGFloat(elapsed)

            // Warm muzzle glow
            if tailCut < 0.7 {
                out.append(.glow(x: ox + dir * 22 * sc, y: oy, radius: 52 * sc, color: NSColor(calibratedRed: 1.0, green: 0.52, blue: 0.1, alpha: 1), alpha: (1 - tailCut) * 0.48))
                out.append(.sprite(cell: 8, x: ox + dir * 16 * sc, y: oy, w: 54 * sc * (0.85 + 0.2 * sin(timeSec * 28)), h: 54 * sc * (0.85 + 0.2 * sin(timeSec * 28)), alpha: (1 - tailCut) * 0.9, rotation: timeSec * 4, flipX: flip))
            }

            // 6 scrolling overlapping cel-shaded flame torrents alternating A (cell 4) & B (cell 5)
            let segCount = 6
            for i in 0..<segCount {
                let phase = (timeSec * 3.4 + CGFloat(i) / CGFloat(segCount)).truncatingRemainder(dividingBy: 1.0)
                guard phase <= extend, phase >= tailCut * 0.85 else { continue }
                let dist = activeLen * (0.10 + 0.90 * phase)
                let fx = ox + dir * dist
                let wobble = sin(timeSec * 18 + CGFloat(i) * 1.7) * (4 + 8 * phase) * s
                let fy = oy + wobble - phase * 6 * s
                let w = (100 + 66 * phase) * sc
                let h = (84 + 60 * phase) * sc
                let toggle = (Int(timeSec * 14) + i) % 2 == 0
                let segAlpha = min(1, (phase / 0.15)) * (1 - max(0, (phase - 0.75) / 0.25) * 0.45) * fade
                out.append(.sprite(cell: toggle ? 4 : 5, x: fx, y: fy, w: w, h: h, alpha: segAlpha, rotation: 0, flipX: flip))
            }

            // Tip billowing flame cloud + rising embers + smoke
            let tipX = ox + dir * (activeLen * 0.95)
            if extend > 0.35 && fade > 0.05 {
                let tipPulse = 0.88 + 0.16 * sin(timeSec * 20)
                out.append(.glow(x: tipX, y: oy - 4 * s, radius: 64 * sc * tipPulse, color: NSColor(calibratedRed: 1.0, green: 0.42, blue: 0.08, alpha: 1), alpha: fade * 0.38))
                out.append(.sprite(cell: 9, x: tipX, y: oy - 4 * s, w: 74 * sc * tipPulse, h: 74 * sc * tipPulse, alpha: fade * 0.78, rotation: timeSec * 1.5, flipX: flip))
            }
            for eIdx in 0..<4 {
                let ep = (timeSec * 2.1 + CGFloat(eIdx) * 0.25).truncatingRemainder(dividingBy: 1.0)
                let ex = ox + dir * activeLen * (0.2 + 0.85 * ep)
                let ey = oy + sin(CGFloat(eIdx) * 2.3 + ep * 8) * 26 * s - ep * 18 * s
                out.append(.sprite(cell: 14, x: ex, y: ey, w: 36 * sc, h: 32 * sc, alpha: (1 - ep) * fade * 0.92, rotation: ep * 2, flipX: flip))
            }
            if p > 0.45 {
                let sp = (p - 0.45) / 0.55
                out.append(.sprite(cell: 12, x: tipX + dir * 18 * s * sp, y: oy - 24 * s - 28 * s * sp, w: 58 * sc * (0.7 + 0.6 * sp), h: 58 * sc * (0.7 + 0.6 * sp), alpha: (1 - sp) * 0.62, rotation: 0, flipX: false))
            }

        case "fireball":
            let flightEnd: CGFloat = 0.64
            if p < 0.15 {
                let f = 1 - p / 0.15
                out.append(.sprite(cell: 8, x: ox + dir * 8 * s, y: oy, w: 38 * sc, h: 38 * sc, alpha: f * 0.9, rotation: 0, flipX: flip))
            }
            if p < flightEnd {
                let u = p / flightEnd
                let dist = reach * (1 - pow(1 - u, 1.75))
                let fx = ox + dir * dist
                let fy = oy - 14 * s * sin(u * .pi)
                for k in 1...3 {
                    let tu = u - CGFloat(k) * 0.11
                    guard tu > 0 else { continue }
                    let td = reach * (1 - pow(1 - tu, 1.75))
                    out.append(.sprite(cell: 12, x: ox + dir * (td - 18 * sc), y: oy - 14 * s * sin(tu * .pi) - CGFloat(k) * 3 * s, w: (20 + CGFloat(k) * 7) * sc, h: (20 + CGFloat(k) * 7) * sc, alpha: (1 - CGFloat(k) * 0.25) * 0.68, rotation: 0, flipX: false))
                }
                out.append(.glow(x: fx, y: fy, radius: 40 * sc, color: NSColor(calibratedRed: 1.0, green: 0.52, blue: 0.1, alpha: 1), alpha: 0.36))
                out.append(.sprite(cell: 14, x: fx - dir * 24 * sc, y: fy, w: 32 * sc, h: 28 * sc, alpha: 0.88, rotation: 0, flipX: flip))
                let pulse = 0.94 + 0.10 * sin(CGFloat(elapsed) * 30)
                out.append(.sprite(cell: 2, x: fx, y: fy, w: 78 * sc * pulse, h: 78 * sc * pulse, alpha: 1.0, rotation: 0, flipX: flip))
            } else {
                let e = (p - flightEnd) / (1 - flightEnd)
                let ex = ox + dir * reach
                if burst.spec.scale >= 1.25 {
                    out.append(.glow(x: ex, y: oy, radius: (64 + 42 * e) * sc, color: NSColor(calibratedRed: 1.0, green: 0.44, blue: 0.08, alpha: 1), alpha: (1 - e) * 0.45))
                    if e < 0.72 {
                        let ring = (52 + 122 * e) * sc
                        out.append(.sprite(cell: 15, x: ex, y: oy, w: ring, h: ring, alpha: (1 - e / 0.72) * 0.92, rotation: 0.3, flipX: false))
                    }
                }
                let expCell: Int = e < 0.20 ? 8 : e < 0.48 ? 9 : e < 0.76 ? 10 : 11
                let expAlpha = e < 0.76 ? 1.0 : (1 - (e - 0.76) / 0.24)
                out.append(.sprite(cell: expCell, x: ex, y: oy, w: 92 * sc * (0.85 + 0.35 * e), h: 92 * sc * (0.85 + 0.35 * e), alpha: expAlpha, rotation: 0, flipX: false))
            }

        case "tether_claw":
            // Airborne downward-diagonal Trident Arm with graceful curved anime steel wire tether
            let ext: CGFloat
            if p < 0.25 {
                let u = p / 0.25
                ext = 1 - pow(1 - u, 3)
            } else if p < 0.65 {
                ext = 1.0
            } else {
                let u = (p - 0.65) / 0.35
                let smooth = u < 0.5 ? 2 * u * u : 1 - pow(-2 * u + 2, 2) / 2
                ext = 1 - smooth
            }
            let vibrating = p >= 0.25 && p < 0.65
            let jitterY: CGFloat = vibrating ? sin(CGFloat(elapsed) * 64) * 2.2 * s : 0
            let clawDist = max(14 * s, reach * ext)
            let downSlope: CGFloat = 0.45
            let angle = atan2(downSlope, 1.0)
            let clawX = ox + dir * clawDist
            let clawY = oy + clawDist * downSlope + jitterY
            let cableEndX = clawX - dir * 22 * sc * cos(angle)
            let cableEndY = clawY - 22 * sc * sin(angle)
            let whip = (18 + 6 * sin(CGFloat(elapsed) * 18)) * s * ext
            let ctrlX = (ox + cableEndX) * 0.5 - dir * 6 * s * ext
            let ctrlY = (oy + cableEndY) * 0.5 + whip

            // Gracefully curved anime steel tether wire from flat armored forearm cut to flat claw back
            out.append(.tether(x0: ox, y0: oy, cx: ctrlX, cy: ctrlY, x1: cableEndX, y1: cableEndY, thickness: 3.0 * s, alpha: min(1, ext * 4.5)))

            // Compact launch ignition spark on the flat wrist cut
            if p < 0.18 {
                let f = 1 - p / 0.18
                out.append(.sprite(cell: 8, x: ox + dir * 6 * s, y: oy + 3 * s, w: 32 * sc * (0.7 + 0.4 * f), h: 32 * sc * (0.7 + 0.4 * f), alpha: f * 0.85, rotation: 0, flipX: flip))
            }

            // Detached 3-bladed Trident Claw angled cleanly along downward diagonal trajectory
            out.append(.sprite(cell: 1, x: clawX, y: clawY, w: 86 * sc, h: 86 * sc, alpha: min(1, ext * 5.0), rotation: dir * angle, flipX: flip))

            // Crackling cyan-gold electric impact sparks at claw tips at full reach!
            if p >= 0.23 && p < 0.68 {
                let sp = (p - 0.23) / 0.45
                let sparkAlpha = sin(sp * .pi)
                let rot = CGFloat(Int(elapsed * 16)) * 0.55
                let tipX = clawX + dir * 22 * sc * cos(angle)
                let tipY = clawY + 22 * sc * sin(angle)
                out.append(.glow(x: tipX, y: tipY, radius: 44 * sc, color: NSColor(calibratedRed: 0.22, green: 0.78, blue: 1.0, alpha: 1), alpha: sparkAlpha * 0.40))
                out.append(.sprite(cell: 13, x: tipX, y: tipY, w: 66 * sc, h: 66 * sc, alpha: min(1, sparkAlpha * 1.2), rotation: rot, flipX: false))
                out.append(.sprite(cell: 13, x: ctrlX, y: ctrlY - 2 * s, w: 34 * sc, h: 34 * sc, alpha: sparkAlpha * 0.65, rotation: -rot, flipX: false))
            }

        case "solar_orb":
            // WarGreymon's colossal Gaia Force synced to pure-body Frames 2-8:
            // 0..0.39 overhead charge -> 0.39..0.47 throw sweep into thrust hands -> 0.47..0.78 flight -> 0.78..1.00 detonation
            let chargeEnd: CGFloat = 0.39
            let sweepEnd: CGFloat = 0.47
            let flightEnd: CGFloat = 0.78
            let throwOffX = dir * 44 * s
            let throwOffY = 82 * s
            let timeSec = CGFloat(elapsed)
            if p < chargeEnd {
                let u = p / chargeEnd
                let size = (38 + 90 * pow(u, 0.85)) * sc
                out.append(.glow(x: ox, y: oy, radius: size * 0.74, color: NSColor(calibratedRed: 1.0, green: 0.72, blue: 0.12, alpha: 1), alpha: 0.22 + 0.34 * u))
                let ringS = size * (1.55 - 0.45 * u)
                out.append(.sprite(cell: 15, x: ox, y: oy, w: ringS, h: ringS, alpha: 0.58 * sin(u * .pi), rotation: -timeSec * 3.0, flipX: false))
                out.append(.sprite(cell: 14, x: ox + cos(timeSec * 7) * 32 * sc * (1 - u * 0.5), y: oy + sin(timeSec * 7) * 28 * sc * (1 - u * 0.5), w: 42 * sc, h: 38 * sc, alpha: 0.85, rotation: timeSec * 4, flipX: false))
                out.append(.sprite(cell: 3, x: ox, y: oy, w: size, h: size, alpha: min(1, u * 3.4), rotation: timeSec * 2.4, flipX: false))
            } else if p < sweepEnd {
                let u = (p - chargeEnd) / (sweepEnd - chargeEnd)
                let ease = u * u * (3 - 2 * u)
                let sx = ox + throwOffX * ease
                let sy = oy + throwOffY * ease - 12 * s * sin(u * .pi)
                let orbSize = 128 * sc
                out.append(.glow(x: sx, y: sy, radius: orbSize * 0.74, color: NSColor(calibratedRed: 1.0, green: 0.68, blue: 0.12, alpha: 1), alpha: 0.52))
                out.append(.sprite(cell: 3, x: sx, y: sy, w: orbSize, h: orbSize, alpha: 1.0, rotation: timeSec * 4.2 * dir, flipX: false))
            } else if p < flightEnd {
                let u = (p - sweepEnd) / (flightEnd - sweepEnd)
                let travel = max(40 * s, reach - 42 * s)
                let dist = travel * (0.28 * u + 0.72 * u * u)
                let sx = ox + throwOffX + dir * dist
                let sy = oy + throwOffY - 10 * s * sin(u * .pi)
                let orbSize = 132 * sc * (1.0 + 0.06 * sin(timeSec * 24))
                out.append(.glow(x: sx, y: sy, radius: orbSize * 0.74, color: NSColor(calibratedRed: 1.0, green: 0.65, blue: 0.1, alpha: 1), alpha: 0.48))
                if u > 0.10 {
                    let pu = u - 0.10
                    let prevD = travel * (0.28 * pu + 0.72 * pu * pu)
                    out.append(.sprite(cell: 15, x: ox + throwOffX + dir * prevD, y: oy + throwOffY, w: 86 * sc, h: 86 * sc, alpha: 0.55, rotation: timeSec * 3, flipX: false))
                    out.append(.sprite(cell: 14, x: ox + throwOffX + dir * prevD, y: oy + throwOffY, w: 54 * sc, h: 48 * sc, alpha: 0.85, rotation: 0, flipX: flip))
                }
                out.append(.sprite(cell: 3, x: sx, y: sy, w: orbSize, h: orbSize, alpha: 1.0, rotation: timeSec * 5.6 * dir, flipX: false))
            } else {
                let e = (p - flightEnd) / (1 - flightEnd)
                let ex = ox + dir * reach
                let ey = oy + throwOffY
                let ringSize = (96 + 150 * e) * sc
                out.append(.glow(x: ex, y: ey, radius: (100 + 60 * e) * sc, color: NSColor(calibratedRed: 1.0, green: 0.68, blue: 0.12, alpha: 1), alpha: (1 - e) * 0.58))
                out.append(.sprite(cell: 15, x: ex, y: ey, w: ringSize, h: ringSize, alpha: (1 - e) * 0.96, rotation: e * 1.4, flipX: false))
                let expCell: Int = e < 0.20 ? 8 : e < 0.46 ? 9 : e < 0.74 ? 10 : 11
                let expSize = (146 + 48 * e) * sc
                let expAlpha = e < 0.76 ? 1.0 : (1 - (e - 0.76) / 0.24)
                out.append(.sprite(cell: expCell, x: ex, y: ey, w: expSize, h: expSize, alpha: expAlpha, rotation: 0, flipX: false))
            }

        case "bubbles":
            let count = burst.spec.reach >= 200 ? 7 : 5
            for i in 0..<count {
                let fi = CGFloat(i)
                let delay = fi * 0.085
                let localT = (p - delay) / (1.0 - delay)
                guard localT > 0, localT < 1 else { continue }
                let h = CGFloat((burst.seed &+ UInt64(i * 37)) % 100) / 100.0
                let bReach = reach * (0.58 + 0.44 * h)
                let dist = bReach * (1 - pow(1 - localT, 1.5))
                let bx = ox + dir * dist
                let by = oy - (16 + 24 * h) * s * localT + sin(localT * 7 + fi * 1.4) * 10 * s
                let size = (20 + 16 * h) * sc
                if localT < 0.78 {
                    let appear = min(1, localT / 0.12)
                    out.append(.sprite(cell: 6, x: bx, y: by, w: size * appear, h: size * appear, alpha: 0.95, rotation: 0, flipX: false))
                } else {
                    let pe = (localT - 0.78) / 0.22
                    let popSize = size * (1.1 + 0.45 * pe)
                    out.append(.sprite(cell: 7, x: bx, y: by, w: popSize, h: popSize, alpha: 1 - pe, rotation: fi * 0.5, flipX: false))
                }
            }

        default:
            break
        }
    }
}
