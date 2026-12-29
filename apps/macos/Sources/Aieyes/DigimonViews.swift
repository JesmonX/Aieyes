import AppKit
import SwiftUI

struct DigimonStageSkills: Decodable, Equatable {
    var working: String
    var workingEn: String
    var workingAlt: String? = nil
    var workingAltEn: String? = nil
    var workingAll: [String]? = nil
    var workingAllEn: [String]? = nil
    var tool: String
    var toolEn: String
    var thinking: String = ""
    var thinkingEn: String = ""

    func localizedWorking(_ lang: String) -> String {
        let all = (lang == "en" ? (workingAllEn ?? workingAll) : (workingAll ?? workingAllEn))?
            .filter { !$0.isEmpty }
        if let all, !all.isEmpty { return all.joined(separator: " / ") }
        let primary = lang == "en" ? workingEn : working
        let alt = lang == "en" ? workingAltEn : workingAlt
        if let alt, !alt.isEmpty { return "\(primary) / \(alt)" }
        return primary
    }
    func localizedTool(_ lang: String) -> String { lang == "en" ? toolEn : tool }
    func localizedThinking(_ lang: String) -> String? {
        let value = lang == "en" ? thinkingEn : thinking
        return value.isEmpty ? nil : value
    }
}

struct DigimonStageSummary: Decodable, Equatable, Identifiable {
    var index: Int
    var stageId: String
    var name: String
    var nameEn: String
    var level: String
    var levelEn: String
    var threshold: Double
    var accentHex: String
    var unlocked: Bool
    var active: Bool
    var skills: DigimonStageSkills
    var id: String { stageId }

    func localizedName(_ lang: String) -> String { lang == "en" ? nameEn : name }
    func localizedLevel(_ lang: String) -> String { lang == "en" ? levelEn : level }
}

struct DigimonLineSummary: Decodable, Equatable, Identifiable {
    enum State: String, Decodable {
        case inProgress, completed, available, locked

        var label: String {
            switch self {
            case .inProgress: L("培养中")
            case .completed: L("已完成")
            case .available: L("可开启")
            case .locked: L("未解锁")
            }
        }
    }

    var id: String
    var name: String
    var nameEn: String
    var description: String = ""
    var descriptionEn: String = ""
    var state: State?
    var reachedMega: Bool? = nil
    var evolvedStage: Int? = nil
    var megaStage: Int? = nil

    func localizedName(_ lang: String) -> String { lang == "en" ? nameEn : name }
    func localizedDescription(_ lang: String) -> String { lang == "en" ? descriptionEn : description }
}

struct DigimonStatus: Decodable, Equatable {
    var enabled: Bool
    var lineId: String
    var trainingLineId: String? = nil
    var trainingTokens: Double? = nil
    var trainingCanEvolve: Bool? = nil
    var trainingTokensToNext: Double? = nil
    var lineName: String
    var lineNameEn: String
    var availableLines: [DigimonLineSummary]? = nil
    var alwaysShowProgress: Bool
    var previewStage: Int? = nil
    var vfxSpritePath: String? = nil
    var devMode: Bool? = nil
    var devAnimations: [PetState]? = nil
    var lifetimeTokens: Double
    var naturalStageIndex: Int
    var evolvedStageIndex: Int? = nil
    var reachableStageIndex: Int? = nil
    var activeStageIndex: Int
    var canEvolve: Bool? = nil
    var pendingEvolutions: Int? = nil
    var overflowTokens: Double? = nil
    var devEvolvePrompt: Bool? = nil
    var evolveTargetStageIndex: Int? = nil
    var evolveTargetStageId: String? = nil
    var evolveTargetStageName: String? = nil
    var evolveTargetStageNameEn: String? = nil
    var evolveTargetStageLevel: String? = nil
    var evolveTargetStageLevelEn: String? = nil
    var stageId: String
    var stageName: String
    var stageNameEn: String
    var stageLevel: String
    var stageLevelEn: String
    var accentHex: String
    var currentThreshold: Double
    var nextThreshold: Double? = nil
    var nextStageName: String? = nil
    var nextStageNameEn: String? = nil
    var nextStageLevel: String? = nil
    var nextStageLevelEn: String? = nil
    var tokensInStage: Double
    var tokensToNext: Double
    var progress: Double
    var isMaxStage: Bool
    var skills: DigimonStageSkills
    var stages: [DigimonStageSummary]

    var isEvolveReady: Bool { enabled && canEvolve == true }
    func localizedStageName(_ lang: String) -> String { lang == "en" ? stageNameEn : stageName }
    func localizedStageLevel(_ lang: String) -> String { lang == "en" ? stageLevelEn : stageLevel }
    func localizedNextStageName(_ lang: String) -> String? { lang == "en" ? nextStageNameEn : nextStageName }
    func localizedEvolveTargetName(_ lang: String) -> String? { lang == "en" ? (evolveTargetStageNameEn ?? evolveTargetStageName) : (evolveTargetStageName ?? evolveTargetStageNameEn) }
    func localizedEvolveTargetLevel(_ lang: String) -> String? { lang == "en" ? (evolveTargetStageLevelEn ?? evolveTargetStageLevel) : (evolveTargetStageLevel ?? evolveTargetStageLevelEn) }
    func localizedLineName(_ lang: String) -> String { lang == "en" ? lineNameEn : lineName }

    func localizedSkill(for behavior: String, language: String) -> String? {
        switch behavior {
        case "running": return skills.localizedWorking(language)
        case "working": return skills.localizedTool(language)
        case "thinking": return skills.localizedThinking(language)
        default: return nil
        }
    }
}

struct DigimonConfigureResult: Decodable {
    var digimon: DigimonStatus
    var selection: PetSelection
}

struct DigimonEvolveResult: Decodable {
    var digimon: DigimonStatus
    var selection: PetSelection
    var evolvedFromStageIndex: Int
    var evolvedToStageIndex: Int
    var fromPet: ImportedPet? = nil
    var toPet: ImportedPet? = nil
    var simulated: Bool? = nil
}

struct DigimonEvolutionSequence: Equatable {
    let id: UUID
    let fromAsset: ImportedPet
    let toAsset: ImportedPet
    let fromStageName: String
    let toStageName: String
    let accentHex: String
}

enum DigimonVisual {
    static let ambientPadRight: CGFloat = 14
    static let hoverCardWidth: CGFloat = 176
    static let hoverCardHeight: CGFloat = 114

    static func accentColor(_ hex: String) -> Color {
        let cleaned = hex.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: "#", with: "")
        guard cleaned.count == 6, let value = UInt32(cleaned, radix: 16) else { return Palette.accent }
        let r = Double((value >> 16) & 0xFF) / 255
        let g = Double((value >> 8) & 0xFF) / 255
        let b = Double(value & 0xFF) / 255
        return Color(red: r, green: g, blue: b)
    }

    static func compactTokens(_ value: Double) -> String {
        let absValue = max(0, value)
        if absValue >= 1_000_000_000 {
            let scaled = absValue / 1_000_000_000
            return scaled >= 10 ? String(format: "%.1fB", scaled) : String(format: "%.2fB", scaled)
        }
        if absValue >= 1_000_000 {
            let scaled = absValue / 1_000_000
            return scaled >= 100 ? String(format: "%.0fM", scaled) : String(format: "%.1fM", scaled)
        }
        if absValue >= 1_000 {
            return String(format: "%.1fK", absValue / 1_000)
        }
        return String(format: "%.0f", absValue)
    }
}

