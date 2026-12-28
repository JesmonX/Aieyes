import SwiftUI

/// Two stacked coins for credit and balance lines, so the mark never reads as a copyright sign.
/// Drawn in the current foreground style.
struct CoinMark: View {
    var size: CGFloat = 13
    var body: some View {
        Canvas { context, canvas in
            let line: CGFloat = 1.1, coin = canvas.width * 0.74
            let front = CGRect(x: 0, y: 0, width: coin, height: coin).insetBy(dx: line / 2, dy: line / 2)
            let back = CGRect(x: canvas.width - coin, y: canvas.height - coin, width: coin, height: coin).insetBy(dx: line / 2, dy: line / 2)
            var behind = context
            // The coin behind is hidden where the front coin covers it.
            behind.clip(to: Path { path in path.addRect(CGRect(origin: .zero, size: canvas)); path.addEllipse(in: front.insetBy(dx: -line, dy: -line)) }, style: FillStyle(eoFill: true))
            behind.stroke(Path(ellipseIn: back), with: .foreground, lineWidth: line)
            context.stroke(Path(ellipseIn: front), with: .foreground, lineWidth: line)
            context.stroke(Path(ellipseIn: front.insetBy(dx: coin * 0.24, dy: coin * 0.24)), with: .foreground, lineWidth: line * 0.8)
        }.frame(width: size, height: size).accessibilityHidden(true)
    }
}

/// Linear width allocator with a non-overflowing minimum floor so positive segments stay visible
/// without clipping the trailing segment when small slices clamp to `minWidth`.
enum StackedSegmentLayout {
    static func widths(values: [Double], totalWidth: CGFloat, spacing: CGFloat, minWidth: CGFloat = 2) -> [CGFloat] {
        let positive = values.enumerated().compactMap { index, value -> (Int, Double)? in
            guard value.isFinite, value > 0 else { return nil }
            return (index, value)
        }
        var result = Array(repeating: CGFloat(0), count: values.count)
        guard !positive.isEmpty, totalWidth > 0 else { return result }
        let available = max(0, totalWidth - spacing * CGFloat(positive.count - 1))
        guard available > 0 else { return result }

        let floorWidth = min(max(0, minWidth), available / CGFloat(positive.count))
        var fixed = Array(repeating: false, count: positive.count)
        var remaining = available

        while true {
            var sum = 0.0
            for (idx, item) in positive.enumerated() where !fixed[idx] { sum += item.1 }
            var changed = false
            for (idx, item) in positive.enumerated() where !fixed[idx] {
                let proposed = sum > 0 ? remaining * CGFloat(item.1 / sum) : 0
                if proposed < floorWidth {
                    result[item.0] = floorWidth
                    fixed[idx] = true
                    remaining = max(0, remaining - floorWidth)
                    changed = true
                }
            }
            if !changed {
                for (idx, item) in positive.enumerated() where !fixed[idx] {
                    result[item.0] = sum > 0 ? remaining * CGFloat(item.1 / sum) : 0
                }
                break
            }
        }
        return result
    }
}

/// Shared linear stacked bar used by the overview token summary, heatmap hover card, and day detail sheet.
struct StackedSegmentBar: View {
    struct Segment: Identifiable {
        let id: String
        let value: Double
        let color: Color
        var help: String? = nil
    }
    var segments: [Segment]
    var height: CGFloat = 6
    var spacing: CGFloat = 1
    var cornerRadius: CGFloat = 3
    var minSegmentWidth: CGFloat = 2
    var trackOpacity: Double = DesignTokens.progressTrackOpacity

