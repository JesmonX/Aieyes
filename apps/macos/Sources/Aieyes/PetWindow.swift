import AppKit
import SwiftUI
import Combine

enum PetAppearance {
    static func scale(_ value: Double) -> Double { value.isFinite ? min(2, max(0.5, value)) : 1 }
    static func labelHeight(_ label:String, scale:Double) -> CGFloat {
        let font = NSFont.systemFont(ofSize:max(11,12 * scale),weight:.medium)
        return ceil((L(label) as NSString).boundingRect(with:NSSize(width:126 * scale,height:1000),options:[.usesLineFragmentOrigin,.usesFontLeading],attributes:[.font:font]).height) + 6 * scale
    }
    static func width(hasOrbit: Bool = false, digimonAmbientRight: Bool = false, scale: Double) -> CGFloat {
        let pad = PetOrbitLayout.padding(hasOrbit: hasOrbit, scale: scale)
        let extraRight: CGFloat = (digimonAmbientRight && !hasOrbit) ? DigimonVisual.ambientPadRight * scale : 0
        return (PetOrbitLayout.baseWidth * scale) + pad.x * 2 + extraRight
    }
    static func height(_ state:PetState, scale:Double, hasOrbit: Bool = false) -> CGFloat {
        let pad = PetOrbitLayout.padding(hasOrbit: hasOrbit, scale: scale)
        return pad.top + 143 * scale + labelHeight(state.label,scale:scale)
    }

}
enum PetSurface {
    /// Adaptive translucent fill without `CABackdropLayer` / `.regularMaterial`, avoiding nested
    /// behind-window backdrop sampling artifacts (rectangular border/shadow flicker) when floating
    /// over semi-transparent blurred windows such as Ghostty.
    static func fill(colorScheme: ColorScheme, reduceTransparency: Bool) -> Color {
        if colorScheme == .dark {
            return Color(red: 0.125, green: 0.145, blue: 0.192, opacity: reduceTransparency ? 1.0 : 0.88)
        }
        return Color(red: 0.965, green: 0.973, blue: 0.988, opacity: reduceTransparency ? 1.0 : 0.92)
    }
}
struct PetScaleControl: View {
    @AppStorage("aieyes.pet.scale") private var savedScale = 1.0
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        HStack {
            Text(L("桌宠缩放"))
            Slider(value: Binding(get: { PetAppearance.scale(savedScale) }, set: { if savedScale != $0 { Haptics.step() }; savedScale = $0 }), in: 0.5...2, step: 0.05)
                .accessibilityLabel(L("桌宠缩放")).accessibilityValue("\(Int((PetAppearance.scale(savedScale) * 100).rounded()))%")
            Text("\(Int((PetAppearance.scale(savedScale) * 100).rounded()))%").monospacedDigit().frame(width: 44, alignment: .trailing)
            Button(L("恢复 100%")) { savedScale = 1 }.disabled(savedScale == 1)
        }
    }
}

enum PetPlaybackSpeed: String {
    case normal, twoThirds, half

    static let key = "aieyes.pet.playbackSpeed"
    static func resolve(_ raw: String, digimon: Bool) -> Self {
        if let value = Self(rawValue: raw) { return value }
        if UserDefaults.standard.bool(forKey: "aieyes.pet.halfSpeed") { return .half }
        return digimon ? .twoThirds : .normal
    }

    static func current(for asset: ImportedPet?) -> Self {
        resolve(UserDefaults.standard.string(forKey: key) ?? "", digimon: asset?.id.hasPrefix("digimon-") == true)
    }
}