/// Whisper-quiet ambient vertical progress bar shown beside the right edge of the Digimon
/// when not hovered. Intentionally ultra-minimal so it never competes with the pet itself.
struct DigimonAmbientGauge: View {
    let status: DigimonStatus
    let scale: Double

    var body: some View {
        let clamped = min(1, max(0, status.progress))
        let barWidth = max(3, 3.5 * scale)
        let barHeight = 76 * scale
        let fillHeight = max(barWidth, barHeight * clamped)
        let accent = DigimonVisual.accentColor(status.accentHex)

        ZStack(alignment: .bottom) {
            Capsule()
                .fill(Color.primary.opacity(0.11))
                .overlay(Capsule().strokeBorder(Color.primary.opacity(0.08), lineWidth: 0.5))
            Capsule()
                .fill(accent.opacity(status.isMaxStage ? 0.56 : 0.44))
                .frame(height: fillHeight)
            if clamped > 0.04 && !status.isMaxStage {
                Circle()
                    .fill(accent.opacity(0.76))
                    .frame(width: barWidth, height: barWidth)
                    .offset(y: -(fillHeight - barWidth))
            }
        }
        .frame(width: barWidth, height: barHeight)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

/// Expanded evolution HUD card shown on hover beside the Digimon (right side, or auto-flipped
/// left when docked against the right monitor edge).
struct DigimonHoverCardView: View {
    let status: DigimonStatus
    let behavior: String
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"

    var body: some View {
        let lang = interfaceLanguage
        let clamped = min(1, max(0, status.progress))
        let accent = DigimonVisual.accentColor(status.accentHex)
        let pctText = status.isMaxStage ? "MAX" : "\(Int((clamped * 100).rounded()))%"
        let skill = status.localizedSkill(for: behavior, language: lang)

        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 5) {
                Text(status.localizedStageLevel(lang))
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(accent)
                    .padding(.horizontal, 5)
                    .padding(.vertical, 1.5)
                    .background(accent.opacity(0.14), in: Capsule())
                Text(status.localizedStageName(lang))
                    .font(.system(size: 12, weight: .semibold))
                    .lineLimit(1)
                Spacer(minLength: 2)
                Text(pctText)
                    .font(.system(size: 11, weight: .semibold))
                    .monospacedDigit()
                    .foregroundStyle(status.isMaxStage ? accent : .secondary)
            }

            GeometryReader { geo in
                ZStack(alignment: .leading) {
                    Capsule()
                        .fill(Color.primary.opacity(0.10))
                    Capsule()
                        .fill(
                            LinearGradient(
                                colors: [accent.opacity(0.75), accent],
                                startPoint: .leading,
                                endPoint: .trailing
                            )
                        )
                        .frame(width: max(5, geo.size.width * clamped))
                }
            }
            .frame(height: 5.5)

            HStack(spacing: 4) {
                ForEach(status.stages) { stage in
                    let isCurrent = stage.index == status.naturalStageIndex
                    Capsule()
                        .fill(
                            stage.unlocked
                                ? DigimonVisual.accentColor(stage.accentHex).opacity(isCurrent ? 1.0 : 0.55)
                                : Color.primary.opacity(0.14)
                        )
                        .frame(width: isCurrent ? 14 : 6, height: 3.5)
                }
                Spacer(minLength: 0)
                if status.previewStage != nil {
                    Text(L("预览"))
                        .font(.system(size: 9.5, weight: .medium))
                        .foregroundStyle(.secondary)
                }
            }

            if status.isEvolveReady, let targetName = status.localizedEvolveTargetName(lang) {
                Text(L("已可进化为 {0}", targetName))
                    .font(.system(size: 10.5, weight: .semibold))
                    .foregroundStyle(accent)
                    .lineLimit(1)
                if let overflow = status.overflowTokens, overflow > 0 {
                    Text(L("超出 {0} 已计入下阶段", DigimonVisual.compactTokens(overflow)))
                        .font(.system(size: 10))
                        .monospacedDigit()
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
            } else if let nextThreshold = status.nextThreshold, let nextName = status.localizedNextStageName(lang) {
                Text("\(DigimonVisual.compactTokens(status.lifetimeTokens)) / \(DigimonVisual.compactTokens(nextThreshold)) Token")
                    .font(.system(size: 10.5, weight: .medium))
                    .monospacedDigit()
                    .foregroundStyle(.primary.opacity(0.86))
                    .lineLimit(1)
                Text(L("距 {0} 还差 {1}", nextName, DigimonVisual.compactTokens(status.tokensToNext)))
                    .font(.system(size: 10))
                    .monospacedDigit()
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            } else {
                Text(L("已达究极体 · 累计 {0}", DigimonVisual.compactTokens(status.lifetimeTokens)))
                    .font(.system(size: 10.5, weight: .medium))
                    .monospacedDigit()
                    .foregroundStyle(.primary.opacity(0.86))
                    .lineLimit(1)
            }

            if let skill, !skill.isEmpty {
                HStack(spacing: 4) {
                    Image(systemName: "sparkles")
                        .font(.system(size: 9, weight: .semibold))
                        .foregroundStyle(accent)
                    Text(L("技能 · {0}", skill))
                        .font(.system(size: 10, weight: .medium))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .frame(width: DigimonVisual.hoverCardWidth, alignment: .leading)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: DesignTokens.radiusOverlay))
        .overlay(
            RoundedRectangle(cornerRadius: DesignTokens.radiusOverlay)
                .strokeBorder(Palette.cardBorder.opacity(DesignTokens.cardBorderOpacity))
        )
    }
}

/// Persistent lightweight narration bubble shown beside the Digimon whenever it has enough
/// tokens to evolve (or when simulated in dev mode). Always clickable without stealing app focus.
struct DigimonEvolveBubbleView: View {
    let status: DigimonStatus
    let placedOnLeft: Bool
    let busy: Bool
    let onEvolve: () -> Void
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.colorScheme) private var colorScheme
    @State private var pulsing = false

    var body: some View {
        let lang = interfaceLanguage
        let accent = DigimonVisual.accentColor(status.accentHex)
        let targetName = status.localizedEvolveTargetName(lang)
        let pending = max(1, status.pendingEvolutions ?? 1)

        let bubbleFill = PetSurface.fill(colorScheme: colorScheme, reduceTransparency: reduceTransparency)

        HStack(spacing: 0) {
            if !placedOnLeft {
                BubblePointer(pointingLeft: true)
                    .fill(bubbleFill)
                    .overlay(BubblePointer(pointingLeft: true).stroke(Color.white.opacity(0.55), lineWidth: 0.8))
                    .frame(width: 7, height: 12)
                    .offset(x: 0.5)
            }

            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 5) {
                    Image(systemName: "sparkles")
                        .font(.system(size: 10.5, weight: .bold))
                        .foregroundStyle(accent)
                        .opacity(pulsing ? 1.0 : 0.55)
                    Text(L("可进化"))
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundStyle(.primary)
                    if pending > 1 {
                        Text("×\(pending)")
                            .font(.system(size: 9.5, weight: .bold))
                            .monospacedDigit()
                            .foregroundStyle(accent)
                            .padding(.horizontal, 4)
                            .padding(.vertical, 1)
                            .background(accent.opacity(0.15), in: Capsule())
                    }
                }

                if let targetName, !targetName.isEmpty {
                    Text("→ \(targetName)")
                        .font(.system(size: 10, weight: .medium))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }

                Button {
                    onEvolve()
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "bolt.fill")
                            .font(.system(size: 9.5, weight: .bold))
                        Text(busy ? L("进化中…") : L("进化"))
                            .font(.system(size: 11, weight: .semibold))
                    }
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 4)
                    .background(
                        LinearGradient(
                            colors: [accent.opacity(0.92), accent],
                            startPoint: .topLeading,
                            endPoint: .bottomTrailing
                        ),
                        in: RoundedRectangle(cornerRadius: 7)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: 7)
                            .strokeBorder(Color.white.opacity(pulsing ? 0.8 : 0.35), lineWidth: 0.9)
                    )
                }
                .buttonStyle(.plain)
                .disabled(busy)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
            .frame(width: 120, alignment: .leading)
            .background(bubbleFill, in: RoundedRectangle(cornerRadius: DesignTokens.radiusOverlay))
            .overlay(
                RoundedRectangle(cornerRadius: DesignTokens.radiusOverlay)
                    .strokeBorder(
                        Color.white.opacity(pulsing ? 0.78 : 0.32),
                        lineWidth: 1.1
                    )
            )
            .shadow(color: Color.white.opacity(0.24), radius: 6)

            if placedOnLeft {
                BubblePointer(pointingLeft: false)
                    .fill(bubbleFill)
                    .overlay(BubblePointer(pointingLeft: false).stroke(Color.white.opacity(0.55), lineWidth: 0.8))
                    .frame(width: 7, height: 12)
                    .offset(x: -0.5)
            }
        }
        .padding(8)
        .onAppear {
            guard !reduceMotion && !ProcessInfo.processInfo.isLowPowerModeEnabled else { return }
            withAnimation(.easeInOut(duration: 1.5).repeatForever(autoreverses: true)) {
                pulsing = true
            }
        }
    }
}

