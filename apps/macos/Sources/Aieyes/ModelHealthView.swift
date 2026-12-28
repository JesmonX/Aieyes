import SwiftUI

struct ModelHealthView: View {
    @SurfaceModel var appModel: AppModel
    private var calculating: Bool { appModel.dashboardPending || appModel.refreshStates["scan"]?.busy == true }
    @State private var cursor: Int?
    @State private var agent = ""
    @State private var manualModel: String?
    @AppStorage("appearance.chartPalette") private var palette = "classic"
    @AppStorage("appearance.chartContrast") private var contrast = "high"

    var body: some View {
        let dashboard = appModel.dashboard
        let report = dashboard.modelHealth
        let rows = report?.rows ?? []
        let agents = Set(rows.map(\.agent)).subtracting([""]).sorted()
        let data = rows.filter { $0.agent == agent }
        let models = Set(data.map(\.model)).sorted()
        let preferred = report?.defaultModels?[agent] ?? models.first { $0.lowercased() != "codex-auto-review" } ?? ""
        let model = manualModel ?? preferred
        let visible = data.filter { model.isEmpty || $0.model == model }
        let names = Dictionary(uniqueKeysWithValues: models.map { ($0, dashboard.modelName($0)) })
        let colors = Dictionary(uniqueKeysWithValues: models.map { ($0, Palette.model($0, preset: palette, contrast: contrast)) })
        FlowLayout(spacing: 10) {
            Picker("Agent", selection: Binding(get: { agent }, set: { next in
                agent = next
                manualModel = nil
            })) {
                Text(L("全部 Agent")).tag("")
                ForEach(agents, id: \.self) { Text(Format.provider($0)).tag($0) }
            }.labelsHidden()
            Picker(L("模型"), selection: Binding(get: { model }, set: { manualModel = $0 })) {
                Text(L("全部模型")).tag("")
                ForEach(models, id: \.self) { Text(names[$0] ?? $0).tag($0) }
            }.labelsHidden()
            Text(L("最近 30 天")).foregroundStyle(.secondary)
            if calculating {
                HStack(spacing: 5) {
                    ProgressView().controlSize(.small)
                    Text(L("计算中…")).foregroundStyle(.secondary)
                }
            }
        }
        .onChange(of: agents) {
            if !agent.isEmpty, !agents.contains(agent) {
                agent = ""
                manualModel = nil
            }
        }
        .onChange(of: models) {
            if let manualModel, !manualModel.isEmpty, !models.contains(manualModel) {
                self.manualModel = nil
            }
        }
        FlowLayout(spacing: 12) {
            ForEach(models.filter { model.isEmpty || model == $0 }, id: \.self) { key in
                HStack(spacing: 5) {
                    Circle().fill(colors[key] ?? .secondary).frame(width: 8, height: 8)
                    Text(names[key] ?? key)
                }
            }
        }.font(AppFont.secondary)
        if visible.contains(where: { $0.speed != nil || $0.ttft != nil || $0.throughput != nil }) {
        FlowLayout(spacing: 16) {
            HStack(spacing: 5) {
                Capsule().frame(width: 20, height: 3)
                Text("P50")
            }
            HStack(spacing: 5) {
                Rectangle().opacity(0.64).frame(width: 20, height: 1)
                Text(L("平均值"))
            }
            HStack(spacing: 5) {
                RoundedRectangle(cornerRadius: 2).opacity(0.46).frame(width: 18, height: 10)
                Text(L("P25–P75（纵轴范围）"))
            }
            HStack(spacing: 5) {
                RoundedRectangle(cornerRadius: 2).opacity(0.18).frame(width: 18, height: 10)
                Text("P10–P90")
            }
            HStack(spacing: 5) {
                Text("▲▼").accessibilityHidden(true)
                Text(L("越界均值"))
            }
            HStack(spacing: 5) {
                Path { path in
                    path.move(to: CGPoint(x: 0, y: 1))
                    path.addLine(to: CGPoint(x: 20, y: 1))
                }.stroke(style: StrokeStyle(lineWidth: 1.5, dash: [4, 4])).frame(width: 20, height: 2)
                Text(L("无样本日期"))
            }
        }.font(AppFont.caption).foregroundStyle(.secondary)
        } else {
            Text(L("需要有效的输出时长或首个 Token 时间记录，缺失计时不会按零计算。")).font(AppFont.secondary).foregroundStyle(.secondary)
        }
        Surface(title: L("输出速度") + " · tok/s") {
            HealthPlot(days: report?.days ?? [], rows: visible, metric: \.speed, names: names, colors: colors, calculating: calculating, cursor: $cursor)
        }.zIndex(2)
        Surface(title: L("首个 Token 等待时间") + " · TTFT (s)") {
            HealthPlot(days: report?.days ?? [], rows: visible, metric: \.ttft, names: names, colors: colors, calculating: calculating, cursor: $cursor)
        }.zIndex(1)
        if visible.contains(where: { $0.throughput != nil }) {
            Surface(title: L("含等待速度") + " · tok/s") {
                HealthPlot(days: report?.days ?? [], rows: visible, metric: \.throughput, names: names, colors: colors, calculating: calculating, cursor: $cursor)
            }
        }
    }
}