struct PetTimingControl: View {
    let digimon: Bool
    @AppStorage("aieyes.pet.uniformTiming") private var enabled = false
    @AppStorage(PetPlaybackSpeed.key) private var savedSpeed = ""
    var body: some View {
        Picker(L("桌宠动画速度"), selection: Binding(
            get: { PetPlaybackSpeed.resolve(savedSpeed, digimon: digimon) },
            set: { savedSpeed = $0.rawValue }
        )) {
            Text("1×").tag(PetPlaybackSpeed.normal)
            Text("2/3×").tag(PetPlaybackSpeed.twoThirds)
            Text("0.5×").tag(PetPlaybackSpeed.half)
        }.pickerStyle(.segmented).frame(maxWidth: 320, alignment: .leading)
        DisclosureGroup(L("调试")) { Toggle(L("匀速动画（调试）"), isOn: $enabled).help(L("所有动作每帧 100ms，用于检查停顿")) } }
}
private enum PetSprites {
    private final class Atlas {
        let image: CGImage, frames: [[CGImage]]
        init(_ image: CGImage, asset: ImportedPet) {
            self.image = image
            let cols = asset.effectiveColumns
            frames = (0..<asset.rows).map { row in (0..<cols).compactMap { image.cropping(to: CGRect(x: $0 * asset.cellWidth, y: row * asset.cellHeight, width: asset.cellWidth, height: asset.cellHeight)) } }
        }
    }
    private static func key(_ asset: ImportedPet) -> NSString { (asset.spritePath + ":" + asset.contentHash) as NSString }
    static func cached(_ asset: ImportedPet, row: Int) -> [CGImage]? {
        guard let value = cache.object(forKey: key(asset)), value.frames.indices.contains(row) else { return nil }; return value.frames[row]
    }
    private static let cache: NSCache<NSString, Atlas> = { let cache = NSCache<NSString, Atlas>(); cache.totalCostLimit = 32 * 1024 * 1024; cache.countLimit = 2; return cache }()
    static let queue = DispatchQueue(label: "app.aieyes.pet.decode", qos: .userInitiated)
    static func frames(for asset: ImportedPet, row: Int) -> [CGImage] {
        guard row >= 0, row < asset.rows else { return [] }
        let key = key(asset)
        let cg: CGImage
        if let known = cache.object(forKey: key) { cg = known.image }
        else {
            guard let image = NSImage(contentsOfFile: asset.spritePath), let decoded = image.cgImage(forProposedRect: nil, context: nil, hints: nil), decoded.width == asset.cellWidth * asset.effectiveColumns, decoded.height == asset.cellHeight * asset.rows else { return [] }
            cg = decoded; cache.setObject(Atlas(cg, asset: asset), forKey: key, cost: cg.bytesPerRow * cg.height)
        }
        let cols = asset.effectiveColumns
        return cached(asset, row: row) ?? (0..<cols).compactMap { cg.cropping(to: CGRect(x: $0 * asset.cellWidth, y: row * asset.cellHeight, width: asset.cellWidth, height: asset.cellHeight)) }
    }
    static func sequence(for asset: ImportedPet, row: Int, primaryCount: Int, extraRows: [(row: Int, count: Int)] = []) -> [CGImage] {
        let primary = frames(for: asset, row: row)
        guard !primary.isEmpty else { return [] }
        guard !extraRows.isEmpty else { return primary }
        var combined = Array(primary.prefix(max(1, primaryCount)))
        for spec in extraRows {
            let extra = frames(for: asset, row: spec.row)
            guard !extra.isEmpty else { continue }
            combined.append(contentsOf: extra.prefix(max(1, spec.count)))
        }
        return combined
    }
    static func cachedSequence(_ asset: ImportedPet, row: Int, primaryCount: Int, extraRows: [(row: Int, count: Int)] = []) -> [CGImage]? {
        guard let primary = cached(asset, row: row) else { return nil }
        guard !extraRows.isEmpty else { return primary }
        var combined = Array(primary.prefix(max(1, primaryCount)))
        for spec in extraRows {
            guard let extra = cached(asset, row: spec.row) else { return nil }
            combined.append(contentsOf: extra.prefix(max(1, spec.count)))
        }
        return combined
    }
}
@MainActor private final class PetFrameStore: ObservableObject {
    @Published private(set) var images: [CGImage] = []
    private(set) var row = 0
    private(set) var extraRows: [Int] = []
    private(set) var assetIdentity = ""
    private var requested = ""
    @Published private(set) var failed = false
    func load(_ asset: ImportedPet?, row: Int, primaryCount: Int = 8, extraRows: [(row: Int, count: Int)] = []) {
        let extraKey = extraRows.map { "\($0.row)x\($0.count)" }.joined(separator: ",")
        let key = "\(asset?.contentHash ?? ""):\(row):\(primaryCount):\(extraKey):\(asset?.spritePath ?? "")"
        guard key != requested else { return }; requested = key
        guard let asset else { images = []; failed = false; return }
        let targetExtraIndices = extraRows.map(\.row)
        if let known = PetSprites.cachedSequence(asset, row: row, primaryCount: primaryCount, extraRows: extraRows) {
            self.row = row; self.extraRows = targetExtraIndices; assetIdentity = asset.contentHash; images = known; failed = false; return
        }
        PetSprites.queue.async { [weak self] in
            let next = PetSprites.sequence(for: asset, row: row, primaryCount: primaryCount, extraRows: extraRows)
            DispatchQueue.main.async { [weak self] in guard let self, self.requested == key else { return }; if !next.isEmpty { self.row = row; self.extraRows = targetExtraIndices; self.assetIdentity = asset.contentHash; self.images = next; self.failed = false }
                else {
                    // Allow a later retry. Frames of this pet can stay on screen; frames of a previous pet cannot,
                    // so a switched-to pet falls back to its own idle row before reporting failure.
                    self.requested = ""
                    if self.images.isEmpty || self.assetIdentity != asset.contentHash {
                        if row != PetState.idle.row || !extraRows.isEmpty { self.load(asset, row: PetState.idle.row) } else { self.images = []; self.failed = true }
                    }
                } }
        }
    }
}
// Discrete contents keyframes retain the original sprite pixels and exact variable durations.
final class PetLayerImage: NSView {
    private var images: [CGImage] = []
    private var identity = "", imageIDs: [ObjectIdentifier] = []
    private var mirrored = false
    private var visualHidden = false
    private var evolveGlow = false
    private var needsHitMasks = true
    private var hitCropRect: CGRect? = nil
    private var masks: [[UInt8]?] = []
    private var maskSizes: [(width: Int, height: Int)] = []
    private var state = PetState.idle
    private var requested = false, reduced = false
    private var epoch = CACurrentMediaTime()
    private var workBeforeDrag: (identity: String, epoch: CFTimeInterval)?
    func matchingEpoch(_ key: String) -> CFTimeInterval? { identity == key ? epoch : nil }
    var currentEpoch: CFTimeInterval { epoch }
    private var visibility: AnyCancellable?
    private var powerState: AnyCancellable?
    private let glowLayer = CALayer()
    private var glowImages: [CGImage] = []
    private var glowIdentity = ""
    private static let glowPad: CGFloat = 14
    private(set) var animationStarts = 0
    override init(frame: NSRect) {
        super.init(frame: frame); wantsLayer = true
        layerContentsRedrawPolicy = .never
        layer?.isOpaque = false
        layer?.backgroundColor = nil
        layer?.allowsEdgeAntialiasing = false
        layer?.edgeAntialiasingMask = []
        layer?.shadowOpacity = 0
        layer?.shadowRadius = 0
        layer?.masksToBounds = false
        layer?.contentsGravity = .resize; layer?.magnificationFilter = .linear; layer?.minificationFilter = .trilinear
        glowLayer.isOpaque = false
        glowLayer.backgroundColor = nil
        glowLayer.contentsGravity = .resize
        glowLayer.magnificationFilter = .linear
        glowLayer.minificationFilter = .linear
        glowLayer.opacity = 0
        glowLayer.isHidden = true
        layer?.addSublayer(glowLayer)
    }
    convenience init() { self.init(frame: .zero) }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
    override func layout() {
        super.layout()
        syncTransform()
        syncGlowFrame()
    }
    override func setFrameSize(_ newSize: NSSize) {
        super.setFrameSize(newSize)
        syncTransform()
        syncGlowFrame()
    }
    private func syncGlowFrame() {
        let target = bounds.insetBy(dx: -Self.glowPad, dy: -Self.glowPad)
        if glowLayer.frame != target {
            CATransaction.begin(); CATransaction.setDisableActions(true)
            glowLayer.frame = target
            CATransaction.commit()
        }
    }
    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow(); visibility = nil; powerState = nil
        if let window {
            visibility = NotificationCenter.default.publisher(for: NSWindow.didChangeOcclusionStateNotification, object: window).sink { [weak self] _ in self?.sync() }
            powerState = NotificationCenter.default.publisher(for: .NSProcessInfoPowerStateDidChange).receive(on: DispatchQueue.main).sink { [weak self] _ in self?.glowLayer.removeAnimation(forKey: "pet.evolveGlow"); self?.sync() }
        }
        syncTransform()
        sync()
    }
    private func syncTransform() {
        guard let layer else { return }
        let target: CATransform3D = mirrored
            ? CATransform3DConcat(
                CATransform3DMakeScale(-1, 1, 1),
                CATransform3DMakeTranslation(bounds.width, 0, 0)
            )
            : CATransform3DIdentity
        if !CATransform3DEqualToTransform(layer.transform, target) {
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            layer.transform = target
            CATransaction.commit()
        }
    }
    private static func maskSampleImage(_ image: CGImage, crop: CGRect?) -> CGImage {
        guard let crop else { return image }
        let w = CGFloat(image.width), h = CGFloat(image.height)
        let cw = min(w, max(1, crop.width)), ch = min(h, max(1, crop.height))
        let rx = max(0, min(w - cw, crop.origin.x))
        let ry = max(0, min(h - ch, crop.origin.y))
        return image.cropping(to: CGRect(x: rx, y: ry, width: cw, height: ch)) ?? image
    }
    private func mask(forFrame frame: Int) -> ([UInt8], (width: Int, height: Int))? {
        guard needsHitMasks, images.indices.contains(frame) else { return nil }
        if masks.count != images.count {
            masks = Array(repeating: nil, count: images.count)
            maskSizes = Array(repeating: (0, 0), count: images.count)
        }
        if let cached = masks[frame] {
            return (cached, maskSizes[frame])
        }
        let sample = Self.maskSampleImage(images[frame], crop: hitCropRect)
        let srcW = sample.width, srcH = sample.height
        guard srcW > 0, srcH > 0 else { return nil }
        let maxDim = 128
        let (w, h): (Int, Int)
        if max(srcW, srcH) > maxDim {
            let ratio = Double(maxDim) / Double(max(srcW, srcH))
            w = max(1, Int((Double(srcW) * ratio).rounded()))
            h = max(1, Int((Double(srcH) * ratio).rounded()))
        } else {
            w = srcW
            h = srcH
        }
        var alpha = [UInt8](repeating: 0, count: w * h)
        alpha.withUnsafeMutableBytes { bytes in
            if let context = CGContext(
                data: bytes.baseAddress,
                width: w,
                height: h,
                bitsPerComponent: 8,
                bytesPerRow: w,
                space: CGColorSpaceCreateDeviceGray(),
                bitmapInfo: CGImageAlphaInfo.alphaOnly.rawValue
            ) {
                context.interpolationQuality = .low
                context.draw(sample, in: CGRect(x: 0, y: 0, width: w, height: h))
            }
        }
        masks[frame] = alpha
        maskSizes[frame] = (w, h)
        return (alpha, (w, h))
    }
    func configure(
        images: [CGImage],
        state: PetState,
        identity: String,
        playing: Bool,
        reduced: Bool,
        mirrored: Bool = false,
        visualHidden: Bool = false,
        hitCropRect: CGRect? = nil,
        externalEpoch: CFTimeInterval? = nil,
        evolveGlow: Bool = false,
        needsHitMasks: Bool = true
    ) {
        let ids = images.map(ObjectIdentifier.init)
        let contentChanged = self.identity != identity || imageIDs != ids
        let maskInputsChanged = contentChanged || self.hitCropRect != hitCropRect || self.needsHitMasks != needsHitMasks
        if contentChanged, state.behavior == "dragging", self.state.behavior == "running" {
            workBeforeDrag = (self.identity, epoch)
        }
        self.mirrored = mirrored
        if maskInputsChanged {
            self.hitCropRect = hitCropRect
            self.needsHitMasks = needsHitMasks
            if needsHitMasks {
                masks = Array(repeating: nil, count: images.count)
                maskSizes = Array(repeating: (0, 0), count: images.count)
            } else {
                masks = []
                maskSizes = []
            }
        }
        if contentChanged {
            self.identity = identity; imageIDs = ids; self.images = images
            let resumed = state.behavior == "running" && workBeforeDrag?.identity == identity ? workBeforeDrag?.epoch : nil
            epoch = externalEpoch ?? resumed ?? CACurrentMediaTime()
            if state.behavior != "dragging" { workBeforeDrag = nil }
            layer?.removeAnimation(forKey: "pet.frames")
            glowLayer.removeAnimation(forKey: "pet.evolveGlow.frames")
            glowImages = []; glowIdentity = ""
            CATransaction.begin(); CATransaction.setDisableActions(true); layer?.contents = visualHidden ? nil : images.first; layer?.opacity = visualHidden ? 0 : 1; glowLayer.contents = nil; CATransaction.commit()
        } else if self.visualHidden != visualHidden {
            CATransaction.begin(); CATransaction.setDisableActions(true); layer?.contents = visualHidden ? nil : images.first; layer?.opacity = visualHidden ? 0 : 1; CATransaction.commit()
        }
        syncTransform()
        self.visualHidden = visualHidden
        self.evolveGlow = evolveGlow
        self.state = state; requested = playing; self.reduced = reduced; sync()
    }
    func opaque(at point:NSPoint) -> Bool {
        guard bounds.contains(point), !images.isEmpty, needsHitMasks, bounds.width > 0, bounds.height > 0 else { return false }
        let durations = state.durations
        var frame = 0
        if requested && !reduced && !durations.isEmpty {
            let total = durations.reduce(0,+)
            if total > 0 {
                let elapsed = max(0, Int((CACurrentMediaTime()-epoch) * 1000))
                var remaining = state.isWorkTransition ? min(total - 1, elapsed) : elapsed % total
                for (index,duration) in durations.enumerated() { if remaining < duration { frame = index;break };remaining -= duration }
            }
        }
        frame = min(frame, images.count - 1)
        guard let (alpha, size) = mask(forFrame: frame), size.width > 0, size.height > 0 else { return false }
        let rawX = min(size.width - 1, max(0, Int(point.x / bounds.width * CGFloat(size.width))))
        let x = mirrored ? (size.width - 1 - rawX) : rawX
        let y = min(size.height - 1, max(0, Int((bounds.height - point.y) / bounds.height * CGFloat(size.height))))
        return alpha[y * size.width + x] > 20
    }
    static func keyframes(images: [CGImage], durations: [Int]) -> CAKeyframeAnimation? {
        guard !durations.isEmpty, images.count >= durations.count else { return nil }
        let total = Double(durations.reduce(0,+))
        guard total > 0 else { return nil }
        let animation = CAKeyframeAnimation(keyPath: "contents")
        animation.values = Array(images.prefix(durations.count))
        var cumulative = 0.0
        animation.keyTimes = [0] + durations.map { cumulative += Double($0); return NSNumber(value: cumulative / total) }
        animation.duration = total / 1000; animation.calculationMode = .discrete
        animation.timingFunction = CAMediaTimingFunction(name: .linear)
        animation.repeatCount = .infinity; animation.isRemovedOnCompletion = false; animation.fillMode = .both
        return animation
    }
    /// Pre-renders a white outer rim-glow bitmap (with the sprite interior punched out) at bounded
    /// resolution so WindowServer only alpha-blends a static texture instead of running per-frame
    /// CALayer alpha Gaussian blur passes.
    private static func makeOuterGlowImage(from image: CGImage) -> CGImage? {
        let maxSpriteDim = 160.0
        let scale = min(1.0, maxSpriteDim / Double(max(1, max(image.width, image.height))))
        let sw = max(1, Int((Double(image.width) * scale).rounded()))
        let sh = max(1, Int((Double(image.height) * scale).rounded()))
        let pad = max(8, Int((Double(glowPad) * max(scale, 0.75)).rounded()))
        let cw = sw + pad * 2, ch = sh + pad * 2
        guard let ctx = CGContext(
            data: nil,
            width: cw,
            height: ch,
            bitsPerComponent: 8,
            bytesPerRow: cw * 4,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else { return nil }
        let drawRect = CGRect(x: pad, y: pad, width: sw, height: sh)
        ctx.clear(CGRect(x: 0, y: 0, width: cw, height: ch))
        ctx.saveGState()
        ctx.setShadow(offset: .zero, blur: CGFloat(pad) * 0.72, color: NSColor.white.cgColor)
        ctx.draw(image, in: drawRect)
        ctx.restoreGState()
        ctx.setBlendMode(.destinationOut)
        ctx.draw(image, in: drawRect)
        return ctx.makeImage()
    }
    private func ensureGlowImages() -> [CGImage] {
        if glowIdentity == identity && glowImages.count == images.count && !glowImages.isEmpty {
            return glowImages
        }
        glowIdentity = identity
        glowImages = images.compactMap(Self.makeOuterGlowImage)
        return glowImages
    }
    private func syncGlow(visible: Bool) {
        guard let layer else { return }
        if layer.shadowOpacity != 0 || layer.shadowRadius != 0 {
            CATransaction.begin(); CATransaction.setDisableActions(true)
            layer.shadowOpacity = 0
            layer.shadowRadius = 0
            CATransaction.commit()
        }
        guard evolveGlow, !visualHidden, requested, visible, !images.isEmpty else {
            glowLayer.removeAnimation(forKey: "pet.evolveGlow")
            glowLayer.removeAnimation(forKey: "pet.evolveGlow.frames")
            if !glowLayer.isHidden || glowLayer.opacity != 0 {
                CATransaction.begin(); CATransaction.setDisableActions(true)
                glowLayer.isHidden = true
                glowLayer.opacity = 0
                glowLayer.contents = nil
                CATransaction.commit()
            }
            if !evolveGlow { glowImages = []; glowIdentity = "" }
            return
        }
        let preRendered = ensureGlowImages()
        guard !preRendered.isEmpty else { return }
        syncGlowFrame()
        CATransaction.begin(); CATransaction.setDisableActions(true)
        glowLayer.isHidden = false
        if glowLayer.contents == nil { glowLayer.contents = preRendered.first }
        if reduced { glowLayer.opacity = 0.85 }
        CATransaction.commit()
        if state.durations.count > 1 && !reduced && preRendered.count >= state.durations.count {
            if glowLayer.animation(forKey: "pet.evolveGlow.frames") == nil,
               let frameAnim = Self.keyframes(images: preRendered, durations: state.durations) {
                let now = CACurrentMediaTime()
                let elapsed = max(0, now - epoch)
                if state.isWorkTransition { frameAnim.repeatCount = 1 }
                let phase = state.isWorkTransition ? min(elapsed, frameAnim.duration) : elapsed.truncatingRemainder(dividingBy: frameAnim.duration)
                frameAnim.beginTime = glowLayer.convertTime(now, from: nil) - phase
                glowLayer.add(frameAnim, forKey: "pet.evolveGlow.frames")
            }
        } else {
            glowLayer.removeAnimation(forKey: "pet.evolveGlow.frames")
        }
        if reduced {
            glowLayer.removeAnimation(forKey: "pet.evolveGlow")
            return
        }
        guard glowLayer.animation(forKey: "pet.evolveGlow") == nil else { return }
        let lowPower = ProcessInfo.processInfo.isLowPowerModeEnabled
        let opacityAnim = CABasicAnimation(keyPath: "opacity")
        opacityAnim.fromValue = 0.22
        opacityAnim.toValue = 0.95
        opacityAnim.duration = 1.15
        opacityAnim.autoreverses = true
        opacityAnim.repeatCount = .infinity
        opacityAnim.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
        opacityAnim.isRemovedOnCompletion = false
        opacityAnim.preferredFrameRateRange = lowPower
            ? CAFrameRateRange(minimum: 8, maximum: 12, preferred: 10)
            : CAFrameRateRange(minimum: 12, maximum: 20, preferred: 15)
        glowLayer.add(opacityAnim, forKey: "pet.evolveGlow")
    }
    private func sync() {
        let visible = window?.isVisible == true && window?.occlusionState.contains(.visible) == true
        syncGlow(visible: visible)
        guard state.durations.count > 1 else {
            layer?.removeAnimation(forKey: "pet.frames")
            return
        }
        guard !visualHidden, requested, !reduced, visible, let layer, let animation = Self.keyframes(images: images, durations: state.durations) else { stop(); return }
        guard layer.animation(forKey: "pet.frames") == nil else { return }
        let now = CACurrentMediaTime()
        let elapsed = max(0, now - epoch)
        if state.isWorkTransition { animation.repeatCount = 1 }
        let phase = state.isWorkTransition ? min(elapsed, animation.duration) : elapsed.truncatingRemainder(dividingBy: animation.duration)
        animation.beginTime = layer.convertTime(now, from: nil) - phase
        layer.add(animation, forKey: "pet.frames"); animationStarts += 1
    }
    func stop() {
        layer?.removeAnimation(forKey: "pet.frames")
        layer?.removeAnimation(forKey: "pet.evolveGlow")
        glowLayer.removeAnimation(forKey: "pet.evolveGlow")
        glowLayer.removeAnimation(forKey: "pet.evolveGlow.frames")
    }
}
private struct PetLayerSprite: NSViewRepresentable {
    let images: [CGImage], state: PetState, identity: String, playing: Bool, reduced: Bool
    var mirrored: Bool = false
    var visualHidden: Bool = false
    var hitCropRect: CGRect? = nil
    var evolveGlow: Bool = false
    func makeNSView(context: Context) -> PetLayerImage { PetLayerImage() }
    func updateNSView(_ view: PetLayerImage, context: Context) { view.configure(images: images, state: state, identity: identity, playing: playing, reduced: reduced, mirrored: mirrored, visualHidden: visualHidden, hitCropRect: hitCropRect, evolveGlow: evolveGlow) }
    static func dismantleNSView(_ view: PetLayerImage, coordinator: ()) { view.stop() }
}
private struct PetSpriteView: View {
    let state: PetState
    let asset: ImportedPet?
    let scale: Double
    let enabled: Bool
    var mirrored: Bool = false
    var allowWideOverlay: Bool = false
    var evolveGlow: Bool = false
    var forceHidden: Bool = false
    @Environment(\.accessibilityReduceMotion) private var reduced
    @StateObject private var frames = PetFrameStore()
    @AppStorage("aieyes.pet.uniformTiming") private var uniformTiming = false
    @AppStorage(PetPlaybackSpeed.key) private var savedSpeed = ""
    private var displayedState: PetState {
        Self.resolveState(state, asset: asset, loadedRow: frames.row, loadedExtraRows: frames.extraRows, uniformTiming: uniformTiming, speed: PetPlaybackSpeed.resolve(savedSpeed, digimon: asset?.id.hasPrefix("digimon-") == true))
    }
    static func resolveState(_ state: PetState, asset: ImportedPet?, loadedRow: Int, loadedExtraRows: [Int], uniformTiming: Bool, speed: PetPlaybackSpeed) -> PetState {
        var value = state
        let currentExtraIds = value.resolvedExtraRows.map(\.row)
        if value.row != loadedRow || currentExtraIds != loadedExtraRows {
            value.row = loadedRow
            if let customFrames = asset?.rowFrames, customFrames.indices.contains(loadedRow), customFrames[loadedRow] > 0 {
                value.frames = customFrames[loadedRow]
                if let customDurations = asset?.rowDurationsMs, customDurations.indices.contains(loadedRow), customDurations[loadedRow].count == value.frames {
                    value.frameDurationsMs = customDurations[loadedRow]
                } else {
                    value.frameDurationsMs = Array(repeating: 100, count: value.frames)
                }
            } else if CoreContract.petFrameDurations.indices.contains(loadedRow) {
                value.frames = CoreContract.petFrameDurations[loadedRow].count
                value.frameDurationsMs = CoreContract.petFrameDurations[loadedRow]
            }
        }
        if let customFrames = asset?.rowFrames, customFrames.indices.contains(value.row), customFrames[value.row] > 0 {
            value.frames = customFrames[value.row]
            if let customDurations = asset?.rowDurationsMs, customDurations.indices.contains(value.row), customDurations[value.row].count == value.frames {
                value.frameDurationsMs = customDurations[value.row]
            }
        }
        let existingByRow = Dictionary(uniqueKeysWithValues: state.resolvedExtraRows.map { ($0.row, $0) })
        let resolvedExtras: [PetAnimationRow] = loadedExtraRows.map { r in
            let fallback = existingByRow[r]
            var count = max(1, fallback?.frames ?? value.frames)
            var durs = fallback?.frameDurationsMs
            if let customFrames = asset?.rowFrames, customFrames.indices.contains(r), customFrames[r] > 0 {
                count = customFrames[r]
                if let customDurations = asset?.rowDurationsMs, customDurations.indices.contains(r), customDurations[r].count == count {
                    durs = customDurations[r]
                } else {
                    durs = Array(repeating: 100, count: count)
                }
            } else if durs == nil, CoreContract.petFrameDurations.indices.contains(r) {
                count = CoreContract.petFrameDurations[r].count
                durs = CoreContract.petFrameDurations[r]
            }
            if uniformTiming {
                durs = Array(repeating: 100, count: count)
            }
            return PetAnimationRow(row: r, frames: count, frameDurationsMs: durs)
        }
        if resolvedExtras.isEmpty {
            value.altRow = nil
            value.altFrames = nil
            value.altFrameDurationsMs = nil
            value.extraRows = nil
        } else {
            value.altRow = resolvedExtras[0].row
            value.altFrames = resolvedExtras[0].frames
            value.altFrameDurationsMs = resolvedExtras[0].frameDurationsMs
            value.extraRows = resolvedExtras
        }
        if let cols = asset?.columns, cols > 0 { value.columns = cols }
        // Uniform motion must not turn a long resting pose into a 5 Hz blink.
        let hold = value.primaryDurations.first ?? 0
        let blink = value.row == 0 && (
            (value.frames == 2 && hold >= 3000) ||
            (value.frames > 2 && hold >= 2000 && value.primaryDurations.contains(110))
        )
        if uniformTiming && !blink && !value.isWorkTransition {
            value.frameDurationsMs = Array(repeating: 100, count: value.frames)
        }
        // Limit long holds on wide sprites without speeding up short action
        // frames or changing the drag loop. Hit masks and playback share this clock.
        if value.row != 0 && (asset?.isWideSprite == true || speed != .normal) {
            func timed(_ durations: [Int]) -> [Int] {
                PetWideGeometry.playbackDurations(durations, wide: asset?.isWideSprite == true, speed: speed)
            }
            value.frameDurationsMs = timed(value.primaryDurations)
            if let extras = value.extraRows {
                value.extraRows = extras.map { entry in
                    PetAnimationRow(row: entry.row, frames: entry.frames,
                                    frameDurationsMs: entry.frameDurationsMs.map(timed))
                }
                value.altFrameDurationsMs = value.extraRows?.first?.frameDurationsMs
            }
        }
        return value
    }
    private func configure() {
        let primaryCount: Int = {
            if let custom = asset?.rowFrames, custom.indices.contains(state.row), custom[state.row] > 0 { return custom[state.row] }
            return state.frames
        }()
        let extraSpecs: [(row: Int, count: Int)] = state.resolvedExtraRows.compactMap { entry in
            if let asset, entry.row >= asset.rows { return nil }
            let count: Int
            if let custom = asset?.rowFrames, custom.indices.contains(entry.row), custom[entry.row] > 0 {
                count = custom[entry.row]
            } else {
                count = max(1, entry.frames)
            }
            return (entry.row, count)
        }
        frames.load(asset, row: state.row, primaryCount: primaryCount, extraRows: extraSpecs)
    }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        let isWide = asset?.isWideSprite == true
        let wideBodyHidden = forceHidden || (allowWideOverlay && isWide)
        let cropRect: CGRect? = asset.flatMap { pet in
            guard pet.isWideSprite else { return nil }
            return CGRect(x: pet.effectiveAnchorX, y: pet.effectiveAnchorY, width: pet.effectiveAnchorWidth, height: pet.effectiveAnchorHeight)
        }
        Group {
            if !frames.images.isEmpty {
                PetLayerSprite(images: frames.images, state: displayedState, identity: frames.assetIdentity + ":" + displayedState.animationIdentity, playing: enabled, reduced: reduced, mirrored: mirrored, visualHidden: wideBodyHidden, hitCropRect: cropRect, evolveGlow: evolveGlow && !wideBodyHidden)
            } else if asset == nil { Text(L("请导入桌宠")).font(.system(size: 13 * scale)) }
            else if frames.failed { Text(L("桌宠图片加载失败，请重新导入或选择其他桌宠")).font(.system(size: 12 * scale)).multilineTextAlignment(.center).foregroundStyle(Palette.warn) }
            // Empty layer while decoding: transparent and click-through, unlike an opaque Color.clear area.
            else { PetLayerSprite(images: [], state: displayedState, identity: "", playing: false, reduced: reduced) }
        }.frame(width: 132 * scale, height: 143 * scale)
            .onAppear { configure() }
            .onChange(of: state.row) { _, _ in configure() }
            .onChange(of: state.altRow) { _, _ in configure() }
            .onChange(of: state.extraRows) { _, _ in configure() }
            .onChange(of: asset) { _, _ in configure() }
    }
}
private struct PetView: View {
    let model: AppModel
    @ObservedObject var live: LiveSessionState
    @ObservedObject var resets: QuotaNotificationService
    @ObservedObject var orbit: PetOrbitStore
    init(model: AppModel, orbit: PetOrbitStore) {
        self.model = model
        live = model.live
        resets = model.resetNotifications
        self.orbit = orbit
    }
    @AppStorage("aieyes.pet.enabled") private var enabled = true
    @AppStorage("aieyes.pet.scale") private var savedScale = 1.0
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.colorScheme) private var colorScheme
    @State private var celebrations = 0
    var body: some View {
        let _ = interfaceLanguage;
        let state = live.pet
        let scale = PetAppearance.scale(savedScale)
        let playing = enabled && live.petVisible && !live.suspended
        let agents = orbit.agents
        let hasOrbit = !agents.isEmpty
        let digimon = live.digimon?.enabled == true ? live.digimon : nil
        let showAmbientRight = digimon?.alwaysShowProgress == true
        let pad = PetOrbitLayout.padding(hasOrbit: hasOrbit, scale: scale)
        let baseHeight = PetAppearance.height(state, scale: scale, hasOrbit: false)
        let totalWidth = PetAppearance.width(hasOrbit: hasOrbit, digimonAmbientRight: showAmbientRight, scale: scale)
        let totalHeight = PetAppearance.height(state, scale: scale, hasOrbit: hasOrbit)
        let slots = PetOrbitLayout.slots(count: agents.count, scale: scale)
        ZStack(alignment: .topLeading) {
            VStack(spacing: 0) {
                PetSpriteView(
                    state: live.spriteState,
                    asset: live.asset,
                    scale: scale,
                    enabled: playing,
                    mirrored: digimon != nil && live.digimonFlippedLeft,
                    allowWideOverlay: true,
                    evolveGlow: digimon?.isEvolveReady == true && live.digimonEvolutionSequence == nil,
                    forceHidden: live.digimonEvolutionSequence != nil
                )
                    .overlay { PetCelebration(trigger: celebrations, scale: scale) }
                    // A session that just finished, a quota reset, or a Digimon evolution gets a burst.
                    .onChange(of: state) { old, new in if new.behavior == "success", old.behavior != "success" { celebrate(playing) } }
                    .onChange(of: resets.confirmedResets) { _, _ in celebrate(playing) }
                    .onChange(of: live.digimonEvolutions) { _, _ in celebrate(playing) }
                    .onReceive(NotificationCenter.default.publisher(for: Notification.Name("aieyes.eventFeedback"))) { _ in celebrate(playing) }
                Text(L(state.label)).font(.system(size: max(11,12 * scale), weight: .medium))
                    .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                    .contentTransition(.opacity).motion(.standard, value: state.label)
                    .padding(.horizontal, 9 * scale).padding(.vertical, 3 * scale)
                    .background(PetSurface.fill(colorScheme: colorScheme, reduceTransparency: reduceTransparency), in: RoundedRectangle(cornerRadius: DesignTokens.radiusOverlay * scale))
                    .overlay(RoundedRectangle(cornerRadius: DesignTokens.radiusOverlay * scale).strokeBorder(Palette.cardBorder.opacity(DesignTokens.cardBorderOpacity)))
            }
            .frame(width: PetOrbitLayout.baseWidth * scale, height: baseHeight)
            .offset(x: pad.x, y: pad.top)

            if let digimon, showAmbientRight {
                DigimonAmbientGauge(status: digimon, scale: scale)
                    .offset(x: pad.x + (PetOrbitLayout.baseWidth + 3) * scale, y: pad.top + 36 * scale)
            }

            if hasOrbit {
                ForEach(Array(zip(agents.indices, agents)), id: \.1.id) { index, agent in
                    if index < slots.count {
                        let slot = slots[index]
                        PetOrbitNodeView(
                            agent: agent,
                            index: index,
                            scale: scale,
                            playing: playing,
                            selected: orbit.selectedProvider == agent.provider,
                            hovered: orbit.hoveredProvider == agent.provider
                        )
                        .position(x: slot.cx, y: slot.cy)
                    }
                }
            }
        }
        .frame(width: totalWidth, height: totalHeight)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Aieyes · " + L(state.label)).accessibilityHint(L("单击打开面板，拖动移动，右键菜单"))
        // The badges are drawn, not hit-testable views: VoiceOver reads them as the pet's value
        // and opens each one through a named action.
        .accessibilityValue(agents.map(\.accessibilitySummary).joined(separator: "；"))
        .accessibilityActions {
            ForEach(agents) { agent in
                Button(L("打开 {0} 的会话", agent.title)) { orbit.openAgent?(agent) }
            }
        }
    }
    private func celebrate(_ playing: Bool) { if playing && !reduceMotion { celebrations += 1 } }
}

