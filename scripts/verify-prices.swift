import Foundation
import Combine
@testable import Aieyes

@MainActor final class PriceReadGate {
    var calls = 0
    var continuation: CheckedContinuation<[ModelPrice], Error>?
    func read() async throws -> [ModelPrice] {
        calls += 1
        return try await withCheckedThrowingContinuation { continuation = $0 }
    }
    func wait(_ count: Int) async {
        for _ in 0..<10000 { if calls >= count { return }; await Task.yield() }
        preconditionFailure("Price read did not start")
    }
    func finish(_ result: Result<[ModelPrice], Error>) { let reply = continuation; continuation = nil; reply?.resume(with: result) }
}
@MainActor final class ReadStarted {
    var started = false
    var continuation: CheckedContinuation<Void, Never>?
    func signal() { started = true; continuation?.resume(); continuation = nil }
    func wait() async { if !started { await withCheckedContinuation { continuation = $0 } } }
}
@main struct VerifyPrices {
    @MainActor static func main() async throws {
        let quota = try JSONDecoder().decode(Quota.self, from: Data(#"{"provider":"qoder","sourceId":"fixture","updatedAt":1,"origin":"live","accountId":"a","name":"test","windows":[],"meters":[{"id":"userQuota","label":"Plan","unit":"credits","total":100,"used":90,"resetsAt":200}]}"#.utf8))
        var other = quota
        other.meters?[0].used = 20
        other.meters?[0].resetsAt = 300
        let readings = ["a": quota, "b": other]
        for sort in [QuotaSort.remaining, .reset] {
            precondition(sort.ordered(["missing","b","a"], quotas: readings, now: 100) == ["a","b","missing"])
        }
        other.meters?[0].usedKnown = false
        precondition(QuotaSort.lowestRemaining(other) == nil)
        precondition(QuotaSort.soonestReset(quota, now: 200) == nil)
        let gate = PriceReadGate()
        let catalog = PriceCatalog(fetch: { try await gate.read() })
        let old = ModelPrice(id: "vendor/old", name: "First model", input: 1e-6)
        let new = ModelPrice(id: "vendor/new", name: "Second model", input: 2e-6)
        catalog.stage(old, key: old.id)
        let submitted = catalog.staged
        var later = old
        later.input = 3e-6
        catalog.stage(later, key: old.id)
        catalog.acknowledgeSaved(submitted)
        precondition(catalog.staged[old.id] == later)
        catalog.discardStaged()
        let first = Task { await catalog.load() }
        await gate.wait(1)
        let forced = Task { await catalog.load(force: true) }
        await Task.yield()
        gate.finish(.success([old]))
        await gate.wait(2)
        gate.finish(.success([new]))
        await first.value; await forced.value
        precondition(catalog.prices == [new] && catalog.loaded && !catalog.loading)
        await catalog.load(); precondition(gate.calls == 2, "Cache must survive re-entry")
        catalog.query = " SECOND \n"; precondition(catalog.filtered == [new])
        catalog.query = "missing"; precondition(catalog.filtered.isEmpty)
        catalog.query = "VENDOR/NEW"; precondition(catalog.filtered == [new])
        let qwen = ModelPrice(id: "qwen/qwen3.8-flash", name: "Qwen: Qwen3.8 Flash", input: 1e-6)
        catalog.replace([qwen, old, new])
        for query in ["qwen flash", "FLASH qwen", "qwen3.8 flash", "QWEN_3.8-FLASH", "qwen/flash"] {
            catalog.query = query; precondition(catalog.filtered == [qwen], query)
        }
        catalog.query = "qwen missing"; precondition(catalog.filtered.isEmpty)
        let gap = PricingGap(model: "alias", priceId: nil, tokens: Tokens(input: 100, cacheRead: 50), unpricedTokens: 150)
        precondition(!gap.resolved(prices: [qwen], mappings: ["alias":qwen.id]), "Missing cache pricing remains visible")
        var complete = qwen; complete.cacheRead = 1e-7
        precondition(gap.resolved(prices: [complete], mappings: ["alias":qwen.id]))
        precondition(!gap.resolved(prices: [complete], mappings: ["alias":"missing"]))
        catalog.replace([new])
        let failure = Task { await catalog.load(force: true) }
        await gate.wait(3); gate.finish(.failure(ClientError.message("Read failed"))); await failure.value
        precondition(catalog.prices == [new] && catalog.error == "Read failed" && !catalog.loaded)
        let retry = Task { await catalog.load() }
        await gate.wait(4); gate.finish(.success([old])); await retry.value
        precondition(catalog.error == nil && catalog.loaded && catalog.prices == [old])
        var publications = 0
        let subscription = catalog.$prices.dropFirst().sink { _ in publications += 1 }
        catalog.replace([old]); precondition(publications == 0, "Unchanged catalogue should not publish")
        withExtendedLifetime(subscription) {}
        let model = AppModel(autostart: false)
        var visibilityChanges = 0
        let visibility = model.$visibleWindows.dropFirst().sink { _ in visibilityChanges += 1 }
        model.setWindowVisible(true, window: "panel"); model.setWindowVisible(true, window: "panel")
        model.setWindowVisible(false, window: "panel"); model.setWindowVisible(false, window: "panel")
        precondition(visibilityChanges == 2 && !model.isWindowVisible("panel"))
        withExtendedLifetime(visibility) {}
        if ProcessInfo.processInfo.environment["AIEYES_PRICING_ISOLATION"] == "1" {
            model.mappingModel = "incomplete"
            model.priceCatalog.stage(new, key: new.id)
            let invalid = await model.saveAndReprice()
            precondition(!invalid && !model.repricePending && model.priceCatalog.staged[new.id] == new)
            model.mappingModel = ""
            let valid = await model.saveAndReprice()
            precondition(valid && !model.repricePending && model.priceCatalog.staged.isEmpty)
            await model.syncPrices()
            precondition(model.repricePending)
            let recalculated = await model.saveAndReprice()
            precondition(recalculated && !model.repricePending)
            model.stop()
            let files = FileManager.default
            let directory = files.temporaryDirectory.appendingPathComponent("aieyes-price-gate-" + UUID().uuidString, isDirectory: true)
            try files.createDirectory(at: directory, withIntermediateDirectories: false)
            defer { try? files.removeItem(at: directory) }
            let release = directory.appendingPathComponent("release")
            let engine = EngineClient(), started = ReadStarted()
            let blocking = Task {
                try await engine.call("test.block", params: ["releaseFile": release.path], as: Acknowledgement.self,
                                      onProgress: { _ in Task { @MainActor in started.signal() } })
            }
            await started.wait()
            let independent = PriceCatalog()
            await independent.load()
            try Data().write(to: release)
            let result = try await blocking.value
            precondition(independent.prices.first?.id == "local/fixture" && result.id == "completed", "Price browsing queued behind an unrelated blocking request")
            print("Independent price read completed before the main IPC stream was released")
        }
        print("Price cache, in-flight invalidation, filtering, retained data on failure, retry and visibility deduplication passed")
    }
}