    var body: some View {
        let active = segments.filter { $0.value.isFinite && $0.value > 0 }
        GeometryReader { proxy in
            let widths = StackedSegmentLayout.widths(
                values: active.map(\.value),
                totalWidth: proxy.size.width,
                spacing: spacing,
                minWidth: minSegmentWidth
            )
            HStack(spacing: spacing) {
                ForEach(Array(active.enumerated()), id: \.element.id) { idx, segment in
                    let rect = Rectangle().fill(segment.color).frame(width: widths[idx])
                    if let help = segment.help {
                        rect.help(help)
                    } else {
                        rect
                    }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
            .background(Color.primary.opacity(trackOpacity))
            .clipShape(RoundedRectangle(cornerRadius: cornerRadius))
        }
        .frame(height: height)
    }
}

/// What today's tokens are made of: one bar of input, output, cache reads (and cache writes when
/// there are any), with each part's value and the read hit rate beside it. Uses the active chart
/// palette with fixed part slots matching the Web overview and heatmap views.
struct TokenComposition: View {
    var tokens: Tokens
    var barWidth: CGFloat = 180
    private struct Part: Identifiable { let id: String, slot: Int, label: String, value: Double }
    private var parts: [Part] {
        [Part(id: "input", slot: 0, label: L("输入"), value: tokens.input),
         Part(id: "output", slot: 1, label: L("输出"), value: tokens.output),
         Part(id: "cacheRead", slot: 2, label: L("缓存读取"), value: tokens.cacheRead)]
            + (tokens.cacheWrite > 0 ? [Part(id: "cacheWrite", slot: 3, label: L("缓存写入"), value: tokens.cacheWrite)] : [])
    }
    @AppStorage("appearance.chartPalette") private var chartPalette = "classic"
    @AppStorage("appearance.chartContrast") private var chartContrast = "high"
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage
        let parts = parts
        let partColors = Palette.tokenPartColors(preset: chartPalette, contrast: chartContrast)
        let segments = parts.map { part in
            StackedSegmentBar.Segment(
                id: part.id,
                value: part.value,
                color: partColors[part.slot % partColors.count],
                help: "\(part.label) · \(String(format: "%.0f Token", max(0, part.value)))"
            )
        }
        FlowLayout(spacing: 12) {
            StackedSegmentBar(segments: segments, height: 6, spacing: 1, cornerRadius: 3, minSegmentWidth: 2)
                .frame(width: barWidth).padding(.vertical, 5).accessibilityHidden(true)
            ForEach(parts) { part in
                HStack(spacing: 5) {
                    RoundedRectangle(cornerRadius: 2).fill(partColors[part.slot % partColors.count]).frame(width: 8, height: 8)
                    Text(part.label).foregroundStyle(.secondary)
                    Text(Format.compact(part.value)).monospacedDigit().numericTransition(value: part.value)
                }.fixedSize().help("\(part.label) · \(String(format: "%.0f Token", max(0, part.value)))")
            }
            HStack(spacing: 5) {
                Text(L("读取命中率")).foregroundStyle(.secondary)
                Text(Format.percent(tokens.cacheRate.map { $0 * 100 })).monospacedDigit()
            }.fixedSize().help(L("读取命中率 = 缓存读取 ÷（普通输入 + 缓存读取 + 缓存写入）"))
        }.font(AppFont.caption)
            .accessibilityElement(children: .combine)
    }
}

/// Quota valuations that are still collecting samples: what is happening, what to do, and where to look.
struct SamplingNotice: View {
    var count: Int
    var attention = false
    var open: () -> Void
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage
        let message = VStack(alignment: .leading, spacing: 3) {
            Text(L("{0} 项额度估值还在采样", count)).font(.system(size: DesignTokens.fontSecondary, weight: DesignTokens.weightStrong))
            Text(L("估值把剩余额度折算成 API 等价金额。继续正常使用即可，额度出现变化后自动显示。"))
                .font(AppFont.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        }
        let link = Button(action: open) {
            HStack(spacing: 3) { Text(L("查看采样状态")); Image(systemName: "chevron.right").font(AppFont.caption) }.font(AppFont.secondary)
        }.buttonStyle(.plain).foregroundStyle(Palette.accent).fixedSize()
        HStack(alignment: .center, spacing: 10) {
            Circle().fill(attention ? Palette.warn : Color.secondary).frame(width: 7, height: 7).accessibilityHidden(true)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 12) { message; Spacer(minLength: 8); link }
                VStack(alignment: .leading, spacing: 6) { message; link }
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: DesignTokens.radiusOverlay))
        .accessibilityElement(children: .contain)
    }
}