/// A one-shot ring of sparkles that spreads from the pet and fades. Nothing is drawn at rest.
private struct PetCelebration: View {
    let trigger: Int
    let scale: Double
    private struct Burst { var spread = 0.0, opacity = 0.0 }
    nonisolated private static let count = 7
    var body: some View {
        Color.clear.keyframeAnimator(initialValue: Burst(), trigger: trigger) { content, burst in
            content.overlay {
                if burst.opacity > 0 {
                    ZStack {
                        ForEach(0..<Self.count, id: \.self) { index in
                            let angle = (Double(index) / Double(Self.count) - 0.25) * 2 * .pi
                            let distance = (26 + 30 * burst.spread) * scale
                            Image(systemName: index.isMultiple(of: 2) ? "sparkle" : "circle.fill")
                                .font(.system(size: (index.isMultiple(of: 2) ? 11 : 4) * scale, weight: .semibold))
                                .foregroundStyle(Palette.ok)
                                .scaleEffect(0.6 + 0.4 * burst.spread)
                                .offset(x: cos(angle) * distance, y: sin(angle) * distance * 0.8)
                        }
                    }.opacity(burst.opacity)
                }
            }
        } keyframes: { _ in
            KeyframeTrack(\.spread) { CubicKeyframe(1, duration: DesignTokens.motionSlow * 3) }
            KeyframeTrack(\.opacity) {
                LinearKeyframe(1, duration: DesignTokens.motionFast)
                LinearKeyframe(1, duration: DesignTokens.motionSlow)
                LinearKeyframe(0, duration: DesignTokens.motionSlow * 2 - DesignTokens.motionFast)
            }
        }
        .allowsHitTesting(false).accessibilityHidden(true)
    }
}
private final class PetPanel: NSPanel { override var canBecomeKey: Bool { false } }
// The parent already constrains the body and label to the work area.
// Clamping the transparent canvas independently moves the body at screen edges.
private final class WideSpritePanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }
}
private final class FirstMouseHostingView<Content: View>: NSHostingView<Content> {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}
private final class PetHost: NSHostingView<PetView> {
    var open: ((NSView, Bool) -> Void)?
    var openOrbit: ((NSView, PetOrbitAgent, NSRect, NSRectEdge) -> Void)?
    var onDragRelease: (() -> Void)?
    var onDragStart: (() -> Void)?
    var onDragEnd: (() -> Void)?
    var onHoverChanged: ((Bool) -> Void)?
    var settings: (() -> Void)?
    var petSettings: (() -> Void)?
    var isDevMode: (() -> Bool)?
    var isDevPromptActive: (() -> Bool)?
    var onToggleDevEvolvePrompt: (() -> Void)?
    var onDevSimulateEvolve: (() -> Void)?
    var onPreviewDigimonIntro: (() -> Void)?
    weak var orbit: PetOrbitStore?
    private var defaultToolTip: String?
    private var hoveringPet = false
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func hitTest(_ point: NSPoint) -> NSView? {
        let local = convert(point, from: superview)
        return opaque(at: local) || press != nil ? self : nil
    }
    var dragging:Bool { press != nil }

