import SwiftUI

/// Wall-clock positions on the target machine; only a successful scheduled occurrence marks a point.
struct WakeTimelineLayout {
    struct Point: Identifiable {
        let time: String
        let minute: Int
        let completed: Bool
        var id: String { time }
    }
    struct Window { let start: Int, duration: Int }
    let points: [Point]
    let windows: [Window]
    let minute: Int
    let zone: TimeZone
    let day: String
    init(times: [String], timezone: String?, history: [WakeRun], now: Date) {
        var calendar = Calendar(identifier: .gregorian)
        zone = WakeupTime.timezone(timezone)?.zone ?? .current
        calendar.timeZone = zone
        let clock = calendar.dateComponents([.year, .month, .day, .hour, .minute], from: now)
        let today = String(format: "%04d-%02d-%02d", clock.year!, clock.month!, clock.day!)
        let currentMinute = clock.hour! * 60 + clock.minute!
        day = today; minute = currentMinute
        let successful = Set(history.filter { $0.status == "success" }.compactMap(\.scheduledSlot))
        let minutes = Set(times.compactMap { text -> Int? in
            let parts = text.split(separator: ":")
            guard parts.count == 2, let hour = Int(parts[0]), let minute = Int(parts[1]), (0..<24).contains(hour), (0..<60).contains(minute) else { return nil }
            return hour * 60 + minute
        }).sorted()
        points = minutes.map { minute in
            let time = String(format: "%02d:%02d", minute / 60, minute % 60)
            return Point(time: time, minute: minute, completed: minute <= currentMinute && successful.contains(today + ":" + time))
        }
        windows = minutes.flatMap { start -> [Window] in
            let end = start + 300
            return end <= 1440 ? [Window(start: start, duration: 300)] : [Window(start: start, duration: 1440 - start), Window(start: 0, duration: end - 1440)]
        }
    }
}

enum WakeTaskHealth {
    case undeployed, pending, removing, unconfirmed, disabled, missing, failed, deployed
    static func resolve(_ deployment: WakeDeployment?, status: WakeStatus?) -> Self {
        guard let deployment else { return .undeployed }
        if deployment.state == "settings-pending" { return .pending }
        if deployment.state == "pending-removal" { return .removing }
        if deployment.state == "deployment-unconfirmed" { return .unconfirmed }
        if !deployment.enabled { return .disabled }
        if status?.installed == false { return .missing }
        if ["failed", "timeout", "interrupted"].contains(status?.history.first?.status ?? "") { return .failed }
        return .deployed
    }
    var label: String {
        switch self {
        case .undeployed: return L("未部署")
        case .pending: return L("部署待同步")
        case .removing: return L("待移除")
        case .unconfirmed: return L("部署待确认")
        case .disabled: return L("已停用")
        case .missing: return L("系统任务缺失")
        case .failed: return L("运行失败")
        case .deployed: return L("已部署")
        }
    }
    var color: Color {
        switch self {
        case .pending, .removing, .unconfirmed: return Palette.warn
        case .missing, .failed: return Palette.danger
        case .deployed: return Palette.ok
        case .undeployed, .disabled: return .secondary
        }
    }
}

struct WakeTimelineView: View {
    let layout: WakeTimelineLayout
    private var zoneLabel: String? {
        layout.zone != .current ? L("目标时区：{0}", layout.zone.identifier) : nil
    }

