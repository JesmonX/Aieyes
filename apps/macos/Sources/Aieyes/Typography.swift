import SwiftUI

enum AppFont {
    static let body = Font.system(size: DesignTokens.fontBody)
    static let caption = Font.system(size: DesignTokens.fontCaption)
    static let secondary = Font.system(size: DesignTokens.fontSecondary)
    static let section = Font.system(size: DesignTokens.fontSection, weight: DesignTokens.weightStrong)
    static let title = Font.system(size: DesignTokens.fontTitle, weight: DesignTokens.weightStrong)
}

// Readable at normal window scale. Keep state names visible even without colour.
extension View {
    func readingBlock(_ tint: Color = Palette.accent) -> some View {
        self.padding(12).frame(maxWidth: .infinity, alignment: .leading)
            .background(tint.opacity(0.065), in: RoundedRectangle(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).stroke(tint.opacity(0.18)))
    }
    func stateLabel(_ tint: Color) -> some View {
        self.font(AppFont.secondary.weight(.medium)).foregroundStyle(.primary)
            .padding(.horizontal, 9).padding(.vertical, 5)
            .background(tint.opacity(0.14), in: RoundedRectangle(cornerRadius: 6))
    }
}

struct ReadingBar: View {
    let value: Double
    var tint: Color = Palette.accent
    var body: some View {
        GeometryReader { g in
            ZStack(alignment: .leading) {
                Capsule().fill(Color.primary.opacity(0.12))
                Capsule().fill(tint).frame(width: g.size.width * min(1, max(0, value)))
            }
        }.frame(height: 7).accessibilityHidden(true)
    }
}