    private func currentScale() -> Double {
        PetAppearance.scale(UserDefaults.standard.double(forKey: "aieyes.pet.scale"))
    }

    func hitOrbitAgent(at point: NSPoint) -> (agent: PetOrbitAgent, rect: NSRect, edge: NSRectEdge)? {
        guard let orbit, !orbit.agents.isEmpty, bounds.contains(point) else { return nil }
        let scale = currentScale()
        let slots = PetOrbitLayout.slots(count: orbit.agents.count, scale: scale)
        let topY = isFlipped ? point.y : bounds.height - point.y
        let radius = PetOrbitLayout.hitRadius * scale
        let nodeSize = PetOrbitLayout.nodeSize * scale
        for (index, agent) in orbit.agents.enumerated() where index < slots.count {
            let slot = slots[index]
            if hypot(point.x - slot.cx, topY - slot.cy) <= radius {
                let topRect = NSRect(x: slot.cx - nodeSize / 2, y: slot.cy - nodeSize / 2, width: nodeSize, height: nodeSize)
                let rect = isFlipped ? topRect : NSRect(x: topRect.minX, y: bounds.height - topRect.maxY, width: topRect.width, height: topRect.height)
                return (agent, rect, PetOrbitLayout.preferredEdge(for: slot, flipped: isFlipped))
            }
        }
        return nil
    }

    func orbitAnchor(for provider: String) -> (agent: PetOrbitAgent, rect: NSRect, edge: NSRectEdge)? {
        guard let orbit, !orbit.agents.isEmpty else { return nil }
        let scale = currentScale()
        let slots = PetOrbitLayout.slots(count: orbit.agents.count, scale: scale)
        let nodeSize = PetOrbitLayout.nodeSize * scale
        let agentId = CoreContract.agentProvider(provider)
        let matchIndex = orbit.agents.firstIndex(where: { $0.provider == agentId })
            ?? orbit.agents.firstIndex(where: { $0.isOverflow && $0.overflowProviders.contains(agentId) })
        guard let index = matchIndex, index < slots.count else { return nil }
        let agent = orbit.agents[index]
        let slot = slots[index]
        let topRect = NSRect(x: slot.cx - nodeSize / 2, y: slot.cy - nodeSize / 2, width: nodeSize, height: nodeSize)
        let rect = isFlipped ? topRect : NSRect(x: topRect.minX, y: bounds.height - topRect.maxY, width: topRect.width, height: topRect.height)
        return (agent, rect, PetOrbitLayout.preferredEdge(for: slot, flipped: isFlipped))
    }

    func updateHover(at point: NSPoint?) {
        guard let orbit else { return }
        if let point, let hit = hitOrbitAgent(at: point) {
            if orbit.hoveredProvider != hit.agent.provider { orbit.hoveredProvider = hit.agent.provider }
            let tip = hit.agent.tooltip
            if toolTip != tip { toolTip = tip }
            if hoveringPet { hoveringPet = false; onHoverChanged?(false) }
        } else {
            if orbit.hoveredProvider != nil { orbit.hoveredProvider = nil }
            if toolTip != defaultToolTip { toolTip = defaultToolTip }
            let overPet = !dragging && point.map { opaque(at: $0) } == true
            if hoveringPet != overPet { hoveringPet = overPet; onHoverChanged?(overPet) }
        }
    }

    func spriteLayerImage() -> PetLayerImage? {
        func image(in view: NSView) -> PetLayerImage? {
            if let image = view as? PetLayerImage { return image }
            return view.subviews.compactMap { image(in: $0) }.first
        }
        return image(in: self)
    }