/// Every address of a host under its name. The tooltip names the interface; a click copies the address.
struct HostAddressChips: View {
    @State private var hovered: String?
    var addresses: [HostAddress]
    @State private var copied: String?
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage
        FlowLayout(spacing: 4) {
            ForEach(addresses, id: \.self) { item in
                Button { copy(item.address) } label: {
                    HStack(spacing: 3) {
                        if copied == item.address { Image(systemName: "checkmark").foregroundStyle(Palette.ok).accessibilityHidden(true) }
                        Text(copied == item.address ? L("已复制") : item.address).monospacedDigit().lineLimit(1)
                        Image(systemName: "doc.on.doc").opacity(hovered == item.address && copied != item.address ? 1 : 0).accessibilityHidden(true)
                    }
                    .font(AppFont.caption).foregroundStyle(.secondary)
                    .padding(.horizontal, 6).padding(.vertical, 2)
                    .background(Color.primary.opacity(0.05), in: Capsule())
                    .overlay(Capsule().strokeBorder(Color.primary.opacity(0.1)))
                    .contentShape(Capsule())
                }.buttonStyle(.plain)
                    .onHover { hovered = $0 ? item.address : nil }
                    .help(item.interface)
                    .accessibilityLabel(item.interface + " " + item.address)
                    .accessibilityHint(L("复制"))
            }
        }
    }
    private func copy(_ address: String) {
        guard Pasteboard.copy(address) else { return }
        withMotion(.fast) { copied = address }
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(AccountFocusStore.hold))
            if copied == address { withMotion(.fast) { copied = nil } }
        }
    }
}

/// One tag per machine an account can sign in on: where it is, and whether it is in use there.
struct AccountDeviceTags: View {
    enum State { case inUse, signedIn, signedOut, pending }
    struct Tag: Identifiable, Equatable { let id: String, name: String, state: State }
    var tags: [Tag]
    var accountName: String? = nil
    static func state(_ rows: [AccountDeviceStatus]) -> State {
        if rows.contains(where: { $0.current == true }) { return .inUse }
        if rows.isEmpty || rows.contains(where: { $0.current == nil || $0.credential == nil || $0.error != nil }) { return .pending }
        return rows.contains { $0.credential == true } ? .signedIn : .signedOut
    }
    static func label(_ state: State) -> String {
        switch state {
        case .inUse: return L("正在使用")
        case .signedIn: return L("已登录 · 未使用")
        case .signedOut: return L("未登录")
        case .pending: return L("状态待确认")
        }
    }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage
        FlowLayout(spacing: 6) {
            if let accountName {
                Text(accountName).font(AppFont.body.weight(.semibold)).lineLimit(2).truncationMode(.middle).help(accountName)
                    .frame(width: 185, alignment: .leading).padding(.vertical, 2)
            }
            ForEach(tags) { tag in
                let text = tag.name + " · " + Self.label(tag.state)
                HStack(spacing: 5) {
                    Image(systemName: tag.id == "local" ? "laptopcomputer" : "server.rack").foregroundStyle(.secondary).accessibilityHidden(true)
                    Text(text).lineLimit(1)
                    dot(tag.state)
                }
                .font(AppFont.secondary)
                .padding(.horizontal, 8).padding(.vertical, 5)
                .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius:6))
                .help(text).accessibilityElement(children: .ignore).accessibilityLabel(text)
            }
        }
    }
    @ViewBuilder private func dot(_ state: State) -> some View {
        switch state {
        case .inUse: Circle().fill(Palette.ok).frame(width: 6, height: 6)
        case .signedIn: Circle().fill(Color.secondary).frame(width: 6, height: 6)
        case .signedOut: Circle().strokeBorder(Color.secondary, lineWidth: 1).frame(width: 6, height: 6)
        case .pending: Circle().fill(Palette.warn).frame(width: 6, height: 6)
        }
    }
}