private struct HealthPlot: View {
    struct Point {
        let model: String
        let index: Int
        let stats: HealthStats
    }
    let days: [String]
    let rows: [HealthRow]
    let metric: KeyPath<HealthRow, HealthStats?>
    let names: [String: String]
    let colors: [String: Color]
    let calculating: Bool
    @Binding var cursor: Int?
    @State private var hover: CGPoint?
    @Environment(\.colorScheme) private var scheme

    private var isTTFT: Bool { metric == \HealthRow.ttft }
    private func number(_ raw: Double) -> String {
        let value = isTTFT ? raw / 1000 : raw
        let digits = isTTFT && value < 1 ? 2 : 1
        return value.formatted(.number.precision(.fractionLength(digits)))
    }

    var body: some View {
        let points = rows.compactMap { row -> Point? in
            guard let stats = row[keyPath: metric], let index = days.firstIndex(of: row.day) else { return nil }
            return Point(model: row.model, index: index, stats: stats)
        }
        if !points.isEmpty, days.count == 30 {
            let axis = axisRange(points)
            GeometryReader { proxy in
                let width = proxy.size.width
                let index = cursor.flatMap { days.indices.contains($0) ? $0 : nil }
                Canvas { ctx, size in draw(&ctx, size, points, index, axis) }
                .overlay(alignment: .topLeading) {
                    if let index, let hover {
                        let active = points.filter { $0.index == index }.sorted {
                            distance($0.stats, hover.y, axis) < distance($1.stats, hover.y, axis)
                        }
                        let cardWidth = min(320, width)
                        let left = hover.x > width / 2 ? hover.x - cardWidth - 15 : hover.x + 15
                        hoverCard(days[index], active, axis)
                            .frame(width: cardWidth)
                            .fixedSize(horizontal: false, vertical: true)
                            .offset(x: min(max(0, left), width - cardWidth), y: active.count > 1 ? -30 : 0)
                            .allowsHitTesting(false)
                    }
                }
                .contentShape(Rectangle())
                .onContinuousHover { phase in
                    switch phase {
                    case .active(let point):
                        if point.x >= 60 && point.x <= width - 18 && !days.isEmpty {
                            cursor = min(days.count-1,max(0,Int(((point.x-64)*CGFloat(days.count-1)/max(1,width-86)).rounded())))
                        }
                        hover = point.x >= 60 && point.x <= width - 18 ? point : nil
                    case .ended: hover = nil
                    }
                }
            }.frame(height: 218)
            if let index = cursor.flatMap({ days.indices.contains($0) ? $0 : nil }) ?? days.lastIndex(where: { day in rows.contains { $0.day == day && ($0.speed != nil || $0.ttft != nil || $0.throughput != nil) } }) {
                let active = points.filter { $0.index == index }
                FlowLayout(spacing: 12) {
                    Text(days[index]).font(AppFont.body)
                    Text("P50").stateLabel(Palette.accent)
                    if active.isEmpty { Text("—") }
                    ForEach(active.indices, id:\.self) { n in
                        let point = active[n]
                        HStack(spacing: 7) {
                            Text(names[point.model] ?? point.model).lineLimit(1).truncationMode(.middle)
                            Text(number(point.stats.p50) + (isTTFT ? " s" : " tok/s")).font(.system(size:19,weight:.semibold))
                        }
                    }
                }.monospacedDigit().readingBlock()
            }
        } else if !calculating {
            Text(L("暂无有效计时样本")).foregroundStyle(.secondary)
        }
    }