    func opaque(at point:NSPoint) -> Bool {
        guard bounds.contains(point) else { return false }
        if hitOrbitAgent(at: point) != nil { return true }
        if let sprite = spriteLayerImage() {
            let local = sprite.convert(point,from:self)
            if sprite.bounds.contains(local) { return sprite.opaque(at:local) }
            // The measured status label is independently clickable, bounded to the base sprite column.
            let rect = sprite.convert(sprite.bounds,to:self)
            let scale = currentScale()
            let horizontal = point.x >= rect.minX - 6 * scale && point.x <= rect.maxX + 6 * scale
            if horizontal && (isFlipped ? point.y >= rect.maxY : point.y <= rect.minY) { return true }
            // Include the slender right-side ambient Digimon evolution bar for effortless hover inspection.
            let inAmbientBarX = point.x >= rect.maxX && point.x <= rect.maxX + (DigimonVisual.ambientPadRight + 4) * scale
            let inAmbientBarY = point.y >= rect.minY + 12 * scale && point.y <= rect.maxY - 12 * scale
            return inAmbientBarX && inAmbientBarY
        }
        return true
    }
    private var press: (point: NSPoint, origin: NSPoint, orbitHit: (agent: PetOrbitAgent, rect: NSRect, edge: NSRectEdge)?)?
    private var dragged = false
    override func mouseDown(with event: NSEvent) {
        guard let window else { return }
        let local = convert(event.locationInWindow, from: nil)
        press = (NSEvent.mouseLocation, window.frame.origin, hitOrbitAgent(at: local))
        dragged = false
    }
    override func mouseDragged(with event: NSEvent) {
        guard let window, let press else { return }
        let point = NSEvent.mouseLocation
        if !dragged && hypot(point.x - press.point.x, point.y - press.point.y) > 4 {
            dragged = true
            onDragStart?()
        }
        if dragged { window.setFrameOrigin(NSPoint(x: press.origin.x + point.x - press.point.x, y: press.origin.y + point.y - press.point.y)) }
    }
    override func mouseUp(with event: NSEvent) {
        guard let window, let activePress = press else { return }
        press = nil
        if dragged {
            onDragRelease?()
            let saved = PetWindowController.settle(window, preferredPoint: NSEvent.mouseLocation) { [weak self] in
                self?.onDragEnd?()
            }
            UserDefaults.standard.set(NSStringFromPoint(saved), forKey: "aieyes.pet.position")
        }
        else if let hit = activePress.orbitHit { openOrbit?(self, hit.agent, hit.rect, hit.edge) }
        else { open?(self, true) }
    }
    var update: (() -> Void)?
    override func menu(for event: NSEvent) -> NSMenu? {
        let menu = NSMenu()
        // NSHostingView validates SwiftUI commands and disables our custom selectors.
        menu.autoenablesItems = false
        for (title, action) in NativeContextMenu.entries(pet: true, visible: true) {
            if action == "separator" { menu.addItem(.separator()); continue }
            let selector: Selector? = switch action {
            case "open-panel": #selector(openPanel)
            case "open": #selector(openMainWindow)
            case "settings": #selector(openSettings)
            case "pet-settings": #selector(openPetSettings)
            case "check-updates": #selector(checkUpdates)
            case "hide": #selector(hidePet)
            case "quit": #selector(NSApplication.terminate(_:))
            default: nil
            }
            guard let selector else { continue }
            if action == "quit" && isDevMode?() == true {
                let devRoot = NSMenuItem(title: L("开发调试"), action: nil, keyEquivalent: "")
                let sub = NSMenu()
                sub.autoenablesItems = false
                let promptTitle = isDevPromptActive?() == true ? L("取消可进化提示") : L("模拟可进化提示")
                let promptItem = sub.addItem(withTitle: promptTitle, action: #selector(toggleDevEvolvePrompt), keyEquivalent: "")
                promptItem.target = self
                let evolveItem = sub.addItem(withTitle: L("测试进化动画"), action: #selector(devSimulateEvolve), keyEquivalent: "")
                evolveItem.target = self
                let introItem = sub.addItem(withTitle: L("预览更新介绍弹窗"), action: #selector(previewDigimonIntro), keyEquivalent: "")
                introItem.target = self
                devRoot.submenu = sub
                menu.addItem(devRoot)
                menu.addItem(.separator())
            }
            let item = menu.addItem(withTitle: title, action: selector, keyEquivalent: "")
            if action == "quit" { item.target = NSApp }
            else { item.target = self }
            if action == "open-panel" { item.isEnabled = open != nil }
        }
        return menu
    }
    override func rightMouseDown(with event: NSEvent) {
        if let menu = menu(for: event) { NSMenu.popUpContextMenu(menu, with: event, for: self) }
    }
    override func accessibilityPerformPress() -> Bool { open?(self, false); return true }
    var openMain: (() -> Void)?
    @objc private func openMainWindow() { openMain?() }
    @objc private func openPanel() { open?(self, false) }
    @objc private func openSettings() { settings?() }
    @objc private func openPetSettings() { petSettings?() }
    @objc private func checkUpdates() { update?() }
    @objc private func hidePet() { UserDefaults.standard.set(false, forKey: "aieyes.pet.enabled") }
    @objc private func toggleDevEvolvePrompt() { onToggleDevEvolvePrompt?() }
    @objc private func devSimulateEvolve() { onDevSimulateEvolve?() }
    @objc private func previewDigimonIntro() { onPreviewDigimonIntro?() }
}
@MainActor final class PetWindowController {
    private let panel: NSPanel
    private var hoverPanel: NSPanel?
    private var evolvePromptPanel: NSPanel?
    private var evolutionPanel: NSPanel?
    private var activeEvolutionID: UUID?
    private var widePanel: NSPanel?
    private var wideLayerView: PetLayerImage?
    private var wideRequestKey = ""
    private var wideLoadedKey = ""
    private var wideLoadedImages: [CGImage] = []
    private var digimonVfx: DigimonVfxController?
    private var hoveringPet = false
    private weak var model: AppModel?
    let orbit: PetOrbitStore
    var window: NSWindow { panel }
    var selectedOrbitProvider: String? {
        get { orbit.selectedProvider }
        set { orbit.selectedProvider = newValue }
    }
    var isVisibleOnDesktop: Bool {
        appliedPreferences?.enabled == true && !fullscreen && panel.isVisible
    }
    var isDraggingPet: Bool {
        (panel.contentView as? PetHost)?.dragging == true
    }
    func orbitAnchor(for provider: String) -> (view: NSView, agent: PetOrbitAgent, rect: NSRect, edge: NSRectEdge)? {
        guard isVisibleOnDesktop, let host = panel.contentView as? PetHost,
              let hit = host.orbitAnchor(for: provider) else { return nil }
        return (host, hit.agent, hit.rect, hit.edge)
    }
    private var subscriptions = Set<AnyCancellable>()
    private var petState = PetState.idle
    private var hasOrbit = false
    private var appliedPreferences: Preferences?
    private var appliedPadding: (x: CGFloat, top: CGFloat) = (0, 0)
    private struct Preferences: Equatable { var enabled: Bool; var scale: Double; var language:String; var hideInFullscreen:Bool; var uniformTiming:Bool; var speed:PetPlaybackSpeed }
    private var mouseLocal:Any?, mouseGlobal:Any?, hitTimer:Timer?
    private var hitUpdatePending = false
    private var wasInsidePet = false
    private var fullscreen = false

    init(
        model: AppModel,
        checkUpdates: @escaping () -> Void = {},
        openOrbit: ((NSView, PetOrbitAgent, NSRect, NSRectEdge) -> Void)? = nil,
        onDragStart: (() -> Void)? = nil,
        onDragEnd: (() -> Void)? = nil,
        open: @escaping (NSView, Bool) -> Void
    ) {
        self.model = model
        self.orbit = PetOrbitStore(model: model)
        UserDefaults.standard.register(defaults: ["aieyes.pet.enabled": true, "aieyes.pet.scale": 1.0,"aieyes.pet.hideInFullscreen":true])
        panel = PetPanel(contentRect: NSRect(x: 0,y: 0,width: 144,height: 168), styleMask: [.borderless,.nonactivatingPanel], backing: .buffered, defer: false)
        panel.title=L("Aieyes 宠物"); panel.isOpaque=false; panel.backgroundColor = .clear; panel.hasShadow=false; panel.isMovable=false; panel.invalidateShadow()
        panel.level = .floating; panel.collectionBehavior=[.canJoinAllSpaces,.fullScreenAuxiliary]; panel.hidesOnDeactivate=false
        let host=PetHost(rootView: PetView(model:model, orbit: orbit)); host.sizingOptions=[]; host.wantsLayer=true; host.layer?.isOpaque=false; host.layer?.backgroundColor=nil; host.open=open; host.openOrbit=openOrbit; host.onDragStart = { [weak self] in
            self?.hideDigimonHover()
            self?.hideEvolvePrompt()
            self?.digimonVfx?.stop()
            self?.model?.live.beginPetDrag()
            self?.syncWideSprite()
            onDragStart?()
        }
        host.onDragRelease = { [weak self] in
            self?.model?.live.endPetDrag()
            self?.syncWideSprite()
        }
        host.onDragEnd={ [weak self] in self?.syncDigimonVfx(); self?.syncEvolvePrompt(); self?.scheduleFullscreenCheck(); onDragEnd?() }; host.orbit=orbit; panel.contentView=host
        host.isDevMode = { [weak model] in model?.live.digimon?.devMode == true }
        host.isDevPromptActive = { [weak model] in model?.live.digimon?.devEvolvePrompt == true }
        host.onToggleDevEvolvePrompt = { [weak model] in Task { await model?.toggleDigimonDevEvolvePrompt() } }
        host.onDevSimulateEvolve = { [weak model] in Task { await model?.evolveDigimon(devSimulate: true) } }
        host.onPreviewDigimonIntro = { [weak model] in model?.showDigimonIntro?(true) }
        host.onHoverChanged = { [weak self] hovering in
            guard let self else { return }
            self.hoveringPet = hovering
            self.syncDigimonHover()
        }
        host.update = checkUpdates
        host.openMain = { [weak model] in model?.showDetailPage?("agent") }
        orbit.openAgent = { [weak host] agent in
            guard let host, let hit = host.orbitAnchor(for: agent.provider) else { return }
            host.openOrbit?(host, hit.agent, hit.rect, hit.edge)
        }
        host.settings = { [weak model] in model?.openSettings(.init(category: "general")) }
        host.petSettings = { [weak model] in model?.openSettings(.init(category: "pets")) }
        host.setAccessibilityRole(.button); host.setAccessibilityLabel(L("Aieyes 宠物，单击打开面板"))
        if let saved=UserDefaults.standard.string(forKey:"aieyes.pet.position") { panel.setFrameOrigin(NSPointFromString(saved)) }
        else if let screen=NSScreen.main { panel.setFrameOrigin(NSPoint(x:screen.visibleFrame.maxX-168,y:screen.visibleFrame.midY)) }
        // @Published emits in willSet. Read the committed snapshot on the next
        // main queue turn, including asset and suspension changes without a new pet row.
        model.live.$pet.sink { [weak self] state in
            self?.petState = state
            self?.resize()
            self?.schedulePetRefresh()
        }.store(in: &subscriptions)
        Publishers.MergeMany([
            model.live.$workClip.map { _ in () }.eraseToAnyPublisher(),
            model.live.$asset.map { _ in () }.eraseToAnyPublisher(),
            model.live.$digimon.map { _ in () }.eraseToAnyPublisher(),
            model.live.$digimonEvolutionSequence.map { _ in () }.eraseToAnyPublisher(),
            model.live.$suspended.map { _ in () }.eraseToAnyPublisher()
        ]).sink { [weak self] _ in self?.schedulePetRefresh() }.store(in: &subscriptions)
        model.$digimonBusy.receive(on: DispatchQueue.main).sink { [weak self] _ in
            self?.syncEvolvePrompt()
        }.store(in: &subscriptions)
        hasOrbit = !orbit.agents.isEmpty
        orbit.$agents.sink { [weak self] agents in
            guard let self else { return }
            self.hasOrbit = !agents.isEmpty
            self.resize()
        }.store(in: &subscriptions)
        NotificationCenter.default.publisher(for: NSWindow.didChangeOcclusionStateNotification, object: panel).sink { [weak self] _ in
            self?.publishVisibility()
        }.store(in: &subscriptions)
        mouseLocal = NSEvent.addLocalMonitorForEvents(matching:[.mouseMoved,.leftMouseDragged,.leftMouseUp]) { [weak self] event in
            self?.scheduleHitUpdate()
            return event
        }
        mouseGlobal = NSEvent.addGlobalMonitorForEvents(matching:[.mouseMoved,.leftMouseDragged,.leftMouseUp]) { [weak self] _ in
            guard let self else { return }
            if Thread.isMainThread {
                MainActor.assumeIsolated { self.handleGlobalMouseEvent() }
            } else {
                DispatchQueue.main.async { self.handleGlobalMouseEvent() }
            }
        }
        Timer.publish(every:3.5,tolerance:0.5,on:.main,in:.common).autoconnect().sink { [weak self] _ in self?.pollFullscreen() }.store(in:&subscriptions)
        // System events answer immediately; each also re-checks once after window animations settle.
        NSWorkspace.shared.notificationCenter.publisher(for:NSWorkspace.activeSpaceDidChangeNotification).sink { [weak self] _ in self?.scheduleFullscreenCheck() }.store(in:&subscriptions)
        NSWorkspace.shared.notificationCenter.publisher(for:NSWorkspace.didWakeNotification).sink { [weak self] _ in self?.scheduleFullscreenCheck() }.store(in:&subscriptions)
        // Respond to application switches immediately, rather than waiting for the fullscreen timer.
        NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.didActivateApplicationNotification).sink { [weak self] _ in
            guard let self else { return }
            self.scheduleFullscreenCheck()
            if self.panel.isVisible {
                if self.panel.level != .floating { self.panel.level = .floating }
                self.panel.orderFrontRegardless()
                if let wp = self.widePanel, wp.isVisible {
                    if wp.level != .floating { wp.level = .floating }
                    if wp.parent !== self.panel { self.panel.addChildWindow(wp, ordered: .below) }
                }
            }
        }.store(in: &subscriptions)
        Self.clamp(panel); sync()
        NotificationCenter.default.publisher(for:UserDefaults.didChangeNotification).sink { [weak self] _ in self?.sync() }.store(in:&subscriptions)
        NotificationCenter.default.publisher(for:NSApplication.didChangeScreenParametersNotification).sink { [weak self] _ in if let self { Self.clamp(self.panel); self.scheduleFullscreenCheck(); self.syncDigimonVfx(); self.syncEvolvePrompt(); self.syncDigimonEvolution() } }.store(in:&subscriptions)
    }
    private var refreshPending = false
    private func schedulePetRefresh() {
        guard !refreshPending else { return }
        refreshPending = true
        DispatchQueue.main.async { [weak self] in
            guard let self, let model = self.model else { return }
            self.refreshPending = false
            self.petState = model.live.pet
            self.resize()
            self.syncDigimonEvolution()
            self.syncEvolvePrompt()
            self.syncDigimonHover()
            self.syncDigimonVfx()
        }
    }
    private var fullscreenRecheck: DispatchWorkItem?
    private var fullscreenPolling = false
    private func scheduleFullscreenCheck() {
        updateFullscreen()
        fullscreenRecheck?.cancel()
        let work = DispatchWorkItem { [weak self] in MainActor.assumeIsolated { self?.updateFullscreen() } }
        fullscreenRecheck = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.2, execute: work)
    }
    private func resize() {
        let scale = PetAppearance.scale(UserDefaults.standard.double(forKey: "aieyes.pet.scale"))
        let nextPad = PetOrbitLayout.padding(hasOrbit: hasOrbit, scale: scale)
        let digimonAmbientRight = model?.live.digimon?.enabled == true && model?.live.digimon?.alwaysShowProgress == true
        let size = NSSize(
            width: PetAppearance.width(hasOrbit: hasOrbit, digimonAmbientRight: digimonAmbientRight, scale: scale),
            height: PetAppearance.height(petState, scale: scale, hasOrbit: hasOrbit)
        )
        guard panel.frame.size != size || appliedPadding.x != nextPad.x || appliedPadding.top != nextPad.top else { return }
        var frame = panel.frame
        let deltaPadX = nextPad.x - appliedPadding.x
        let deltaPadTop = nextPad.top - appliedPadding.top
        let deltaHeight = size.height - frame.height
        frame.origin.x -= deltaPadX
        frame.origin.y -= (deltaHeight - deltaPadTop)
        frame.size = size
        appliedPadding = nextPad
        panel.setFrame(frame, display: true)
        Self.clamp(panel)
        syncDigimonVfx()
        syncEvolvePrompt()
        syncDigimonEvolution()
    }
    private func publishVisibility() {
        let visible = panel.isVisible && panel.occlusionState.contains(.visible)
        if let model, model.live.petVisible != visible { model.live.petVisible = visible }
        syncDigimonVfx()
        syncEvolvePrompt()
        syncDigimonEvolution()
    }
    private func sync() {
        let preferences = Preferences(enabled: UserDefaults.standard.bool(forKey: "aieyes.pet.enabled"),
                                      scale: Double(PetAppearance.scale(UserDefaults.standard.double(forKey: "aieyes.pet.scale"))),
                                      language:UserDefaults.standard.string(forKey:"aieyes.language") ?? "zh-CN",
                                      hideInFullscreen:UserDefaults.standard.bool(forKey:"aieyes.pet.hideInFullscreen"),
                                      uniformTiming:UserDefaults.standard.bool(forKey:"aieyes.pet.uniformTiming"),
                                      speed: PetPlaybackSpeed.current(for: model?.live.asset))
        guard appliedPreferences != preferences else { return }
        if let previous = appliedPreferences,
           previous.speed != preferences.speed || previous.uniformTiming != preferences.uniformTiming {
            model?.live.refreshWorkTiming()
        }
        appliedPreferences = preferences
        resize()
        panel.title = L("Aieyes 宠物")
        panel.contentView?.setAccessibilityLabel(L("Aieyes 宠物，单击打开面板"))
        updateFullscreen()
        // Disabling hides at once (an explicit command); showing fades in.
        if preferences.enabled && !fullscreen { showPanel() }
        else if (!preferences.enabled || fullscreen) && panel.isVisible { hidePanel(animated: false) }
        publishVisibility()
        syncWideSprite()
        syncEvolvePrompt()
        syncDigimonEvolution()
    }
    private func handleGlobalMouseEvent() {
        guard panel.isVisible else { return }
        let near = panel.frame.insetBy(dx: -8, dy: -8).contains(NSEvent.mouseLocation)
        guard near || wasInsidePet || hoveringPet || orbit.hoveredProvider != nil || hitTimer != nil || !panel.ignoresMouseEvents else {
            return
        }
        scheduleHitUpdate()
    }
    private func scheduleHitUpdate() {
        guard !hitUpdatePending else { return }
        hitUpdatePending = true
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.hitUpdatePending = false
            self.updateHit()
        }
    }
    private func updateHit() {
        guard let host = panel.contentView as? PetHost,panel.isVisible else { hitTimer?.invalidate();hitTimer = nil;wasInsidePet = false;return }
        let screenPoint = NSEvent.mouseLocation
        let inside = panel.frame.contains(screenPoint)
        wasInsidePet = inside
        if !inside && !host.dragging && panel.ignoresMouseEvents && !hoveringPet && orbit.hoveredProvider == nil && hitTimer == nil {
            return
        }
        let local = host.convert(panel.convertPoint(fromScreen:screenPoint),from:nil)
        host.updateHover(at: inside ? local : nil)
        let shouldIgnore = !host.dragging && (!inside || !host.opaque(at:local))
        if panel.ignoresMouseEvents != shouldIgnore { panel.ignoresMouseEvents = shouldIgnore }
        if inside && hitTimer == nil {
            let t = Timer.scheduledTimer(withTimeInterval:0.10,repeats:true) { [weak self] _ in MainActor.assumeIsolated { self?.updateHit() } }
            t.tolerance = 0.02
            hitTimer = t
        }
        else if !inside && !host.dragging { hitTimer?.invalidate();hitTimer = nil }
    }
    /// The display the pet occupies, when fullscreen surfaces should hide it.
    private func fullscreenArea() -> CGRect? {
        guard let prefs = appliedPreferences, prefs.enabled, prefs.hideInFullscreen,
              let screen = NSScreen.screens.first(where:{$0.frame.intersects(panel.frame)}),
              let display = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? CGDirectDisplayID else { return nil }
        return CGDisplayBounds(display)
    }
    private nonisolated static func surfaceCovers(_ area: CGRect) -> Bool {
        let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements],kCGNullWindowID) as? [[String:Any]] ?? []
        return windows.contains { row in
            guard (row[kCGWindowLayer as String] as? Int) == 0,
                let value = row[kCGWindowBounds as String] as? NSDictionary,
                let rect = CGRect(dictionaryRepresentation:value) else { return false }
            return abs(rect.minX-area.minX) < 2 && abs(rect.minY-area.minY) < 2 && rect.width >= area.width-2 && rect.height >= area.height-2
        }
    }
    private func updateFullscreen() { applyFullscreen(fullscreenArea().map(Self.surfaceCovers) ?? false) }
    /// A borderless surface posts no system event, so a slow check still runs,
    /// off the main thread because window enumeration can stall it.
    private func pollFullscreen() {
        guard !fullscreenPolling, let area = fullscreenArea() else { return }
        fullscreenPolling = true
        DispatchQueue.global(qos: .utility).async { [weak self] in
            let hidden = Self.surfaceCovers(area)
            DispatchQueue.main.async { [weak self] in
                MainActor.assumeIsolated {
                    guard let self else { return }
                    self.fullscreenPolling = false
                    if self.fullscreenArea() == area, hidden != self.fullscreen { self.applyFullscreen(hidden) }
                }
            }
        }
    }
    private func applyFullscreen(_ hidden: Bool) {
        guard let prefs = appliedPreferences else { return }
        fullscreen = hidden
        if prefs.enabled && !hidden { showPanel();updateHit() }
        else { hidePanel(animated: true);hitTimer?.invalidate();hitTimer = nil }
        publishVisibility()
    }
    private static let fadeDuration = 0.18
    private var visibilityGeneration = 0
    private var visibilityAnimating = false
    /// Fades the pet in; a fade-out still in flight reverses instead of finishing.
    private func showPanel() {
        visibilityGeneration += 1
        let generation = visibilityGeneration
        let reduced = Motion.reduced
        if !panel.isVisible { panel.alphaValue = reduced ? 1 : 0; panel.orderFrontRegardless() }
        if reduced || panel.alphaValue >= 1 {
            visibilityAnimating = false
            panel.alphaValue = 1
            syncWideSprite()
            widePanel?.alphaValue = 1
            return
        }
        visibilityAnimating = true
        syncWideSprite()
        widePanel?.alphaValue = panel.alphaValue
        NSAnimationContext.runAnimationGroup({ context in
            context.duration = Self.fadeDuration
            panel.animator().alphaValue = 1
            widePanel?.animator().alphaValue = 1
        }) { [weak self] in
            MainActor.assumeIsolated {
                guard let self, self.visibilityGeneration == generation else { return }
                self.visibilityAnimating = false
                self.panel.alphaValue = 1
                self.widePanel?.alphaValue = 1
            }
        }
    }
    private func hideDigimonHover() {
        hoveringPet = false
        hoverPanel?.orderOut(nil)
    }
    private func hideEvolvePrompt() {
        if let ep = evolvePromptPanel {
            if ep.parent === panel { panel.removeChildWindow(ep) }
            ep.orderOut(nil)
        }
    }
    private func syncEvolvePrompt() {
        guard isVisibleOnDesktop, !isDraggingPet,
              let model,
              model.live.suspended != true,
              model.live.digimonEvolutionSequence == nil,
              let digimon = model.live.digimon, digimon.isEvolveReady else {
            hideEvolvePrompt()
            return
        }
        let petFrame = panel.frame
        let screenArea = NSScreen.screens.first(where: { $0.frame.intersects(petFrame) })?.visibleFrame
            ?? NSScreen.main?.visibleFrame
            ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let estWidth: CGFloat = 148
        let gap: CGFloat = 2
        let placedOnLeft = (petFrame.maxX + gap + estWidth) > screenArea.maxX && (petFrame.minX - gap - estWidth) >= screenArea.minX
        let bubbleView = DigimonEvolveBubbleView(
            status: digimon,
            placedOnLeft: placedOnLeft,
            busy: model.digimonBusy,
            onEvolve: { [weak model] in
                Task { await model?.evolveDigimon() }
            }
        )
        let promptPanel: NSPanel
        if let existing = evolvePromptPanel {
            promptPanel = existing
            if let hosting = existing.contentView as? FirstMouseHostingView<DigimonEvolveBubbleView> {
                hosting.rootView = bubbleView
            } else {
                existing.contentView = FirstMouseHostingView(rootView: bubbleView)
            }
        } else {
            let created = PetPanel(
                contentRect: NSRect(x: 0, y: 0, width: 148, height: 96),
                styleMask: [.borderless, .nonactivatingPanel],
                backing: .buffered,
                defer: false
            )
            created.isOpaque = false
            created.backgroundColor = .clear
            created.hasShadow = false
            created.ignoresMouseEvents = false
            created.level = .floating
            created.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
            created.hidesOnDeactivate = false
            created.contentView = FirstMouseHostingView(rootView: bubbleView)
            evolvePromptPanel = created
            promptPanel = created
        }
        let fitting = promptPanel.contentView?.fittingSize ?? NSSize(width: 148, height: 96)
        let size = NSSize(width: max(136, ceil(fitting.width)), height: max(84, ceil(fitting.height)))
        let x: CGFloat = placedOnLeft
            ? max(screenArea.minX, petFrame.minX - size.width - gap)
            : min(screenArea.maxX - size.width, petFrame.maxX + gap)
        let idealY = petFrame.midY - size.height / 2 + 16
        let y = max(screenArea.minY, min(idealY, screenArea.maxY - size.height))
        promptPanel.setFrame(NSRect(origin: NSPoint(x: x, y: y), size: size), display: true)
        if promptPanel.parent !== panel {
            panel.addChildWindow(promptPanel, ordered: .above)
        }
        if !promptPanel.isVisible {
            promptPanel.orderFrontRegardless()
        }
    }
    private func hideDigimonEvolution() {
        activeEvolutionID = nil
        if let ep = evolutionPanel {
            if ep.parent === panel { panel.removeChildWindow(ep) }
            ep.orderOut(nil)
            ep.contentView = nil
        }
    }
    private func syncDigimonEvolution() {
        guard let model, let seq = model.live.digimonEvolutionSequence, isVisibleOnDesktop else {
            if evolutionPanel?.isVisible == true || activeEvolutionID != nil {
                hideDigimonEvolution()
                syncWideSprite()
                syncEvolvePrompt()
                syncDigimonVfx()
            }
            return
        }
        hideEvolvePrompt()
        hideDigimonHover()
        hideWideSprite()
        digimonVfx?.stop()
        let scale = PetAppearance.scale(UserDefaults.standard.double(forKey: "aieyes.pet.scale"))
        let bodyRect = bodyScreenRect(scale: scale)
        let pad = ceil(56 * scale)
        let targetFrame = bodyRect.insetBy(dx: -pad, dy: -pad)
        let evoPanel: NSPanel
        if let existing = evolutionPanel {
            evoPanel = existing
        } else {
            let created = PetPanel(
                contentRect: targetFrame,
                styleMask: [.borderless, .nonactivatingPanel],
                backing: .buffered,
                defer: false
            )
            created.isOpaque = false
            created.backgroundColor = .clear
            created.hasShadow = false
            created.ignoresMouseEvents = true
            created.level = .floating
            created.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
            created.hidesOnDeactivate = false
            evolutionPanel = created
            evoPanel = created
        }
        if activeEvolutionID != seq.id {
            activeEvolutionID = seq.id
            let overlay = DigimonEvolutionOverlayView(
                sequence: seq,
                bodySize: bodyRect.size,
                pad: pad,
                mirrored: model.live.digimonFlippedLeft,
                onComplete: { [weak model] in
                    model?.finishDigimonEvolutionSequence(seq.id)
                }
            )
            evoPanel.contentView = NSHostingView(rootView: overlay)
        }
        evoPanel.setFrame(targetFrame, display: true)
        if evoPanel.parent !== panel {
            panel.addChildWindow(evoPanel, ordered: .above)
        }
        if !evoPanel.isVisible {
            evoPanel.orderFrontRegardless()
        }
    }
    private func syncDigimonHover() {
        guard hoveringPet, isVisibleOnDesktop, !isDraggingPet,
              model?.live.digimonEvolutionSequence == nil,
              let digimon = model?.live.digimon, digimon.enabled else {
            hoverPanel?.orderOut(nil)
            return
        }
        let cardView = DigimonHoverCardView(status: digimon, behavior: petState.behavior)
        let cardPanel: NSPanel
        if let existing = hoverPanel {
            cardPanel = existing
            if let hosting = existing.contentView as? NSHostingView<DigimonHoverCardView> {
                hosting.rootView = cardView
            } else {
                existing.contentView = NSHostingView(rootView: cardView)
            }
        } else {
            let created = PetPanel(
                contentRect: NSRect(x: 0, y: 0, width: DigimonVisual.hoverCardWidth, height: DigimonVisual.hoverCardHeight),
                styleMask: [.borderless, .nonactivatingPanel],
                backing: .buffered,
                defer: false
            )
            created.isOpaque = false
            created.backgroundColor = .clear
            created.hasShadow = true
            created.ignoresMouseEvents = true
            created.level = .floating
            created.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
            created.hidesOnDeactivate = false
            created.contentView = NSHostingView(rootView: cardView)
            hoverPanel = created
            cardPanel = created
        }
        let fitting = cardPanel.contentView?.fittingSize ?? NSSize(width: DigimonVisual.hoverCardWidth, height: DigimonVisual.hoverCardHeight)
        let size = NSSize(width: DigimonVisual.hoverCardWidth, height: max(84, ceil(fitting.height)))
        let petFrame = panel.frame
        let screenArea = NSScreen.screens.first(where: { $0.frame.intersects(petFrame) })?.visibleFrame ?? NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let gap: CGFloat = 6
        let rightX = petFrame.maxX + gap
        let leftX = petFrame.minX - size.width - gap
        let x: CGFloat
        if let prompt = evolvePromptPanel, prompt.isVisible {
            // Place the hover card on the opposite side of the persistent evolve bubble if room permits.
            let promptOnRight = prompt.frame.midX > petFrame.midX
            if promptOnRight && leftX >= screenArea.minX {
                x = leftX
            } else if !promptOnRight && rightX + size.width <= screenArea.maxX {
                x = rightX
            } else {
                x = promptOnRight ? max(screenArea.minX, min(rightX, screenArea.maxX - size.width)) : max(screenArea.minX, leftX)
            }
        } else if rightX + size.width <= screenArea.maxX {
            x = rightX
        } else if leftX >= screenArea.minX {
            x = leftX
        } else {
            x = max(screenArea.minX, min(rightX, screenArea.maxX - size.width))
        }
        var idealY = petFrame.midY - size.height / 2 + 8
        if let prompt = evolvePromptPanel, prompt.isVisible {
            let candidate = NSRect(x: x, y: idealY, width: size.width, height: size.height)
            if candidate.intersects(prompt.frame) {
                let belowY = prompt.frame.minY - size.height - 4
                let aboveY = prompt.frame.maxY + 4
                idealY = belowY >= screenArea.minY ? belowY : min(aboveY, screenArea.maxY - size.height)
            }
        }
        let y = max(screenArea.minY, min(idealY, screenArea.maxY - size.height))
        cardPanel.setFrame(NSRect(origin: NSPoint(x: x, y: y), size: size), display: true)
        if !cardPanel.isVisible {
            cardPanel.orderFrontRegardless()
        }
    }
    private func hideWideSprite() {
        wideLayerView?.stop()
        wideRequestKey = ""
        if let wp = widePanel {
            if wp.parent === panel { panel.removeChildWindow(wp) }
            wp.orderOut(nil)
        }
    }
    private func bodyScreenRect(scale: Double) -> NSRect {
        // SwiftUI may still report the previous sprite bounds during a resize.
        // Use the same top-leading layout as PetView, independent of the side gauge.
        PetWideGeometry.body(panel: panel.frame, hasOrbit: hasOrbit, scale: scale)
    }
    private func syncWideSprite() {
        let petState = model?.live.spriteState ?? self.petState
        guard let asset = model?.live.asset, asset.isWideSprite,
              model?.live.digimonEvolutionSequence == nil,
              appliedPreferences?.enabled == true, !fullscreen, panel.isVisible else {
            hideWideSprite()
            return
        }
        let scale = PetAppearance.scale(UserDefaults.standard.double(forKey: "aieyes.pet.scale"))
        let flipLeft = model?.live.digimonFlippedLeft == true
        let rawFrame = PetWideGeometry.frame(asset: asset, bodyScreenRect: bodyScreenRect(scale: scale), flippedLeft: flipLeft)
        // Add a transparent bleed margin so white evolution rim-glow never clips at sprite borders.
        let bleed: CGFloat = 18
        let targetFrame = rawFrame.insetBy(dx: -bleed, dy: -bleed)
        let innerRect = NSRect(x: bleed, y: bleed, width: rawFrame.width, height: rawFrame.height)
        let wp: NSPanel
        let layerView: PetLayerImage
        if let existing = widePanel, let existingView = wideLayerView {
            wp = existing
            layerView = existingView
        } else {
            let created = WideSpritePanel(
                contentRect: targetFrame,
                styleMask: [.borderless, .nonactivatingPanel],
                backing: .buffered,
                defer: false
            )
            created.isOpaque = false
            created.backgroundColor = .clear
            created.hasShadow = false
            created.isMovable = false
            created.invalidateShadow()
            created.ignoresMouseEvents = true
            created.level = .floating
            created.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
            created.hidesOnDeactivate = false
            let container = NSView(frame: NSRect(origin: .zero, size: targetFrame.size))
            container.wantsLayer = true
            container.layer?.isOpaque = false
            container.layer?.backgroundColor = nil
            container.layer?.masksToBounds = false
            let view = PetLayerImage(frame: innerRect)
            container.addSubview(view)
            created.contentView = container
            widePanel = created
            wideLayerView = view
            wp = created
            layerView = view
        }
        if wp.frame != targetFrame {
            wp.setFrame(targetFrame, display: true)
            wp.contentView?.frame = NSRect(origin: .zero, size: targetFrame.size)
            layerView.frame = innerRect
        }
        // Never clobber widePanel's alpha while showPanel/hidePanel is animating opacity;
        // writing wp.alphaValue = panel.alphaValue (0.0) synchronously cancels the fade-in.
        if !visibilityAnimating {
            wp.alphaValue = panel.alphaValue
        }
        if wp.parent !== panel {
            panel.addChildWindow(wp, ordered: .below)
        }
        if !wp.isVisible {
            wp.order(.below, relativeTo: panel.windowNumber)
        }

        let primaryCount: Int = {
            if let custom = asset.rowFrames, custom.indices.contains(petState.row), custom[petState.row] > 0 { return custom[petState.row] }
            return petState.frames
        }()
        let extraSpecs: [(row: Int, count: Int)] = petState.resolvedExtraRows.compactMap { entry in
            guard entry.row < asset.rows else { return nil }
            let count: Int
            if let custom = asset.rowFrames, custom.indices.contains(entry.row), custom[entry.row] > 0 {
                count = custom[entry.row]
            } else {
                count = max(1, entry.frames)
            }
            return (entry.row, count)
        }
        let extraKey = extraSpecs.map { "\($0.row)x\($0.count)" }.joined(separator: ",")
        let requestKey = "\(asset.contentHash):\(petState.row):\(primaryCount):\(extraKey):\(asset.spritePath)"
        let targetExtraIndices = extraSpecs.map(\.row)
        func applyImages(_ images: [CGImage]) {
            wideLoadedImages = images
            wideLoadedKey = requestKey
            let uniform = UserDefaults.standard.bool(forKey: "aieyes.pet.uniformTiming")
            let resolved = PetSpriteView.resolveState(petState, asset: asset, loadedRow: petState.row, loadedExtraRows: targetExtraIndices, uniformTiming: uniform, speed: PetPlaybackSpeed.current(for: asset))
            let assetHash = asset.contentHash
            let playing = model?.live.petVisible == true && model?.live.suspended != true
            let evolveGlow = model?.live.digimon?.isEvolveReady == true
            let host = (panel.contentView as? PetHost)?.spriteLayerImage()
            let hostEpoch = host?.matchingEpoch(assetHash + ":" + resolved.animationIdentity)
            layerView.configure(
                images: images,
                state: resolved,
                identity: assetHash + ":" + resolved.animationIdentity,
                playing: playing,
                reduced: Motion.reduced,
                mirrored: self.model?.live.digimonFlippedLeft == true,
                externalEpoch: hostEpoch,
                evolveGlow: evolveGlow,
                needsHitMasks: false
            )
        }

        if wideLoadedKey == requestKey, !wideLoadedImages.isEmpty {
            wideRequestKey = ""
            applyImages(wideLoadedImages)
            return
        }
        guard wideRequestKey != requestKey else { return }
        wideRequestKey = ""
        if let cached = PetSprites.cachedSequence(asset, row: petState.row, primaryCount: primaryCount, extraRows: extraSpecs) {
            applyImages(cached)
            return
        }
        wideRequestKey = requestKey
        let targetRow = petState.row
        PetSprites.queue.async { [weak self] in
            let loaded = PetSprites.sequence(for: asset, row: targetRow, primaryCount: primaryCount, extraRows: extraSpecs)
            DispatchQueue.main.async { [weak self] in
                guard let self, self.wideRequestKey == requestKey else { return }
                self.wideRequestKey = ""
                guard !loaded.isEmpty else { return }
                self.wideLoadedImages = loaded
                self.wideLoadedKey = requestKey
                // Visibility, timing and direction can change while decoding.
                self.syncWideSprite()
            }
        }
    }
    private func syncDigimonVfx() {
        let digimon = model?.live.digimon
        let digimonEnabled = digimon?.enabled == true
        let scale = PetAppearance.scale(UserDefaults.standard.double(forKey: "aieyes.pet.scale"))
        let screenFrame = NSScreen.screens.first(where: { $0.frame.intersects(panel.frame) })?.visibleFrame
            ?? NSScreen.main?.visibleFrame ?? .zero
        let wideReach = model?.live.asset?.wideForwardReach ?? 0
        let maxReach = max(wideReach, max(CGFloat(petState.vfx?.reach ?? 0), CGFloat(petState.altVfx?.reach ?? 0)))
        let flipLeft = DigimonVfxDirection.shouldFlipLeft(
            digimonEnabled: digimonEnabled,
            petFrame: panel.frame,
            screenVisibleFrame: screenFrame,
            maxReach: maxReach,
            scale: CGFloat(scale)
        )
        if let live = model?.live, live.digimonFlippedLeft != flipLeft {
            live.digimonFlippedLeft = flipLeft
        }
        syncWideSprite()
        let active = digimonEnabled && isVisibleOnDesktop && !isDraggingPet && model?.live.suspended != true && !Motion.reduced
        guard active, let digimon else {
            digimonVfx?.stop()
            return
        }
        let controller = digimonVfx ?? {
            let created = DigimonVfxController()
            digimonVfx = created
            return created
        }()
        controller.update(
            enabled: true,
            vfxSpritePath: digimon.vfxSpritePath,
            state: petState,
            scale: scale,
            flippedLeft: flipLeft,
            spriteRectProvider: { [weak self] in
                guard let self else { return .zero }
                return self.bodyScreenRect(scale: scale)
            },
            screenFrame: screenFrame,
            petWindow: panel,
            epochProvider: { [weak self] in
                (self?.panel.contentView as? PetHost)?.spriteLayerImage()?.currentEpoch ?? CACurrentMediaTime()
            }
        )
    }
    private func hidePanel(animated: Bool) {
        hideDigimonHover()
        hideEvolvePrompt()
        hideDigimonEvolution()
        digimonVfx?.stop()
        visibilityGeneration += 1
        guard panel.isVisible else { visibilityAnimating = false; hideWideSprite(); return }
        guard animated && !Motion.reduced else {
            visibilityAnimating = false
            hideWideSprite()
            panel.orderOut(nil); panel.alphaValue = 1
            return
        }
        visibilityAnimating = true
        let generation = visibilityGeneration
        NSAnimationContext.runAnimationGroup({ context in
            context.duration = Self.fadeDuration
            panel.animator().alphaValue = 0
            widePanel?.animator().alphaValue = 0
        }) { [weak self] in
            MainActor.assumeIsolated {
                guard let self, self.visibilityGeneration == generation else { return }
                self.visibilityAnimating = false
                self.hideWideSprite()
                self.panel.orderOut(nil); self.panel.alphaValue = 1; self.publishVisibility()
            }
        }
    }
    static func clamp(_ window: NSWindow, snap: Bool = false, preferredPoint: NSPoint? = nil) {
        window.setFrameOrigin(PetWindowGeometry.origin(frame: window.frame, areas: NSScreen.screens.map(\.visibleFrame), snap: snap, preferredPoint: preferredPoint))
    }
    /// After a drag the pet eases onto the snapped edge instead of jumping; Reduce Motion places it directly.
    /// Returns the final origin, which is what gets saved (the frame is still moving).
    @discardableResult
    static func settle(_ window: NSWindow, preferredPoint: NSPoint, completion: (() -> Void)? = nil) -> NSPoint {
        let origin = PetWindowGeometry.origin(frame: window.frame, areas: NSScreen.screens.map(\.visibleFrame), snap: true, preferredPoint: preferredPoint)
        // Settling against an edge is felt on the trackpad; a drop inside the screen is not a snap.
        if origin != PetWindowGeometry.origin(frame: window.frame, areas: NSScreen.screens.map(\.visibleFrame), snap: false, preferredPoint: preferredPoint) { Haptics.alignment() }
        guard origin != window.frame.origin else { completion?(); return origin }
        if Motion.reduced { window.setFrameOrigin(origin); completion?(); return origin }
        NSAnimationContext.runAnimationGroup({ context in
            context.duration = fadeDuration
            context.timingFunction = CAMediaTimingFunction(name: .easeOut)
            window.animator().setFrame(NSRect(origin: origin, size: window.frame.size), display: true)
        }) {
            MainActor.assumeIsolated { completion?() }
        }
        return origin
    }
}

