import Foundation
import SwiftUI
@testable import Aieyes
typealias Host = Aieyes.Host

@main struct VerifyServerFormat {
    static func main() throws {
        for (seconds, text): (Double, String) in [(0, "0 分"), (59, "0 分"), (60, "1 分"), (3600, "1 小时 0 分"), (90061, "1 天 1 小时 1 分")] {
            precondition(Format.uptime(seconds) == text)
        }
        for seconds: Double? in [nil, .nan, .infinity, -1] { precondition(Format.uptime(seconds) == "—") }
        precondition(Format.capacityPercent(0, 1024) == 0)
        precondition(Format.capacityPercent(1024, 2048) == 50)
        precondition(Format.capacityPercent(nil, 2048) == nil)
        precondition(Format.capacityPercent(0, 0) == nil)
        precondition(Format.usedCapacity(100, nil) == nil)
        precondition(Format.bytes(.nan) == "—")
        precondition(Format.bytes(0) == "0 B")
        precondition(Format.counterTotal(0, 0) == "0")
        precondition(Format.counterTotal(2, 3) == "5")
        precondition(Format.counterTotal(nil, 0) == "—")
        precondition(Format.counterTotal(0, nil) == "—")
        precondition(Format.counterTotal(.nan, 0) == "—")
        var host = Host()
        precondition(host.shows("uptime"))
        host.details = ["gpuMemory"]
        let decoder = JSONDecoder()
        let restored = try decoder.decode(Host.self, from: JSONEncoder().encode(host))
        precondition(!restored.shows("uptime") && restored.shows("gpuMemory"))
        host.details = []
        let empty = try decoder.decode(Host.self, from: JSONEncoder().encode(host))
        precondition(!empty.shows("uptime"))
        var legacy = try JSONSerialization.jsonObject(with: JSONEncoder().encode(host)) as! [String: Any]
        legacy.removeValue(forKey: "details")
        let defaulted = try decoder.decode(Host.self, from: JSONSerialization.data(withJSONObject: legacy))
        precondition(defaulted.shows("uptime"))
        let gpus = [DeviceMetric(id: "0", name: nil, device: nil, type: nil, memoryUsedMiB: 0, memoryTotalMiB: 8192), DeviceMetric(id: "1", name: nil, device: nil, type: nil, memoryUsedMiB: 24576, memoryTotalMiB: 49152)]
        precondition(host.selectedDevices("gpu", gpus).count == 2)
        let sample = try decoder.decode(MetricSample.self, from: Data(#"{"timestamp":1,"load":[],"errors":{},"highVramHost":true,"gpu":[{"id":"0","memoryUsedMiB":2048,"memoryTotalMiB":24576,"memoryUsers":[{"user":"alice","memoryUsedMiB":1024},{"user":"bob","memoryUsedMiB":512}]}]}"#.utf8))
        var gpu = sample.gpu![0]
        precondition(gpu.memoryUsers?.first?.user == "alice")
        precondition(!GPUVRAMBreakdown.isHighVRAMHost([gpu]))
        precondition(GPUVRAMBreakdown.isHighVRAMHost([gpu, gpus[0]]))
        func breakdown(_ card: DeviceMetric, enabled: Bool = true, flag: Bool? = nil) -> GPUVRAMBreakdown? {
            GPUVRAMBreakdown.build(reported: [card], visible: [card], showMemory: enabled, highVramHost: flag)
        }
        precondition(breakdown(gpu) == nil)
        let filtered = breakdown(gpu, flag: sample.highVramHost)!
        precondition(filtered.byGPU["0"]!.map(\.user) == ["alice", "bob", nil])
        precondition(filtered.byUser["other"]?.memoryUsedMiB == 512)
        precondition(filtered.byGPU["0"]!.map(\.fraction) == [1.0 / 24, 1.0 / 48, 1.0 / 48])
        precondition(filtered.byGPU["0"]!.map(\.start) == [0, 1.0 / 24, 1.0 / 16])
        var first = gpus[1], second = gpu
        first.memoryTotalMiB = 81920; first.memoryUsedMiB = 61440
        first.memoryUsers = [.init(user: "alice", memoryUsedMiB: 40960), .init(user: "bob", memoryUsedMiB: 16384)]
        second.id = "3"; second.memoryUsedMiB = 4096
        second.memoryUsers = [.init(user: "bob", memoryUsedMiB: 4096)]
        let combined = GPUVRAMBreakdown.build(reported: [first, second], visible: [first, second], showMemory: true)!
        let bob = combined.byUser["user:bob"]!
        precondition(combined.users.count == 3 && bob.memoryUsedMiB == 20480)
        precondition(bob.gpus.map(\.id) == ["1", "3"] && bob.gpus.map(\.percentText) == ["20.0%", "16.7%"])
        precondition(combined.byGPU["1"]![1].start == 0.5 && combined.byGPU["1"]![1].percent == 20)
        precondition(combined.byUser["other"]?.gpus.first?.percent == 5)
        let onlyFirst = GPUVRAMBreakdown.build(reported: [first, second], visible: [first], showMemory: true)!
        precondition(onlyFirst.byUser["user:bob"]?.memoryUsedMiB == 16384)
        gpu.memoryTotalMiB = 46068
        precondition(GPUVRAMBreakdown.isHighVRAMHost([gpu]))
        precondition(breakdown(gpu, enabled: false) == nil)
        gpu.memoryUsedMiB = 768
        let scaled = breakdown(gpu)!
        precondition(scaled.byGPU["0"]!.map(\.memoryUsedMiB) == [512, 256])
        precondition(abs(scaled.byGPU["0"]!.reduce(0.0) { $0 + $1.fraction } - 768.0 / 46068) < 1e-10)
        gpu.memoryUsedMiB = 1600
        precondition(breakdown(gpu)?.byUser["other"]?.memoryUsedMiB == 64 && breakdown(gpu)?.byGPU["0"]?.count == 3)
        gpu.memoryUsedMiB = 0
        precondition(breakdown(gpu) == nil)
        gpu.memoryUsedMiB = 2048; gpu.memoryUsers = nil
        precondition(breakdown(gpu) == nil)
        host.devices = ["gpu:1", "network:eth1", "cpu:__none__"]
        precondition(host.selectedDevices("gpu", gpus).map(\.id) == ["1"])
        precondition(host.selectedDevices("cpu", [DeviceMetric(id: "cpu", name: nil, device: nil, type: nil), DeviceMetric(id: "cpu0", name: nil, device: nil, type: nil)]).map(\.id) == ["cpu"])
        precondition(host.selectedDevices("network", [DeviceMetric(id: "eth0", name: nil, device: nil, type: nil), DeviceMetric(id: "eth1", name: nil, device: nil, type: nil)]).map(\.id) == ["eth1"])
        host.devices = ["gpu:__none__"]
        precondition(host.selectedDevices("gpu", gpus).isEmpty)
        host.metrics = []
        precondition(host.selectedDevices("network", [DeviceMetric(id: "eth0", name: nil, device: nil, type: nil)]).isEmpty)
        let missing = try decoder.decode(MetricSample.self, from: Data(#"{"timestamp":1,"load":[],"errors":{},"memory":{"total":1024}}"#.utf8))
        precondition(missing.memory?.used == nil && missing.uptime == nil)
        for (fields, expected) in [(#""available":768,"used":512"#, 512.0), (#""available":768"#, 256.0), (#""available":768,"used":0"#, 0.0)] {
            let memory = try decoder.decode(MemoryMetric.self, from: Data(("{\"total\":1024," + fields + "}").utf8))
            precondition(memory.used == expected)
            let restoredMemory = try decoder.decode(MemoryMetric.self, from: JSONEncoder().encode(memory))
            precondition(restoredMemory.used == expected)
        }
        // One server view: awaiting a first sample is not an issue; paused hosts only count as paused.
        let now = 1_000.0
        var live = Host(); live.id = "a"
        var paused = Host(); paused.id = "p"; paused.enabled = false
        let fresh = MetricSample(timestamp: now - 2, uptime: nil, load: [], errors: [:])
        precondition(!ServerView.issue(live, nil, now: now))
        let slow = HostResult(id: "a", name: "", sample: MetricSample(timestamp: now - 15, uptime: nil, load: [], errors: [:]), error: nil)
        precondition(!ServerView.matches("errors", host: live, result: slow, now: now, staleAfter: ServerView.staleAfter(30)))
        precondition(ServerView.matches("errors", host: live, result: slow, now: now + 30, staleAfter: ServerView.staleAfter(30)))
        precondition(!ServerView.issue(live, HostResult(id: "a", name: "", sample: nil, error: nil), now: now))
        precondition(ServerView.issue(live, HostResult(id: "a", name: "", sample: nil, error: "refused"), now: now))
        precondition(!ServerView.issue(live, HostResult(id: "a", name: "", sample: fresh, error: nil), now: now))
        precondition(ServerView.issue(live, HostResult(id: "a", name: "", sample: MetricSample(timestamp: now - 11, uptime: nil, load: [], errors: [:]), error: nil), now: now))
        precondition(ServerView.issue(live, HostResult(id: "a", name: "", sample: MetricSample(timestamp: now, uptime: nil, load: [], errors: ["gpu": "x"]), error: nil), now: now))
        precondition(!ServerView.issue(paused, HostResult(id: "p", name: "", sample: nil, error: "refused"), now: now))
        precondition(ServerView.matches("paused", host: paused, result: nil, now: now) && !ServerView.matches("paused", host: live, result: nil, now: now))
        precondition(ServerView.matches("a", host: live, result: nil, now: now) && !ServerView.matches("a", host: paused, result: nil, now: now))
        precondition(ServerView.migrate(selection: "a", filter: "errors", hostIDs: ["a"]) == "a")
        precondition(ServerView.migrate(selection: "gone", filter: "paused", hostIDs: ["a"]) == "paused")
        precondition(ServerView.migrate(selection: "gone", filter: "all", hostIDs: ["a"]) == "all")
        precondition(ServerView.migrate(selection: "all", filter: "errors", hostIDs: []) == "errors")
        precondition(ServerView.resolve("gone", hostIDs: ["a"]) == "all" && ServerView.resolve("errors", hostIDs: []) == "errors")
        precondition(NativePanelKey.scoped(.panelServerView, .detailServerView, compact: true) != NativePanelKey.scoped(.panelServerView, .detailServerView, compact: false), "Each window migrates separately")
        // Chip rows fade only the edge that hides content.
        typealias Scroller = EdgeFadingScroller<EmptyView, String>
        precondition(Scroller.overflow(offset: 0, contentWidth: 300, viewport: 400) == (false, false))
        precondition(Scroller.overflow(offset: 0, contentWidth: 600, viewport: 400) == (false, true))
        precondition(Scroller.overflow(offset: -200, contentWidth: 600, viewport: 400) == (true, false))
        precondition(Scroller.overflow(offset: -100, contentWidth: 600, viewport: 400) == (true, true))
        print("Native server uptime, capacities, missing readings, device filters and legacy configuration passed")
    }
}