private struct BubblePointer: Shape {
    let pointingLeft: Bool
    func path(in rect: CGRect) -> Path {
        var p = Path()
        if pointingLeft {
            p.move(to: CGPoint(x: rect.maxX, y: rect.minY))
            p.addLine(to: CGPoint(x: rect.minX, y: rect.midY))
            p.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))
        } else {
            p.move(to: CGPoint(x: rect.minX, y: rect.minY))
            p.addLine(to: CGPoint(x: rect.maxX, y: rect.midY))
            p.addLine(to: CGPoint(x: rect.minX, y: rect.maxY))
        }
        p.closeSubpath()
        return p
    }
}

/// CoreGraphics helper to crop idle frame 0 of a Digimon spritesheet and synthesize pure-white
/// alpha-preserving silhouettes for the white-out -> reshape -> reveal evolution sequence.
enum DigimonSpriteFrames {
    static func bodyFrame0(for asset: ImportedPet, mirrored: Bool = false) -> CGImage? {
        guard let nsImage = NSImage(contentsOfFile: asset.spritePath),
              let full = nsImage.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
            return nil
        }
        let cropX = asset.effectiveAnchorX
        let cropY = asset.effectiveAnchorY
        let cropW = min(full.width - cropX, asset.effectiveAnchorWidth)
        let cropH = min(full.height - cropY, asset.effectiveAnchorHeight)
        guard cropW > 0, cropH > 0,
              let cropped = full.cropping(to: CGRect(x: cropX, y: cropY, width: cropW, height: cropH)) else {
            return nil
        }
        if !mirrored { return cropped }
        let w = cropped.width, h = cropped.height
        guard let ctx = CGContext(
            data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else { return cropped }
        ctx.translateBy(x: CGFloat(w), y: 0)
        ctx.scaleBy(x: -1, y: 1)
        ctx.draw(cropped, in: CGRect(x: 0, y: 0, width: w, height: h))
        return ctx.makeImage() ?? cropped
    }

    static func whiteSilhouette(from image: CGImage) -> CGImage? {
        silhouette(from: image, black: false)
    }

    static func silhouette(from image: CGImage, black: Bool) -> CGImage? {
        let w = image.width, h = image.height
        guard w > 0, h > 0 else { return nil }
        var bytes = [UInt8](repeating: 0, count: w * h * 4)
        let ok = bytes.withUnsafeMutableBytes { buf -> Bool in
            guard let ctx = CGContext(
                data: buf.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            ) else { return false }
            ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
            return true
        }
        guard ok else { return nil }
        for i in stride(from: 0, to: bytes.count, by: 4) {
            // Preserve the original alpha for both the evolution flash and locked portraits.
            let a: UInt8 = black ? 0 : bytes[i + 3]
            bytes[i] = a
            bytes[i + 1] = a
            bytes[i + 2] = a
        }
        return bytes.withUnsafeMutableBytes { buf -> CGImage? in
            guard let ctx = CGContext(
                data: buf.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            ) else { return nil }
            return ctx.makeImage()
        }
    }
}

/// 2.4-second Digimon evolution sequence overlay:
/// 1. Gradually turns the current Digimon pure luminous white (0.00 -> 0.35)
/// 2. Morphs / reshapes the white light silhouette into the next stage (0.35 -> 0.72)
/// 3. Fades out the white overlay to reveal the evolved Digimon in normal color (0.72 -> 1.00)
struct DigimonEvolutionOverlayView: View {
    let sequence: DigimonEvolutionSequence
    let bodySize: CGSize
    let pad: CGFloat
    let mirrored: Bool
    let onComplete: () -> Void

    static let duration: TimeInterval = 2.40

    @State private var startDate = Date()
    @State private var finished = false
    @State private var fromColor: CGImage?
    @State private var fromWhite: CGImage?
    @State private var toColor: CGImage?
    @State private var toWhite: CGImage?

    private static func easeInOut(_ x: Double) -> Double {
        let t = min(1, max(0, x))
        return t < 0.5 ? 2 * t * t : 1 - pow(-2 * t + 2, 2) / 2
    }