    private struct Axis {
        let low: Double
        let high: Double
        var step: Double { (high - low) / 4 }
        func y(_ v: Double) -> CGFloat {
            190 - 180 * ((min(max(v, low), high) - low) / (high - low))
        }
        func overflow(_ v: Double) -> Int { v > high ? 1 : (v < low ? -1 : 0) }
    }

    private func axisRange(_ points: [Point]) -> Axis {
        let low = points.map { $0.stats.p25 }.min() ?? 0
        let high = points.map { $0.stats.p75 }.max() ?? 0
        if high > low { return Axis(low: low, high: high) }
        // A single observation or identical quartiles still need a non-zero span.
        let pad = max(isTTFT ? 20 : 0.2, low * 0.05)
        return Axis(low: max(0, low - pad), high: high + pad)
    }

    private func distance(_ s: HealthStats, _ y: CGFloat, _ axis: Axis) -> Double {
        min(abs(axis.y(s.mean) - y), abs(axis.y(s.p50) - y))
    }

    private func hoverCard(_ day: String, _ active: [Point], _ axis: Axis) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(day).bold()
                Text(AieyesLocale.shortWeekday(for: day)).foregroundStyle(.secondary)
                Spacer()
                Text(isTTFT ? "TTFT (s)" : "tok/s").foregroundStyle(.secondary)
            }
            if active.isEmpty {
                Text(calculating ? L("计算中…") : L("暂无有效计时样本")).foregroundStyle(.secondary)
            }
            ForEach(Array(active.prefix(3)), id: \.model) { p in
                let s = p.stats
                let average = (s.mean > axis.high ? "▲ " : (s.mean < axis.low ? "▼ " : "")) + L("平均值") + " " + number(s.mean)
                Divider()
                HStack(spacing: 5) {
                    Circle().fill(colors[p.model] ?? .secondary).frame(width: 8, height: 8)
                    Text(names[p.model] ?? p.model).lineLimit(1).truncationMode(.middle)
                    Spacer()
                    Text("n=\(s.n)").foregroundStyle(.secondary)
                    if p.model != active.first?.model {
                        Text("P50 " + number(s.p50)).bold().fixedSize()
                        Text(average).foregroundStyle(.secondary).fixedSize()
                    }
                }
                if p.model == active.first?.model {
                    HStack {
                        Text("P50 " + number(s.p50)).bold()
                        Spacer()
                        Text(average).foregroundStyle(.secondary)
                    }
                    figures([("MIN",s.min),("P10",s.p10),("P25",s.p25),("P75",s.p75)])
                    figures([("P90",s.p90),("P95",s.p95),("P99",s.p99),("MAX",s.max)])
                }
            }
            if active.count > 3 { Text(L("另有 {0} 个模型", active.count - 3)).foregroundStyle(.secondary) }
        }
        .font(AppFont.caption).monospacedDigit().padding(11)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: DesignTokens.radiusOverlay))
        .overlay(RoundedRectangle(cornerRadius: DesignTokens.radiusOverlay).strokeBorder(Palette.cardBorder, lineWidth: 1))
        .shadow(color: .black.opacity(scheme == .dark ? 0.45 : 0.16), radius: 14, y: 6)
    }

    private func figures(_ pairs: [(String,Double)]) -> some View {
        HStack(spacing: 4) {
            ForEach(pairs, id: \.0) { pair in
                VStack(alignment: .leading, spacing: 1) {
                    Text(pair.0).font(.system(size: 11)).foregroundStyle(.secondary)
                    Text(number(pair.1))
                }.frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    private func draw(_ ctx: inout GraphicsContext, _ size: CGSize, _ points: [Point], _ selected: Int?, _ axis: Axis) {
        func x(_ i: Int) -> CGFloat { 64 + (size.width - 86) * CGFloat(i) / 29 }
        func y(_ v: Double) -> CGFloat { axis.y(v) }
        func line(_ a: CGPoint, _ b: CGPoint, _ color: Color, _ width: CGFloat, gap: Bool = false) {
            var path = Path()
            path.move(to: a)
            path.addLine(to: b)
            ctx.stroke(path, with: .color(color), style: StrokeStyle(lineWidth: width, dash: gap ? [4,4] : []))
        }
        for i in 0...4 {
            let value = axis.low + axis.step * Double(i)
            let tick = axis.step / (isTTFT ? 1000 : 1)
            let digits = min(6, max(isTTFT ? 2 : 1, Int(ceil(-log10(tick)))))
            let label = (value / (isTTFT ? 1000 : 1)).formatted(.number.precision(.fractionLength(digits)))
            line(CGPoint(x:x(0),y:y(value)), CGPoint(x:x(29),y:y(value)), .secondary.opacity(0.2), 1)
            ctx.draw(Text(label).font(AppFont.caption).foregroundColor(.secondary), at: CGPoint(x:57,y:y(value)), anchor:.trailing)
        }
        for i in [0,6,12,18,24,29] {
            ctx.draw(Text(String(days[i].suffix(5))).font(AppFont.caption).foregroundColor(.secondary), at: CGPoint(x:x(i),y:207))
        }
        for (key, group) in Dictionary(grouping: points, by: \.model) {
            let color = colors[key] ?? .secondary
            var previous: Point?
            for p in group.sorted(by: { $0.index < $1.index }) {
                func point(_ p: Point, _ v: Double) -> CGPoint { CGPoint(x:x(p.index), y:y(v)) }
                if let a = previous {
                    let gap = p.index > a.index + 1
                    if !gap {
                        func band(_ lo: KeyPath<HealthStats,Double>, _ hi: KeyPath<HealthStats,Double>, _ alpha: Double) {
                            var path = Path()
                            path.addLines([point(a,a.stats[keyPath:lo]),point(a,a.stats[keyPath:hi]),point(p,p.stats[keyPath:hi]),point(p,p.stats[keyPath:lo])])
                            path.closeSubpath()
                            ctx.fill(path, with:.color(color.opacity(alpha)))
                        }
                        band(\.p10,\.p90,0.09)
                        band(\.p25,\.p75,0.17)
                    }
                    if axis.overflow(a.stats.mean) * axis.overflow(p.stats.mean) <= 0 {
                        line(point(a,a.stats.mean), point(p,p.stats.mean), color.opacity(0.64), 1, gap:gap)
                    }
                    line(point(a,a.stats.p50), point(p,p.stats.p50), color, 2.6, gap:gap)
                }
                let cx = x(p.index)
                let direction = CGFloat(axis.overflow(p.stats.mean))
                if direction != 0 {
                    let edge = y(p.stats.mean)
                    var marker = Path()
                    marker.addLines([CGPoint(x:cx-4,y:edge-2*direction),CGPoint(x:cx,y:edge-9*direction),CGPoint(x:cx+4,y:edge-2*direction)])
                    marker.closeSubpath()
                    ctx.fill(marker, with:.color(color))
                } else {
                    ctx.fill(Path(ellipseIn:CGRect(x:cx-2,y:y(p.stats.mean)-2,width:4,height:4)),with:.color(color.opacity(0.64)))
                }
                ctx.fill(Path(ellipseIn:CGRect(x:cx-3,y:y(p.stats.p50)-3,width:6,height:6)),with:.color(color))
                previous = p
            }
        }
        if let selected { line(CGPoint(x:x(selected),y:0),CGPoint(x:x(selected),y:194),.secondary,1) }
    }
}