enum PetWideGeometry {
    static func playbackDurations(_ durations: [Int], wide: Bool = true, speed: PetPlaybackSpeed = .normal) -> [Int] {
        // Carry half milliseconds between frames so rounding cannot accumulate.
        var remainder = 1
        return durations.map { duration in
            let ms = wide ? min(duration, 360) : duration
            switch speed {
            case .normal: return ms
            case .half: return ms * 2
            case .twoThirds:
                let scaled = ms * 3 + remainder
                remainder = scaled % 2
                return scaled / 2
            }
        }
    }

    static func body(panel: NSRect, hasOrbit: Bool, scale: Double) -> NSRect {
        let pad = PetOrbitLayout.padding(hasOrbit: hasOrbit, scale: scale)
        let inset = (PetOrbitLayout.baseWidth - 132) * scale / 2
        return NSRect(x: panel.minX + pad.x + inset, y: panel.maxY - pad.top - 143 * scale,
                      width: 132 * scale, height: 143 * scale)
    }

    /// Aligns a wide direct-generated sprite cell (e.g. 640x240 with a 192x208 body anchor)
    /// onto the pet's exact 132x143 body screen rect in macOS bottom-up screen coordinates.
    static func frame(asset: ImportedPet, bodyScreenRect: NSRect, flippedLeft: Bool) -> NSRect {
        let aw = CGFloat(max(1, asset.effectiveAnchorWidth))
        let ah = CGFloat(max(1, asset.effectiveAnchorHeight))
        let sx = bodyScreenRect.width / aw
        let sy = bodyScreenRect.height / ah
        let fullW = CGFloat(asset.cellWidth) * sx
        let fullH = CGFloat(asset.cellHeight) * sy
        let ax = CGFloat(asset.effectiveAnchorX)
        let bottomPadPx = CGFloat(max(0, asset.cellHeight - asset.effectiveAnchorY - asset.effectiveAnchorHeight))
        let srcLeftPx = flippedLeft
            ? CGFloat(max(0, asset.cellWidth - asset.effectiveAnchorX - asset.effectiveAnchorWidth))
            : ax
        return NSRect(
            x: bodyScreenRect.minX - srcLeftPx * sx,
            y: bodyScreenRect.minY - bottomPadPx * sy,
            width: fullW,
            height: fullH
        )
    }
}