    private static func easeOut(_ x: Double) -> Double {
        let t = min(1, max(0, x))
        return 1 - pow(1 - t, 3)
    }

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 60.0, paused: finished)) { timeline in
            let elapsed = max(0, timeline.date.timeIntervalSince(startDate))
            let t = min(1.0, elapsed / Self.duration)
            Canvas { ctx, size in
                let center = CGPoint(x: size.width / 2, y: size.height / 2)
                let bodyRect = CGRect(
                    x: (size.width - bodySize.width) / 2,
                    y: (size.height - bodySize.height) / 2,
                    width: bodySize.width,
                    height: bodySize.height
                )
                let accent = DigimonVisual.accentColor(sequence.accentHex)

                // Compute global glow intensity across the three evolution phases.
                let auraAlpha: Double
                let auraRadiusScale: Double
                if t < 0.35 {
                    let p = Self.easeInOut(t / 0.35)
                    auraAlpha = 0.58 * p
                    auraRadiusScale = 0.72 + 0.32 * p
                } else if t < 0.72 {
                    let p = (t - 0.35) / 0.37
                    let pulse = sin(p * .pi)
                    auraAlpha = 0.58 + 0.38 * pulse
                    auraRadiusScale = 1.04 + 0.28 * pulse
                } else {
                    let p = Self.easeOut((t - 0.72) / 0.28)
                    auraAlpha = 0.58 * (1.0 - p)
                    auraRadiusScale = 1.04 + 0.24 * p
                }

                // Soft luminous white radial aura behind the sprite.
                if auraAlpha > 0.01 {
                    let r = max(bodySize.width, bodySize.height) * 0.72 * auraRadiusScale
                    let grad = Gradient(stops: [
                        .init(color: Color.white.opacity(auraAlpha), location: 0.0),
                        .init(color: Color.white.opacity(auraAlpha * 0.52), location: 0.45),
                        .init(color: accent.opacity(auraAlpha * 0.22), location: 0.72),
                        .init(color: Color.white.opacity(0), location: 1.0),
                    ])
                    ctx.fill(
                        Path(ellipseIn: CGRect(x: center.x - r, y: center.y - r, width: r * 2, height: r * 2)),
                        with: .radialGradient(grad, center: center, startRadius: 2, endRadius: r)
                    )
                }

                // Expanding energy ring during reshaping peak.
                if t >= 0.32 && t <= 0.85 {
                    let rp = (t - 0.32) / 0.53
                    let ringRadius = max(bodySize.width, bodySize.height) * (0.28 + 0.55 * Self.easeOut(rp))
                    let ringOpacity = sin(min(1, rp) * .pi) * 0.75
                    let ringRect = CGRect(
                        x: center.x - ringRadius,
                        y: center.y - ringRadius,
                        width: ringRadius * 2,
                        height: ringRadius * 2
                    )
                    ctx.stroke(
                        Path(ellipseIn: ringRect),
                        with: .color(Color.white.opacity(ringOpacity)),
                        lineWidth: max(1.5, 4.0 * (1 - rp))
                    )
                }

                // Helper to draw a CGImage centered around bodyRect with optional scale and opacity.
                func drawSprite(_ cg: CGImage?, sx: Double = 1, sy: Double = 1, opacity: Double = 1) {
                    guard let cg, opacity > 0.005 else { return }
                    let w = bodyRect.width * sx
                    let h = bodyRect.height * sy
                    // Anchor near feet (bottom 88%) so resizing feels grounded rather than floating.
                    let anchorY = bodyRect.minY + bodyRect.height * 0.88
                    let dst = CGRect(
                        x: center.x - w / 2,
                        y: anchorY - h * 0.88,
                        width: w,
                        height: h
                    )
                    ctx.drawLayer { layer in
                        layer.opacity = min(1, max(0, opacity))
                        layer.draw(Image(decorative: cg, scale: 1.0), in: dst)
                    }
                }

                if t < 0.35 {
                    // Phase 1: Old Digimon gradually turns completely white.
                    let p = Self.easeInOut(t / 0.35)
                    let scale = 1.0 + 0.05 * p
                    drawSprite(fromColor, sx: scale, sy: scale, opacity: 1.0)
                    drawSprite(fromWhite, sx: scale, sy: scale, opacity: p)
                } else if t < 0.72 {
                    // Phase 2: Pure white silhouette reshapes from old stage to new stage.
                    let p = (t - 0.35) / 0.37
                    let oldFade = max(0, 1.0 - Self.easeInOut(min(1, p / 0.62)))
                    let newReveal = Self.easeInOut(max(0, (p - 0.28) / 0.72))
                    let oldSx = 1.05 - 0.30 * min(1, p / 0.62)
                    let oldSy = 1.05 + 0.14 * sin(min(1, p / 0.62) * .pi)
                    let newSx = 0.74 + 0.26 * Self.easeOut(max(0, (p - 0.28) / 0.72)) + 0.06 * sin(newReveal * .pi)
                    let newSy = 1.15 - 0.15 * Self.easeOut(max(0, (p - 0.28) / 0.72))
                    drawSprite(fromWhite, sx: oldSx, sy: oldSy, opacity: oldFade)
                    drawSprite(toWhite, sx: newSx, sy: newSy, opacity: newReveal)

                    // Bright white morph flash at peak transition (p ~ 0.50).
                    let flash = max(0, 1.0 - abs(p - 0.50) / 0.22)
                    if flash > 0.01 {
                        let fr = max(bodySize.width, bodySize.height) * (0.42 + 0.18 * flash)
                        let fgrad = Gradient(colors: [
                            Color.white.opacity(0.92 * flash),
                            Color.white.opacity(0.40 * flash),
                            Color.white.opacity(0),
                        ])
                        ctx.fill(
                            Path(ellipseIn: CGRect(x: center.x - fr, y: center.y - fr, width: fr * 2, height: fr * 2)),
                            with: .radialGradient(fgrad, center: center, startRadius: 1, endRadius: fr)
                        )
                    }
                } else {
                    // Phase 3: New Digimon fades from pure white back to full normal colors.
                    let p = Self.easeOut((t - 0.72) / 0.28)
                    let settle = 1.0 + 0.03 * sin(p * .pi)
                    drawSprite(toColor, sx: settle, sy: settle, opacity: 1.0)
                    drawSprite(toWhite, sx: settle, sy: settle, opacity: 1.0 - p)
                }

                // Orbiting luminous white particles swirling inward then bursting outward.
                let moteCount = 10
                for i in 0..<moteCount {
                    let baseAngle = Double(i) / Double(moteCount) * 2 * .pi
                    let swirl = baseAngle + t * 4.2
                    let distFactor: Double
                    let moteAlpha: Double
                    if t < 0.52 {
                        let k = t / 0.52
                        distFactor = 0.62 * (1.0 - 0.55 * k)
                        moteAlpha = min(1, k * 2.5) * 0.85
                    } else {
                        let k = (t - 0.52) / 0.48
                        distFactor = 0.28 + 0.54 * Self.easeOut(k)
                        moteAlpha = (1.0 - k) * 0.90
                    }
                    let rx = bodySize.width * distFactor
                    let ry = bodySize.height * distFactor * 0.82
                    let mx = center.x + cos(swirl) * rx
                    let my = center.y + sin(swirl) * ry
                    let r = (i.isMultiple(of: 2) ? 3.2 : 2.1) * (bodySize.width / 132.0)
                    ctx.fill(
                        Path(ellipseIn: CGRect(x: mx - r, y: my - r, width: r * 2, height: r * 2)),
                        with: .color(Color.white.opacity(moteAlpha))
                    )
                }
            }
            .frame(width: bodySize.width + pad * 2, height: bodySize.height + pad * 2)
            .onChange(of: t >= 1.0) { _, done in
                guard done, !finished else { return }
                finished = true
                onComplete()
            }
        }
        .allowsHitTesting(false)
        .onAppear {
            startDate = Date()
            finished = false
            loadFrames()
        }
    }

    private func loadFrames() {
        let fromAsset = sequence.fromAsset
        let toAsset = sequence.toAsset
        let mirror = mirrored
        DispatchQueue.global(qos: .userInitiated).async {
            let fc = DigimonSpriteFrames.bodyFrame0(for: fromAsset, mirrored: mirror)
            let fw = fc.flatMap(DigimonSpriteFrames.whiteSilhouette(from:))
            let tc = DigimonSpriteFrames.bodyFrame0(for: toAsset, mirrored: mirror)
            let tw = tc.flatMap(DigimonSpriteFrames.whiteSilhouette(from:))
            DispatchQueue.main.async {
                fromColor = fc
                fromWhite = fw
                toColor = tc
                toWhite = tw
            }
        }
    }
}

