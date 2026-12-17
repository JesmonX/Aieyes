import Foundation
@testable import Aieyes

@main struct VerifyPlatformConsistency {
    @MainActor static func main() throws {
        // Calendar dates must stay on the same weekday even east of UTC+12.
        let previousZone = NSTimeZone.default
        defer { NSTimeZone.default = previousZone }
        for name in ["Asia/Shanghai", "Pacific/Tarawa", "Pacific/Tongatapu", "Pacific/Kiritimati"] {
            NSTimeZone.default = TimeZone(identifier: name)!
            precondition(HeatmapLayout.get(days: [Aggregate(key: "2024-01-01")], cost: false).leading == 0, name)
            precondition(HeatmapLayout.get(days: [Aggregate(key: "2024-01-07")], cost: true).leading == 6, name)
        }
        NSTimeZone.default = previousZone

        func quota(_ used: Double) -> Quota {
            Quota(sourceId: "s", accountId: "a", provider: "codex", name: "A", updatedAt: 1, origin: "test",
                  windows: [QuotaWindow(name: "5h", usedPercent: used, windowMinutes: 300, resetsAt: nil)], bankReset: nil, bankUpdatedAt: nil, plan: nil, error: nil)
        }
        for (used, remaining) in [(110.0, 0.0), (120, 0), (-20, 100), (40, 60)] {
            precondition(QuotaSort.lowestRemaining(quota(used)) == remaining)
        }
        precondition(QuotaSort.lowestRemaining(quota(.infinity)) == nil)
        let ordered = QuotaSort.remaining.ordered(["a", "b", "c", "d"], quotas: ["a":quota(110), "b":quota(120), "c":quota(-20)])
        precondition(ordered == ["a", "b", "c", "d"], "Ties keep custom order; unknown values follow known ones")
        var meter = quota(.nan)
        meter.meters = [QuotaMeter(id: "m", label: "m", used: .greatestFiniteMagnitude, total: .leastNonzeroMagnitude, unit: "requests")]
        precondition(QuotaSort.lowestRemaining(meter) == nil, "Overflow is unknown, not exhausted")

        let now = Date(timeIntervalSince1970: 200)
        var waiting = LiveSession(id: "s", source: "s", phase: .needsInput, updatedAt: Date(timeIntervalSince1970: 125))
        waiting.turnStartedAt = 1000
        precondition(waiting.waitingText(at: now) == L("已等待 {0}", Format.waited(75)), "Use phase time, not turn time")
        waiting.updatedAt = Date(timeIntervalSince1970: 250)
        precondition(waiting.waitingText(at: now) == L("已等待 {0}", Format.waited(0)), "Clock skew cannot make a negative wait")
        waiting.phase = .complete
        precondition(waiting.waitingText(at: now) == nil)

        let stamp = ISO8601DateFormatter().date(from: "2026-01-01T00:30:00Z")!
        let history = [
            WakeRun(startedAt: stamp.timeIntervalSince1970 - 60, endedAt: nil, status: "success", model: "m", effort: "low", scheduledSlot: "2026-01-01:08:00"),
            WakeRun(startedAt: stamp.timeIntervalSince1970 - 30, endedAt: nil, status: "success", model: "m", effort: "low"),
            WakeRun(startedAt: stamp.timeIntervalSince1970 - 100, endedAt: nil, status: "success", model: "m", effort: "low", scheduledSlot: "2025-12-31:07:00"),
            WakeRun(startedAt: stamp.timeIntervalSince1970 - 200, endedAt: nil, status: "failed", model: "m", effort: "low", scheduledSlot: "2026-01-01:06:00")
        ]
        let timeline = WakeTimelineLayout(times: ["06:00", "07:00", "08:00", "08:15", "23:00", "08:00", "24:60"], timezone: "Asia/Shanghai", history: history, now: stamp)
        precondition(timeline.day == "2026-01-01" && timeline.minute == 510)
        precondition(timeline.points.filter(\.completed).map(\.time) == ["08:00"], "Only the successful scheduled occurrence counts, including late starts")
        precondition(timeline.points.count == 5)
        precondition(timeline.windows.contains { $0.start == 1380 && $0.duration == 60 })
        precondition(timeline.windows.contains { $0.start == 0 && $0.duration == 240 }, "23:00's five-hour window crosses midnight")
        let offset = WakeTimelineLayout(times: ["08:00"], timezone: "CST +0800", history: history, now: stamp)
        precondition(offset.day == timeline.day && offset.minute == timeline.minute && offset.points[0].completed)
        let west = WakeTimelineLayout(times: ["08:00"], timezone: "Pacific/Honolulu", history: history, now: stamp)
        precondition(west.day == "2025-12-31" && !west.points[0].completed, "Target date, not viewer date")
        var deployment = WakeDeployment(task: WakeTask(), deployedAt: 1, enabled: true, state: "installed", timezone: "Asia/Shanghai", target: "local", changed: false)
        let status = WakeStatus(installed: true, enabled: true, timezone: "Asia/Shanghai", nextRunAt: nil, history: [history[3]])
        precondition(WakeTaskHealth.resolve(deployment, status: status).label == L("运行失败"))
        deployment.enabled = false
        precondition(WakeTaskHealth.resolve(deployment, status: status).label == L("已停用"))
        deployment.state = "settings-pending"
        precondition(WakeTaskHealth.resolve(deployment, status: status).label == L("部署待同步"))

        var host = Host(target: "host.example", port: 2222, identityFile: "/tmp/key's file", username: "alice")
        precondition(host.sshCommand == "ssh -p 2222 -i '/tmp/key'\\''s file' alice@host.example")
        host.target = "bob@host.example"
        precondition(host.sshCommand.hasSuffix(" bob@host.example"), "Do not double the username")
        host.target = "-host"; host.username = nil; host.port = nil; host.identityFile = ""
        precondition(host.sshCommand == "ssh -- -host")

        // Stacked linear bars keep tiny positive segments visible (>= minWidth) without clipping the last segment.
        let extreme = StackedSegmentLayout.widths(values: [5_071_325, 4_710_166, 1_039_205_540, 18_350_238], totalWidth: 200, spacing: 1, minWidth: 2)
        precondition(extreme.count == 4 && extreme.allSatisfy { $0 >= 2 }, "Every positive token part stays visible")
        precondition(abs(extreme.reduce(0, +) + 3 - 200) < 0.01, "Total bar width plus gaps must fit exactly without clipping")
        precondition(extreme[2] > extreme[3] && extreme[3] > extreme[0], "Larger slices keep larger width")
        let withZero = StackedSegmentLayout.widths(values: [100, 0, 9_900, 1], totalWidth: 120, spacing: 1, minWidth: 2)
        precondition(withZero[1] == 0 && withZero[0] >= 2 && withZero[3] >= 2 && abs(withZero.reduce(0, +) + 2 - 120) < 0.01)
        precondition(Palette.tokenPartColors(preset: "classic", contrast: "high").count == 4)
        print("Native platform consistency: heatmap time zones, quota limits/ties, waits, wake timeline/status, stacked bars and SSH quoting passed")
    }
}