enum PetWindowGeometry {
    static func origin(frame: NSRect, areas: [NSRect], snap: Bool, preferredPoint: NSPoint? = nil) -> NSPoint {
        let center = NSPoint(x: frame.midX, y: frame.midY)
        let ranked = areas.sorted {
            let a = $0.intersection(frame), b = $1.intersection(frame)
            let left = a.isNull ? 0 : a.width * a.height, right = b.isNull ? 0 : b.width * b.height
            if left != right { return left > right }
            return hypot($0.midX - center.x, $0.midY - center.y) < hypot($1.midX - center.x, $1.midY - center.y)
        }
        guard let area = preferredPoint.flatMap({ point in areas.first { $0.contains(point) } }) ?? ranked.first else { return frame.origin }
        let right = max(area.minX, area.maxX - frame.width), top = max(area.minY, area.maxY - frame.height)
        var point = NSPoint(x: min(max(frame.minX, area.minX), right), y: min(max(frame.minY, area.minY), top))
        if snap {
            if point.x - area.minX <= 48 { point.x = area.minX } else if right - point.x <= 48 { point.x = right }
            if point.y - area.minY <= 48 { point.y = area.minY } else if top - point.y <= 48 { point.y = top }
        }
        return point
    }
}

private struct PetPreviewViewportKey: EnvironmentKey {
    static let defaultValue: CGRect? = nil
}
extension EnvironmentValues {
    var petPreviewViewport: CGRect? {
        get { self[PetPreviewViewportKey.self] }
        set { self[PetPreviewViewportKey.self] = newValue }
    }
}
enum PetPreviewVisibility {
    static func isVisible(_ frame: CGRect, viewport: CGRect, enclosing: CGRect?) -> Bool {
        let clipped = viewport.intersection(enclosing ?? viewport).intersection(frame)
        return !clipped.isNull && clipped.width > 0 && clipped.height > 0
    }
}