/// Standalone post-update popup window introducing the evolving Digimon desktop pet feature.
struct DigimonIntroView: View {
    @ObservedObject var model: AppModel
    let isPreview: Bool
    let onClose: () -> Void
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    @State private var thumbs: [String: NSImage] = [:]
    @State private var busy = false

    private struct StageCard: Identifiable {
        let id: String
        let name: String
        let nameEn: String
        let level: String
        let levelEn: String
        let accent: String
    }

    private let showcase: [StageCard] = [
        .init(id: "botamon", name: "黑球兽", nameEn: "Botamon", level: "幼年期Ⅰ", levelEn: "Baby I", accent: "#F5B82E"),
        .init(id: "koromon", name: "滚球兽", nameEn: "Koromon", level: "幼年期Ⅱ", levelEn: "Baby II", accent: "#F472B6"),
        .init(id: "agumon", name: "亚古兽", nameEn: "Agumon", level: "成长期", levelEn: "Rookie", accent: "#F59E0B"),
        .init(id: "greymon", name: "暴龙兽", nameEn: "Greymon", level: "成熟期", levelEn: "Champion", accent: "#EA580C"),
        .init(id: "metalgreymon", name: "机械暴龙兽", nameEn: "MetalGreymon", level: "完全体", levelEn: "Ultimate", accent: "#8B5CF6"),
        .init(id: "wargreymon", name: "战斗暴龙兽", nameEn: "WarGreymon", level: "究极体", levelEn: "Mega", accent: "#EAB308"),
        .init(id: "wargreymon-x", name: "战斗暴龙兽X", nameEn: "WarGreymon X", level: "究极体", levelEn: "Mega", accent: "#0EA5E9"),
    ]

    var body: some View {
        let lang = interfaceLanguage
        let alreadyEnabled = model.digimonStatus?.enabled == true

        VStack(alignment: .leading, spacing: 16) {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 8) {
                    Text(L("全新桌宠"))
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(Palette.accent)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 2.5)
                        .background(Palette.accent.opacity(0.14), in: Capsule())
                    if isPreview {
                        Text("DEV")
                            .font(.system(size: 10, weight: .bold))
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(Color.primary.opacity(0.08), in: Capsule())
                    }
                }
                Text(L("数码兽进化桌宠登场"))
                    .font(.system(size: 20, weight: .bold))
                Text(L("随 AI 编程 Token 消耗，从幼年期Ⅰ黑球兽成长为究极体战斗暴龙兽，再解锁 X 抗体形态。"))
                    .font(AppFont.secondary)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }

            // 7-stage visual evolution showcase strip
            HStack(spacing: 3) {
                ForEach(Array(showcase.enumerated()), id: \.element.id) { idx, stage in
                    let stageAccent = DigimonVisual.accentColor(stage.accent)
                    VStack(spacing: 4) {
                        ZStack {
                            RoundedRectangle(cornerRadius: DesignTokens.radiusControl)
                                .fill(stageAccent.opacity(0.10))
                                .overlay(
                                    RoundedRectangle(cornerRadius: DesignTokens.radiusControl)
                                        .strokeBorder(stageAccent.opacity(0.28), lineWidth: 0.8)
                                )
                            if let img = thumbs[stage.id] {
                                Image(nsImage: img)
                                    .resizable()
                                    .interpolation(.high)
                                    .scaledToFit()
                                    .padding(4)
                            } else {
                                ProgressView().controlSize(.small)
                            }
                        }
                        .frame(width: 58, height: 62)
                        Text(lang == "en" ? stage.nameEn : stage.name)
                            .font(.system(size: 10, weight: .semibold))
                            .lineLimit(1)
                        Text(lang == "en" ? stage.levelEn : stage.level)
                            .font(.system(size: 9))
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                    .frame(maxWidth: .infinity)
                    if idx < showcase.count - 1 {
                        Image(systemName: "chevron.right")
                            .font(.system(size: 8.5, weight: .semibold))
                            .foregroundStyle(.tertiary)
                            .padding(.bottom, 22)
                    }
                }
            }
            .padding(10)
            .background(Color.primary.opacity(0.03), in: RoundedRectangle(cornerRadius: DesignTokens.radiusCard))

            VStack(alignment: .leading, spacing: 10) {
                introRow(
                    icon: "sparkles",
                    title: L("达到进化 Token 闪耀白光提示"),
                    detail: L("累计消耗达到进化条件时，桌宠边缘将闪烁白光并在身旁提示可进化；点击进化即可观看变白塑形动画。")
                )
                introRow(
                    icon: "arrow.forward.circle.fill",
                    title: L("未进化前的 Token 完整计入下阶段"),
                    detail: L("即使暂缓进化，期间继续消耗的 Token 也会自动顺延计入下一进化阶段，不会浪费任何进度。")
                )
                introRow(
                    icon: "flame.fill",
                    title: L("工作状态联动招牌技能动作"),
                    detail: L("AI 进行中、执行工具、思考中时自动释放小型火焰、超级火焰、千兆破坏炮、盖亚能量炮等招牌技能。")
                )
            }

            Divider()

            HStack {
                if !alreadyEnabled {
                    Text(L("开启后随时可在「配置 › 桌宠配置」切回原桌宠。"))
                        .font(AppFont.caption)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                } else {
                    Text(L("你已启用数码兽桌宠，可在「桌宠配置」中查看进化进度与已解锁形态。"))
                        .font(AppFont.caption)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 12)
                if alreadyEnabled {
                    Button(L("前往桌宠配置")) {
                        Task {
                            if !isPreview { await model.dismissDigimonIntro() }
                            onClose()
                            model.openSettings(.init(category: "pets"))
                        }
                    }
                    Button(L("开始使用")) {
                        Task {
                            if !isPreview { await model.dismissDigimonIntro() }
                            onClose()
                        }
                    }
                    .buttonStyle(.aieyesPrimary)
                    .keyboardShortcut(.defaultAction)
                } else {
                    Button(L("暂不切换")) {
                        Task {
                            if !isPreview { await model.dismissDigimonIntro() }
                            onClose()
                        }
                    }
                    .disabled(busy)
                    Button(busy ? L("切换中…") : L("立即切换为数码兽")) {
                        busy = true
                        Task {
                            await model.configureDigimon(enabled: true, introSeen: isPreview ? nil : true)
                            busy = false
                            onClose()
                        }
                    }
                    .buttonStyle(.aieyesPrimary)
                    .keyboardShortcut(.defaultAction)
                    .disabled(busy)
                }
            }
        }
        .padding(DesignTokens.dialogPadding)
        .frame(width: 600)
        .font(AppFont.body)
        .aieyesAccent()
        .task {
            for stage in showcase {
                if let asset = await model.loadDigimonStageAsset(lineId: "agumon", stageId: stage.id) {
                    let img: NSImage? = await Task.detached(priority: .utility) {
                        guard let cg = DigimonSpriteFrames.bodyFrame0(for: asset) else { return nil }
                        return NSImage(cgImage: cg, size: NSSize(width: cg.width, height: cg.height))
                    }.value
                    if let img { thumbs[stage.id] = img }
                }
            }
        }
    }

    private func introRow(icon: String, title: String, detail: String) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: icon)
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(Palette.accent)
                .frame(width: 22, height: 22)
                .background(Palette.accent.opacity(0.12), in: RoundedRectangle(cornerRadius: 6))
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.system(size: 12.5, weight: .semibold))
                Text(detail)
                    .font(AppFont.secondary)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

