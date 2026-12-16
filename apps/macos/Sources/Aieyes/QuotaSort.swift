import SwiftUI

/// Order of the account cards in the quota section, shared by the panel and the main window.
/// Custom keeps the saved account order. The other two put the accounts that need attention first;
/// equal and missing values keep the custom order. The menu bar ring always reads the custom order.
enum QuotaSort: String, CaseIterable, Identifiable {
    case custom, remaining, reset
    static let storageKey = "quota.sort.v1"
    var id: String { rawValue }
    /// The current choice on the button: "Sort: Custom".
    var shortTitle: String {
        switch self {
        case .custom: return L("自定义")
        case .remaining: return L("剩余额度")
        case .reset: return L("重置时间")
        }
    }
    var menuTitle: String {
        switch self {
        case .custom: return L("自定义顺序")
        case .remaining: return L("剩余额度从低到高")
        case .reset: return L("最早重置在前")
        }
    }
    /// Lowest remaining share across the quota's visible windows and metered quotas.
    static func lowestRemaining(_ quota: Quota) -> Double? {
        let windows = quota.windows.map(\.usedPercent)
        let meters = quota.visibleMeters.compactMap { meter -> Double? in
            guard meter.usedKnown != false, let total = meter.total, total.isFinite, total > 0 else { return nil }
            return meter.used / total * 100
        }
        return (windows + meters).filter(\.isFinite).map { min(100, max(0, 100 - $0)) }.min()
    }
    /// Earliest reset still ahead of `now`.
    static func soonestReset(_ quota: Quota, now: Double) -> Double? {
        let resets = quota.windows.compactMap(\.resetsAt) + quota.visibleMeters.compactMap(\.resetsAt)
        return resets.filter { $0.isFinite && $0 > now }.min()
    }
    /// `keys` arrive in custom order. Accounts without a value follow those with one.
    func ordered(_ keys: [String], quotas: [String: Quota], now: Double = Date().timeIntervalSince1970) -> [String] {
        guard self != .custom else { return keys }
        let values = keys.map { key in quotas[key].flatMap { self == .remaining ? Self.lowestRemaining($0) : Self.soonestReset($0, now: now) } }
        return keys.indices.sorted { a, b in
            switch (values[a], values[b]) {
            case let (left?, right?) where left != right: return left < right
            case (.some, nil): return true
            case (nil, .some): return false
            default: return a < b
            }
        }.map { keys[$0] }
    }
}

/// The quota section's sort menu. The main window names the current order on the button; the
/// panel keeps an icon and names it in the tooltip.
struct QuotaSortMenu: View {
    var showsTitle: Bool
    var editCustomOrder: () -> Void
    @AppStorage(QuotaSort.storageKey) private var raw = QuotaSort.custom.rawValue
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    private var sort: QuotaSort { QuotaSort(rawValue: raw) ?? .custom }
    var body: some View {
        let _ = interfaceLanguage
        let label = L("排序：{0}", sort.shortTitle)
        Menu {
            Section(L("排序方式")) {
                Picker(L("排序方式"), selection: Binding(get: { sort.rawValue }, set: { raw = $0 })) {
                    ForEach(QuotaSort.allCases) { Text($0.menuTitle).tag($0.rawValue) }
                }.pickerStyle(.inline).labelsHidden()
            }
            Divider()
            Button(L("编辑自定义顺序…"), action: editCustomOrder)
        } label: {
            if showsTitle { Label(label, systemImage: "arrow.up.arrow.down") }
            else { Image(systemName: "arrow.up.arrow.down") }
        }
        .menuIndicator(showsTitle ? .visible : .hidden)
        .fixedSize()
        .help(label).accessibilityLabel(label)
    }
}