struct PetLibraryView: View {
    @FocusState private var inputFocused: Bool
    @FocusState private var libraryFocused: Bool
    @ObservedObject var model: AppModel
    @State private var input = ""
    @Environment(\.surfaceActive) private var active
    private var height: CGFloat { model.petLibrary.count <= 2 ? 136 : 272 }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        VStack(alignment: .leading, spacing: 10) {
            if !model.petLibrary.isEmpty {
                GeometryReader { viewport in
                    ScrollView { LazyVGrid(columns: [GridItem(.adaptive(minimum: 112), spacing: 8)], spacing: 8) {
                        ForEach(model.petLibrary, id: \.libraryKey) { pet in
                            PetLibraryRow(model: model, pet: pet, viewport: viewport.frame(in: .global), playing: active)
                        }
                    }.padding(4) }
                }.frame(height: height)
            }
            if let error = model.petImportError { ErrorNotice(message: error) }
            if let error = model.petLibraryError { HStack { ErrorNotice(message: error).foregroundStyle(Palette.warn); Button(L("重试读取")) { Task { await model.loadPetLibrary() } } }.font(AppFont.secondary) }
            ForEach(model.petLibraryWarnings) { warning in ErrorNotice(message: warning.path + "：" + warning.error).font(AppFont.secondary).foregroundStyle(Palette.warn).textSelection(.enabled) }
            Text(L("导入桌宠")).fontWeight(.semibold)
            TextField(L("桌宠资源"), text: $input, prompt: Text(L("粘贴资源链接、npx 命令或 npm 包名")), axis: .vertical).labelsHidden().textFieldStyle(.aieyes).lineLimit(2...4).focused($inputFocused)
            HStack {
                Button(model.petImportBusy ? L("导入中…") : L("导入并使用")) { let value = input; Task { await model.importPet(input: value); if model.petImportError == nil && input == value { input = "" } } }.disabled(input.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || model.petImportBusy || model.petSelectionBusy != nil)
                Button(L("选择本地文件…")) {
                    let panel = NSOpenPanel(); panel.canChooseDirectories = false; panel.allowsMultipleSelection = false
                    panel.title = L("选择桌宠 ZIP 或 pet.json"); panel.showsHiddenFiles = true
                    if panel.runModal() == .OK, let url = panel.url { Task { await model.importPet(input: url.path) } }
                }.disabled(model.petImportBusy || model.petSelectionBusy != nil)
                HelpNote(title: L("桌宠资源"), text: L("支持 ZIP、pet.json、桌宠链接、npx 命令和 npm 包名。导入后立即使用，已有桌宠保留。"))
                if model.petImportBusy || (model.petLibraryBusy && model.petLibrary.isEmpty) { ProgressView().controlSize(.small) }
            }
        }.focusable().focusEffectDisabled().focused($libraryFocused).accessibilityLabel(L("我的桌宠"))
        .task(id: model.petSettingsTarget) {
            guard let target = model.petSettingsTarget, target == "pet-library" || target == "pet-import" else { return }
            await Task.yield()
            guard !Task.isCancelled else { return }
            if target == "pet-import" { inputFocused = true } else { libraryFocused = true }
            model.petSettingsTarget = nil
        }.task { await model.loadPetLibrary() }
    }
}

private struct PetLibraryRow: View {
    @ObservedObject var model: AppModel
    let pet: ImportedPet, viewport: CGRect, playing: Bool
    @Environment(\.petPreviewViewport) private var enclosingViewport
    @State private var visible = false
    private var selected: Bool { model.importedPet?.libraryKey == pet.libraryKey }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        Button {
            if !selected { Task { await model.selectPet(pet) } }
        } label: {
            VStack(spacing: 5) {
                Group {
                    if visible && playing { PetSpriteView(state: .idle, asset: pet, scale: 0.5, enabled: true) }
                    else { Color.clear.frame(width: 66, height: 71.5) }
                }.accessibilityHidden(true)
                Text(pet.displayName).lineLimit(1).help(pet.displayName)
            }
            .padding(8).frame(maxWidth: .infinity, minHeight: 116)
            .background(selected ? Palette.accent.opacity(0.12) : Color.primary.opacity(0.025), in: RoundedRectangle(cornerRadius: DesignTokens.radiusControl))
            .overlay(RoundedRectangle(cornerRadius: DesignTokens.radiusControl)
                .strokeBorder(selected ? Palette.accent : Palette.cardBorder.opacity(0.45), lineWidth: selected ? 2 : 1))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .disabled(model.petImportBusy || model.petSelectionBusy != nil)
        .background { GeometryReader { geometry in
            let showing = PetPreviewVisibility.isVisible(geometry.frame(in: .global), viewport: viewport, enclosing: enclosingViewport)
            Color.clear.onChange(of: showing, initial: true) { _, next in visible = next }
        } }
        .onDisappear { visible = false }
    }
}
