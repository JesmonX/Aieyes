import AppKit
import SwiftUI

struct DigimonStageSkills: Decodable, Equatable {
    var working: String
    var workingEn: String
    var tool: String
    var toolEn: String
    var thinking: String
    var thinkingEn: String

    func localizedWorking(_ lang: String) -> String { lang == "en" ? workingEn : working }
    func localizedTool(_ lang: String) -> String { lang == "en" ? toolEn : tool }
    func localizedThinking(_ lang: String) -> String { lang == "en" ? thinkingEn : thinking }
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

struct DigimonStatus: Decodable, Equatable {
    var enabled: Bool
    var lineId: String
    var lineName: String
    var lineNameEn: String
    var alwaysShowProgress: Bool
    var previewStage: Int? = nil
    var lifetimeTokens: Double
    var naturalStageIndex: Int
    var activeStageIndex: Int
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

    func localizedStageName(_ lang: String) -> String { lang == "en" ? stageNameEn : stageName }
    func localizedStageLevel(_ lang: String) -> String { lang == "en" ? stageLevelEn : stageLevel }
    func localizedNextStageName(_ lang: String) -> String? { lang == "en" ? nextStageNameEn : nextStageName }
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

            if let nextThreshold = status.nextThreshold, let nextName = status.localizedNextStageName(lang) {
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

/// Experimental Digimon Pet controls inside Settings -> General -> Desktop Display.
struct DigimonSettingsSection: View {
    @ObservedObject var model: AppModel
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"

    var body: some View {
        let lang = interfaceLanguage
        let status = model.digimonStatus
        let enabled = status?.enabled == true
        let alwaysShow = status?.alwaysShowProgress ?? true

        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Toggle(
                    L("数码兽桌宠（实验性）"),
                    isOn: Binding(
                        get: { model.digimonStatus?.enabled == true },
                        set: { next in Task { await model.configureDigimon(enabled: next) } }
                    )
                )
                .disabled(model.digimonBusy)
                HelpNote(
                    title: L("数码兽桌宠"),
                    text: L("实验性功能：将桌宠替换为可随累计 Token 消耗进化的数码兽（亚古兽进化系，随累计 Token 逐步解锁各进化阶段，累计 10B Token 达成究极体）。关闭后恢复原桌宠。")
                )
            }

            if let error = model.digimonError {
                ErrorNotice(message: error)
            }

            if enabled, let status {
                Toggle(
                    L("常态显示进化进度"),
                    isOn: Binding(
                        get: { alwaysShow },
                        set: { next in Task { await model.configureDigimon(alwaysShowProgress: next) } }
                    )
                )
                .disabled(model.digimonBusy)
                Text(L("开启后右侧常态保留细微进度条，悬停桌宠查看当前形态、剩余 Token 与当前技能。"))
                    .font(AppFont.secondary)
                    .foregroundStyle(.secondary)

                let accent = DigimonVisual.accentColor(status.accentHex)
                VStack(alignment: .leading, spacing: 8) {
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

                    if let nextThreshold = status.nextThreshold {
                        Text(L("下一进化阶段阈值 {0} · 还差 {1} Token", DigimonVisual.compactTokens(nextThreshold), DigimonVisual.compactTokens(status.tokensToNext)))
                            .font(AppFont.secondary)
                            .monospacedDigit()
                            .foregroundStyle(.secondary)
                    } else {
                        Text(L("已达到最高形态：究极体"))
                            .font(AppFont.secondary)
                            .foregroundStyle(accent)
                    }

                    let unlockedStages = status.stages.filter(\.unlocked)
                    Picker(
                        L("形态展示"),
                        selection: Binding(
                            get: {
                                if let preview = status.previewStage, unlockedStages.contains(where: { $0.index == preview }) {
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
                        ForEach(unlockedStages) { stage in
                            Text("\(stage.localizedLevel(lang)) · \(stage.localizedName(lang))（\(DigimonVisual.compactTokens(stage.threshold))）")
                                .tag(stage.index)
                        }
                    }
                    .disabled(model.digimonBusy)

                    Text(L("已解锁阶段（{0}/{1}）", unlockedStages.count, status.stages.count))
                        .font(AppFont.secondary)
                        .foregroundStyle(.secondary)

                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 148), spacing: 8)], spacing: 8) {
                        ForEach(unlockedStages) { stage in
                            let stageAccent = DigimonVisual.accentColor(stage.accentHex)
                            VStack(alignment: .leading, spacing: 3) {
                                HStack(spacing: 4) {
                                    Text(stage.localizedLevel(lang))
                                        .font(.system(size: 10, weight: .semibold))
                                        .foregroundStyle(stage.unlocked ? stageAccent : .secondary)
                                    Spacer()
                                    Text(stage.threshold == 0 ? L("初始") : DigimonVisual.compactTokens(stage.threshold))
                                        .font(.system(size: 10))
                                        .monospacedDigit()
                                        .foregroundStyle(.secondary)
                                }
                                Text(stage.localizedName(lang))
                                    .font(.system(size: 12, weight: .semibold))
                                    .foregroundStyle(stage.unlocked || stage.active ? .primary : .secondary)
                                Text("\(stage.skills.localizedWorking(lang)) · \(stage.skills.localizedTool(lang))")
                                    .font(.system(size: 10))
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }
                            .padding(8)
                            .frame(maxWidth: .infinity, alignment: .leading)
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
                    }
                }
                .padding(10)
                .background(Color.primary.opacity(0.025), in: RoundedRectangle(cornerRadius: DesignTokens.radiusControl))
            }
        }
        .task { await model.loadDigimonStatus() }
    }
}