    // Alternate close neighbours. Clamp and spread each lane independently so clusters
    // of three or more labels can still be read near midnight. The dots never move.
    private func labelPositions(width: CGFloat) -> [CGPoint] {
        var positions: [CGPoint] = []
        var lane = 0
        var previous: CGFloat?
        for point in layout.points {
            let x = width * CGFloat(point.minute) / 1440
            if let previous, x - previous < max(width * 0.07, 44) { lane = 1 - lane }
            else { lane = 0 }
            positions.append(CGPoint(x: x, y: lane == 0 ? 26 : 9))
            previous = x
        }
        for y: CGFloat in [9, 26] {
            let indices = positions.indices.filter { positions[$0].y == y }
            let gap = min(44, width / CGFloat(max(1, indices.count)))
            var left = gap / 2
            for (offset, index) in indices.enumerated() {
                let right = width - gap * (CGFloat(indices.count - offset) - 0.5)
                positions[index].x = min(max(left, positions[index].x), right)
                left = positions[index].x + gap
            }
        }
        return positions
    }
    var body: some View {
        if !layout.points.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                if let zoneLabel {
                    Text(zoneLabel).font(AppFont.caption).foregroundStyle(Palette.accent)
                        .padding(.horizontal, 8).padding(.vertical, 3)
                        .background(Palette.accent.opacity(0.12), in: Capsule())
                }
                GeometryReader { geometry in
                    let width = geometry.size.width
                    let labels = labelPositions(width: width)
                    ZStack(alignment: .topLeading) {
                        Rectangle().fill(Color.primary.opacity(0.10)).frame(height: 4).position(x: width / 2, y: 45)
                        ForEach(Array(layout.windows.enumerated()), id: \.offset) { _, window in
                            Rectangle().fill(Palette.accent.opacity(0.16))
                                .frame(width: width * Double(window.duration) / 1440, height: 12)
                                .position(x: width * (Double(window.start) + Double(window.duration) / 2) / 1440, y: 45)
                        }
                        ForEach(Array(layout.points.enumerated()), id: \.element.id) { index, point in
                            let x = width * Double(point.minute) / 1440
                            Circle().fill(point.completed ? Palette.ok : Palette.accent).frame(width: 7, height: 7)
                                .position(x: x, y: 45).help(point.time)
                            Text(point.time).font(AppFont.caption).monospacedDigit().position(labels[index])
                        }
                        Rectangle().fill(Color.primary).frame(width: 2, height: 22)
                            .position(x: width * Double(layout.minute) / 1440, y: 45).help(L("现在"))
                        ForEach(0..<5) { tick in
                            Text("\(tick * 6):00").font(AppFont.caption).foregroundStyle(.secondary)
                                .position(x: min(max(18, width * Double(tick) / 4), max(18, width - 18)), y: 66)
                        }
                    }
                }.frame(height: 75)
                Text(L("浅色段为唤醒后约 5 小时的额度窗口，竖线为现在")).font(AppFont.caption).foregroundStyle(.secondary)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel([zoneLabel, L("24 小时时间轴：唤醒 {0}", layout.points.map(\.time).joined(separator: "、"))].compactMap { $0 }.joined(separator: " · "))
            .accessibilityIdentifier("wakeup-timeline")
        }
    }
}

struct WakeRunSummary: View {
    let deployment: WakeDeployment?
    let status: WakeStatus?
    let now: Date
    private func clock(_ stamp: Double) -> String {
        Calendar.current.isDate(Date(timeIntervalSince1970: stamp), inSameDayAs: now) ? Format.time(stamp) : Format.date(stamp)
    }
    private var line: Text {
        var parts: [Text] = []
        if let last = status?.history.first {
            let failed = ["failed", "timeout", "interrupted"].contains(last.status)
            let label = last.status == "success" ? L("✓ 成功") : last.status == "running" ? L("运行中") : L("✗ {0}", last.label)
            let color: Color = last.status == "success" ? Palette.ok : last.status == "running" ? .secondary : failed ? Palette.danger : Palette.warn
            parts.append(Text(L("上次运行 {0}", clock(last.startedAt)) + " ") + Text(label).foregroundColor(color))
        }
        if let status {
            let next: String
            if deployment?.enabled != true { next = L("已暂停") }
            else if let stamp = status.nextRunAt {
                let seconds = stamp - now.timeIntervalSince1970
                next = seconds > 0 ? L("下次 {0}（{1}后）", clock(stamp), Format.uptime(max(60, seconds))) : L("下次 ") + clock(stamp)
            } else { next = L("下次执行待确认") }
            parts.insert(Text(deployment?.enabled == true && status.nextRunAt != nil ? L("{0} · 本机时间", next) : next).bold(), at: 0)
        }
        return parts.enumerated().reduce(Text("")) { result, entry in result + Text(entry.offset == 0 ? "" : " · ") + entry.element }
    }
    var body: some View {
        if status != nil {
            line.font(AppFont.body).foregroundStyle(.primary).monospacedDigit().readingBlock()
                .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("wakeup-run-summary")
        }
    }
}