/// Digimon Pet controls inside Settings -> General -> Desktop Display.
private struct DigimonLineButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.contentShape(Rectangle()).opacity(configuration.isPressed ? 0.75 : 1)
    }
}

struct DigimonSettingsSection: View {
    @State private var stageWidth: CGFloat = 640
    private static let portraits: [String: NSImage] = {
        var images: [String: NSImage] = [:]
        for id in ["agumon", "tailmon", "gabumon", "omegamon"] {
            if let url = Bundle.main.url(forResource: "rookie-\(id)", withExtension: "png") {
                guard let image = NSImage(contentsOf: url) else { continue }
                images[id] = image
                if let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil),
                   let mask = DigimonSpriteFrames.silhouette(from: cg, black: true) {
                    images[id + "-locked"] = NSImage(cgImage: mask, size: image.size)
                }
            }
        }
        return images
    }()

    @ObservedObject var model: AppModel
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"

    var body: some View {
        let lang = interfaceLanguage
        let status = model.digimonStatus
        let enabled = status?.enabled == true
        let alwaysShow = status?.alwaysShowProgress ?? true

        VStack(alignment: .leading, spacing: 10) {
            if enabled, let status {
                Toggle(
                    L("常态显示进化进度"),
                    isOn: Binding(
                        get: { alwaysShow },
                        set: { next in Task { await model.configureDigimon(alwaysShowProgress: next) } }
                    )
                )
                .disabled(model.digimonBusy)
                let accent = DigimonVisual.accentColor(status.accentHex)
                VStack(alignment: .leading, spacing: 8) {
                    if let lines = status.availableLines, lines.count > 1 {
                        lineTasks(lines, status: status, language: lang)
                        Divider().padding(.vertical, 1)
                    }

                    HStack {
                        Text(status.localizedLineName(lang))
                            .font(.system(size: 13, weight: .semibold))
                        Text("\(status.localizedStageLevel(lang)) · \(status.localizedStageName(lang))")
                            .font(AppFont.secondary)
                            .foregroundStyle(accent)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(accent.opacity(0.12), in: Capsule())
                        Spacer()
                        Text(L("累计 {0} Token", DigimonVisual.compactTokens(status.lifetimeTokens)))
                            .font(AppFont.secondary)
                            .monospacedDigit()
                            .foregroundStyle(.secondary)
                    }

                    ProgressView(value: min(1, max(0, status.progress)))
                        .tint(accent)

                    if status.isEvolveReady, let targetName = status.localizedEvolveTargetName(lang) {
                        HStack(spacing: 8) {
                            Image(systemName: "sparkles")
                                .foregroundStyle(accent)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(L("已达到进化条件：可进化为 {0}", targetName))
                                    .font(.system(size: 12, weight: .semibold))
                                if let overflow = status.overflowTokens, overflow > 0 {
                                    Text(L("进化前多消耗的 {0} Token 将自动计入下一阶段进度", DigimonVisual.compactTokens(overflow)))
                                        .font(AppFont.caption)
                                        .foregroundStyle(.secondary)
                                }
                            }
                            Spacer(minLength: 8)
                            Button(L("立即进化")) {
                                Task { await model.evolveDigimon() }
                            }
                            .buttonStyle(.aieyesPrimary)
                            .controlSize(.small)
                            .disabled(model.digimonBusy || model.live.digimonEvolutionSequence != nil)
                        }
                        .padding(8)
                        .background(accent.opacity(0.11), in: RoundedRectangle(cornerRadius: DesignTokens.radiusControl))
                        .overlay(
                            RoundedRectangle(cornerRadius: DesignTokens.radiusControl)
                                .strokeBorder(accent.opacity(0.35))
                        )
                    } else if let nextThreshold = status.nextThreshold {
                        Text(L("下一进化阶段阈值 {0} · 还差 {1} Token", DigimonVisual.compactTokens(nextThreshold), DigimonVisual.compactTokens(status.tokensToNext)))
                            .font(AppFont.secondary)
                            .monospacedDigit()
                            .foregroundStyle(.secondary)
                    } else {
                        Text(L("已达到最高形态：究极体"))
                            .font(AppFont.secondary)
                            .foregroundStyle(accent)
                    }

                    let devMode = status.devMode == true
                    let unlockedStages = status.stages.filter(\.unlocked)
                    let selectableStages = devMode ? status.stages : unlockedStages
                    Picker(
                        L("形态展示"),
                        selection: Binding(
                            get: {
                                if let preview = status.previewStage, selectableStages.contains(where: { $0.index == preview }) {
                                    return preview
                                }
                                return -1
                            },
                            set: { value in
                                Task { await model.configureDigimon(previewStage: value < 0 ? nil : value, updatePreview: true) }
                            }
                        )
                    ) {
                        Text(L("跟随 Token 自动进化")).tag(-1)
                        ForEach(selectableStages) { stage in
                            let suffix = !stage.unlocked && devMode ? " · " + L("调试预览") : ""
                            Text("\(stage.localizedLevel(lang)) · \(stage.localizedName(lang))（\(DigimonVisual.compactTokens(stage.threshold))\(suffix)）")
                                .tag(stage.index)
                        }
                    }
                    .disabled(model.digimonBusy)

                    Text(
                        devMode
                            ? L("全部阶段（调试预览 · {0}/{1} 已解锁）", unlockedStages.count, status.stages.count)
                            : L("已解锁阶段（{0}/{1}）", unlockedStages.count, status.stages.count)
                    )
                    .font(AppFont.secondary)
                    .foregroundStyle(.secondary)

                    let stageCount = max(1, min(status.stages.count, Int((stageWidth + 5) / 81)))
                    LazyVGrid(columns: Array(repeating: GridItem(.flexible(minimum: 0), spacing: 5), count: stageCount), spacing: 5) {
                        ForEach(status.stages) { stage in
                            if !devMode && !stage.unlocked {
                                lockedStageTile(stage, language: lang)
                            } else {
                                let stageAccent = DigimonVisual.accentColor(stage.accentHex)
                                Button {
                                    let target: Int? = stage.index == status.naturalStageIndex ? nil : stage.index
                                    Task { await model.configureDigimon(previewStage: target, updatePreview: true) }
                                } label: {
                                    VStack(spacing: 3) {
                                        HStack(spacing: 2) {
                                            Text(stage.localizedLevel(lang))
                                                .font(.system(size: 10, weight: .semibold))
                                                .foregroundStyle(stage.unlocked || stage.active ? stageAccent : .secondary)
                                            if !stage.unlocked && devMode {
                                                Text("DEV").font(.system(size: 8, weight: .bold)).foregroundStyle(Palette.accent)
                                            }
                                        }
                                        Text(stage.localizedName(lang))
                                            .font(.system(size: 12, weight: .semibold))
                                            .foregroundStyle(stage.unlocked || stage.active ? .primary : .secondary)
                                            .help(stage.localizedName(lang))
                                        Text(stage.threshold == 0 ? L("初始") : DigimonVisual.compactTokens(stage.threshold))
                                            .font(.system(size: 10)).monospacedDigit().foregroundStyle(.secondary)
                                    }
                                    .lineLimit(1).minimumScaleFactor(0.72)
                                    .padding(.horizontal, 3).padding(.vertical, 7)
                                    .frame(maxWidth: .infinity)
                                    .background(
                                        stage.active
                                            ? stageAccent.opacity(0.11)
                                            : Color.primary.opacity(stage.unlocked ? 0.035 : 0.015),
                                        in: RoundedRectangle(cornerRadius: DesignTokens.radiusControl)
                                    )
                                    .overlay(
                                        RoundedRectangle(cornerRadius: DesignTokens.radiusControl)
                                            .strokeBorder(stage.active ? stageAccent.opacity(0.45) : Palette.cardBorder.opacity(0.35))
                                    )
                                }
                                .buttonStyle(.plain)
                                .disabled(model.digimonBusy)
                            }
                        }
                    }

                    .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { stageWidth = $0 }

                    if devMode, let devAnims = status.devAnimations, !devAnims.isEmpty {
                        Divider().padding(.vertical, 2)
                        VStack(alignment: .leading, spacing: 8) {
                            HStack(spacing: 6) {
                                Text("DEV")
                                    .font(.system(size: 9.5, weight: .bold))
                                    .foregroundStyle(Palette.accent)
                                    .padding(.horizontal, 5)
                                    .padding(.vertical, 1.5)
                                    .background(Palette.accent.opacity(0.14), in: Capsule())
                                Text(L("开发调试 · 进化与动画"))
                                    .font(.system(size: 12, weight: .semibold))
                                Spacer()
                                if let idx = model.digimonDevAnimIndex, devAnims.indices.contains(idx) {
                                    Text("\(L(devAnims[idx].label)) (\(idx + 1)/\(devAnims.count))")
                                        .font(AppFont.secondary)
                                        .monospacedDigit()
                                        .foregroundStyle(accent)
                                }
                            }

                            HStack(spacing: 8) {
                                Button(status.devEvolvePrompt == true ? L("取消可进化提示") : L("模拟可进化提示")) {
                                    Task { await model.toggleDigimonDevEvolvePrompt() }
                                }
                                .controlSize(.small)
                                .disabled(model.digimonBusy)

                                Button(L("测试进化动画")) {
                                    Task { await model.evolveDigimon(devSimulate: true) }
                                }
                                .controlSize(.small)
                                .disabled(model.digimonBusy || model.live.digimonEvolutionSequence != nil)

                                Button(L("预览更新介绍弹窗")) {
                                    model.showDigimonIntro?(true)
                                }
                                .controlSize(.small)
                            }

                            HStack(spacing: 12) {
                                Toggle(
                                    L("循环播放全部动画"),
                                    isOn: Binding(
                                        get: { model.digimonDevLoopAll },
                                        set: { model.setDigimonDevLoop($0) }
                                    )
                                )
                                if model.digimonDevLoopAll {
                                    Toggle(
                                        L("同时自动轮换全部数码兽"),
                                        isOn: $model.digimonDevCycleStages
                                    )
                                }
                                Spacer(minLength: 0)
                                if model.digimonDevAnimIndex != nil {
                                    Button(L("恢复真实状态")) {
                                        model.stopDigimonDevPreview()
                                    }
                                    .controlSize(.small)
                                }
                            }

                            LazyVGrid(columns: [GridItem(.adaptive(minimum: 118), spacing: 6)], spacing: 6) {
                                ForEach(Array(devAnims.enumerated()), id: \.offset) { idx, anim in
                                    let selected = model.digimonDevAnimIndex == idx
                                    Button {
                                        model.selectDigimonDevAnimation(selected ? nil : idx)
                                    } label: {
                                        HStack(spacing: 4) {
                                            if anim.vfx != nil {
                                                Image(systemName: "sparkles")
                                                    .font(.system(size: 9.5, weight: .semibold))
                                                    .foregroundStyle(selected ? accent : .secondary)
                                            }
                                            Text(L(anim.label))
                                                .font(.system(size: 11, weight: selected ? .semibold : .regular))
                                                .lineLimit(1)
                                            Spacer(minLength: 0)
                                        }
                                        .padding(.horizontal, 8)
                                        .padding(.vertical, 5)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                        .background(
                                            selected ? accent.opacity(0.14) : Color.primary.opacity(0.035),
                                            in: RoundedRectangle(cornerRadius: DesignTokens.radiusControl)
                                        )
                                        .overlay(
                                            RoundedRectangle(cornerRadius: DesignTokens.radiusControl)
                                                .strokeBorder(selected ? accent.opacity(0.5) : Palette.cardBorder.opacity(0.3))
                                        )
                                    }
                                    .buttonStyle(.plain)
                                }
                            }
                        }
                    }
                }
                .padding(10)
                .background(Color.primary.opacity(0.025), in: RoundedRectangle(cornerRadius: DesignTokens.radiusControl))
            }
        }
    }

    private func lockedStageTile(_ stage: DigimonStageSummary, language: String) -> some View {
        VStack(spacing: 3) {
            Text("🔒 " + stage.localizedLevel(language)).fontWeight(.semibold)
            Text(verbatim: "???").fontWeight(.semibold)
            Text(DigimonVisual.compactTokens(stage.threshold)).monospacedDigit()
        }
        .font(AppFont.caption).foregroundStyle(.secondary)
        .lineLimit(1).minimumScaleFactor(0.72)
        .padding(.horizontal, 3).padding(.vertical, 7)
        .frame(maxWidth: .infinity)
        .overlay(RoundedRectangle(cornerRadius: DesignTokens.radiusControl)
            .strokeBorder(Color.secondary, style: StrokeStyle(lineWidth: DesignTokens.borderWidth, dash: [4, 3])))
        .opacity(0.7)
        .accessibilityElement(children: .combine)
    }

    private func lineBadge(_ label: String, color: Color) -> some View {
        Text(label).font(AppFont.caption.weight(.medium)).foregroundStyle(color)
            .padding(.horizontal, 6).padding(.vertical, 1)
            .background(color.opacity(DesignTokens.controlTintOpacity), in: Capsule())
    }

    private func unlockRequirements(for line: DigimonLineSummary, lines: [DigimonLineSummary],
                                    currentLineId: String, language: String) -> some View {
        VStack(spacing: 2) {
            if line.id == "omegamon" {
                let agumon = lines.first { $0.id == "agumon" }?.reachedMega == true
                let gabumon = lines.first { $0.id == "gabumon" }?.reachedMega == true
                Text(L("亚古兽究极体 {0}", agumon ? "✓" : "○"))
                Text(L("加布兽究极体 {0}", gabumon ? "✓" : "○"))
            } else {
                // Every started regular line gates the next one, even while displaying a fusion.
                let started = lines.filter { $0.id != "omegamon" && $0.evolvedStage != nil }
                ForEach(started) { source in
                    if let stage = source.evolvedStage, let mega = source.megaStage, mega > 0 {
                        Text(started.count == 1 && source.id == currentLineId
                            ? L("当前线达究极体 ({0}/{1})", min(stage, mega), mega)
                            : L("{0}达究极体 ({1}/{2})", source.localizedName(language), min(stage, mega), mega))
                    }
                }
            }
        }
        .font(AppFont.caption).monospacedDigit().foregroundStyle(.secondary)
        .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
    }

    private func lineTasks(_ lines: [DigimonLineSummary], status: DigimonStatus, language: String) -> some View {
        let currentLineId = status.lineId
        let target = status.trainingLineId ?? currentLineId
        let candidates = lines.filter { $0.state == .inProgress || $0.state == .available || $0.id == target }
        let display = VStack(alignment: .leading, spacing: 6) {
            HStack {
                Label(L("桌面外观"), systemImage: "desktopcomputer")
                Text(language == "en" ? status.stageNameEn : status.stageName).fontWeight(.semibold)
            }.font(AppFont.body)

            LazyVGrid(columns: Array(repeating: GridItem(.flexible(minimum: 0), spacing: 6), count: lines.count), spacing: 6) {
                ForEach(lines) { line in
                    let isActive = line.id == currentLineId
                    let canStart = line.state == .available
                    Button {
                        guard !isActive else { return }
                        Task {
                            if canStart {
                                await model.configureDigimon(startLineId: line.id)
                            } else {
                                await model.configureDigimon(lineId: line.id)
                            }
                        }
                    } label: {
                        VStack(spacing: 3) {
                            if let portrait = Self.portraits[line.state == .locked ? line.id + "-locked" : line.id] {
                                Image(nsImage: portrait)
                                    .renderingMode(.original)
                                    .resizable().scaledToFit().frame(width: 60, height: 60)
                                    .accessibilityHidden(true)
                            }
                            Text(L("{0}进化路线", line.localizedName(language)))
                                .multilineTextAlignment(.center)
                                .fontWeight(isActive ? .semibold : .regular)
                            if isActive { lineBadge(L("展示中"), color: Palette.accent) }
                            if line.id == target { lineBadge(L("吸收 Token"), color: Palette.ok) }
                            if line.state == .locked {
                                unlockRequirements(for: line, lines: lines, currentLineId: currentLineId, language: language)
                            }
                            if let state = line.state {
                                if (!isActive && line.id != target) || state != .inProgress {
                                    Text(state.label).font(AppFont.caption).foregroundStyle(.secondary)
                                }
                            }
                        }
                        .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(DigimonLineButtonStyle())
                    .padding(.vertical, 7)
                    .background(isActive ? Palette.accent.opacity(0.12) : Color.primary.opacity(0.025), in: RoundedRectangle(cornerRadius: DesignTokens.radiusControl))
                    .overlay(RoundedRectangle(cornerRadius: DesignTokens.radiusControl)
                        .strokeBorder(isActive ? Palette.accent : Palette.cardBorder.opacity(0.45), lineWidth: isActive ? 2 : 1)
                        .allowsHitTesting(false))
                    .accessibilityAddTraits(isActive ? .isSelected : [])
                    .disabled(line.state == .locked || model.digimonBusy || model.live.digimonEvolutionSequence != nil)
                }
            }
            if let fusion = lines.first(where: { $0.id == "omegamon" }) {
                Text(fusion.localizedDescription(language))
                    .font(AppFont.caption).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        return VStack(alignment: .leading, spacing: 8) {
            display
            Divider()
            let selector = HStack(spacing: 8) {
                Label(L("Token 培养对象"), systemImage: "bolt.fill").foregroundStyle(Palette.ok)
                if candidates.count > 1 {
                    Picker(L("Token 培养对象"), selection: Binding(
                        get: { target },
                        set: { id in Task { await model.configureDigimon(trainingLineId: id) } }
                    )) {
                        ForEach(candidates) { line in
                            let name = line.localizedName(language)
                            Text(line.state == .available ? L("开启并培养 {0}", name) : name)
                                .tag(line.id).disabled(line.state == .completed)
                        }
                    }.labelsHidden().fixedSize()
                    .disabled(model.digimonBusy || model.live.digimonEvolutionSequence != nil)
                    .help(L("新增 Token 只计入所选数码兽，切换外观不影响培养对象。"))
                } else if let line = candidates.first {
                    Text(line.localizedName(language)).fontWeight(.medium)
                }
            }
            let progress = HStack(spacing: 8) {
                let earned = status.trainingTokens ?? status.lifetimeTokens
                Text(DigimonVisual.compactTokens(earned) + " Token").fontWeight(.semibold).monospacedDigit()
                if status.trainingCanEvolve == true {
                    Text(L("可进化")).stateLabel(Palette.ok)
                } else if let left = status.trainingTokensToNext {
                    Text(L("距下一阶段还差 {0}", DigimonVisual.compactTokens(left))).foregroundStyle(.secondary)
                }
            }
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 14) { selector; progress }.fixedSize()
                VStack(alignment: .leading, spacing: 5) { selector; progress }
            }.font(AppFont.body).padding(.vertical, 3)
        }

    }
}
