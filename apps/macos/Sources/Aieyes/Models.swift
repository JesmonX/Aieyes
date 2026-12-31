import Foundation

/// Presentation only: unknown errors keep their diagnostic text without guessing a cause.
struct UserFacingError {
    let summary: String
    let details: String?
    init(_ message: String, context: String = L("操作未完成")) {
        var text = AieyesLocale.message(message).trimmingCharacters(in: .whitespacesAndNewlines)
        let rules = [
            (#"(?i)([\"']?cookie[\"']?\s*[:=]\s*[\"']?)[^\r\n]+"#, L("$1[已隐藏]")),
            (#"(?i)(bearer\s+)[a-z0-9._~+/=-]+"#, L("$1[已隐藏]")),
            (#"(?i)((?:[\"']?)(?:api[_ -]?key|access[_-]?token|refresh[_-]?token|token|authorization|password)(?:[\"']?)\s*[:=]\s*[\"']?)[^\s\"';,}&]+"#, L("$1[已隐藏]")),
            (#"(https?://)[^\s/@]+:[^\s/@]+@"#, L("$1[已隐藏]@")),
            (#"\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{8,}"#, L("[已隐藏]"))
        ]
        for (pattern, replacement) in rules {
            if let expression = try? NSRegularExpression(pattern: pattern) {
                text = expression.stringByReplacingMatches(in: text, range: NSRange(text.startIndex..., in: text), withTemplate: replacement)
            }
        }
        let first = text.components(separatedBy: .newlines).first ?? ""
        let sourceFirst = message.trimmingCharacters(in: .whitespacesAndNewlines).components(separatedBy: .newlines).first ?? ""
        let readable = (sourceFirst.range(of: #"\p{Han}"#, options: .regularExpression) != nil || AieyesLocale.message(message) != message) && !["{", "["].contains(String(sourceFirst.prefix(1)))
        summary = first.count <= 72 && readable ? first : context
        details = !text.isEmpty && text != summary ? text : nil
    }
}

enum ProviderBoundary {
    static func normalize(_ value: Any, aliases: [String: String] = [:]) -> Any {
        if let rows = value as? [Any] { return rows.map { normalize($0, aliases: aliases) } }
        guard let map = value as? [String: Any] else { return value }
        let aliases = map["accountAliases"] as? [String: String] ?? aliases
        func canonicalKey(_ key: String) -> String { aliases[key] ?? (key.hasPrefix("agy:") ? "antigravity:" + key.dropFirst(4) : key) }
        var next = map.mapValues { normalize($0, aliases: aliases) }
        if next["provider"] as? String == "agy" {
            let field = next["accountId"] != nil ? "accountId" : next["quotaEnabled"] != nil ? "id" : nil
            if let field, let id = next[field] as? String { next[field] = String(canonicalKey("agy:" + id).dropFirst("antigravity:".count)) }
            next["provider"] = "antigravity"
        }
        if let key = next["accountKey"] as? String { next["accountKey"] = canonicalKey(key) }
        if let keys = next["quotaOrder"] as? [String] { next["quotaOrder"] = keys.map(canonicalKey) }
        return next
    }
}

enum NativePanelKey: String, CaseIterable {
    case accountsLegacy = "panel.accounts.v1", accounts = "panel.accounts.v2"
    case knownAccounts = "panel.accounts.known.v1"
    case aliasMigration = "antigravity.preferences.v1", filters = "dashboard.filters.v1"
    case panelPage = "panel.page", detailPage = "detail.page"
    case panelServerFilter = "panel.serverFilter", detailServerFilter = "detail.serverFilter"
    case panelServerSelection = "panel.serverSelection", detailServerSelection = "detail.serverSelection"
    /// One value per window: "all", "errors", "paused" or a host id; empty until migrated.
    case panelServerView = "panel.serverView.v2", detailServerView = "detail.serverView.v2"
    case panelTrend = "panel.trendExpanded", detailTrend = "detail.trendExpanded"
    case panelSessions = "panel.sessionsExpanded", detailSessions = "detail.sessionsExpanded"
    case panelCost = "panel.costMode", detailCost = "detail.costMode"
    case showCount = "menu.showCount"
    case panelWidth = "panel.width"
    case panelQuotaStyle = "panel.quotaStyle", detailQuotaStyle = "detail.quotaStyle"
    enum Prefix: String, CaseIterable {
        case quota = "quota.expanded.v2.", server = "server.expanded.", metric = "server.metric.expanded."
    }
    static func scoped(_ panel: Self, _ detail: Self, compact: Bool) -> String { (compact ? panel : detail).rawValue }
    static func expansion(_ prefix: Prefix, id: String, compact: Bool) -> String { prefix.rawValue + (compact ? "panel." : "detail.") + id }
    static func snapshotOverrides(defaults: UserDefaults = .standard, panelQuotaExpanded: Bool = true) -> [String: Any] {
        var result: [String: Any] = [:]
        for key in allCases {
            switch key {
            case .accountsLegacy, .filters: result[key.rawValue] = "{}"
            case .accounts: result[key.rawValue] = "{\"version\":2,\"providers\":{}}"
            case .aliasMigration: result[key.rawValue] = ""
            case .knownAccounts: result[key.rawValue] = [String]()
            case .panelPage, .detailPage: result[key.rawValue] = "agent"
            case .panelServerFilter, .detailServerFilter, .panelServerSelection, .detailServerSelection, .panelServerView, .detailServerView: result[key.rawValue] = "all"
            // The raw value of `PanelWidth.standard`; this file is also compiled without the views.
            case .panelWidth: result[key.rawValue] = "standard"
            case .panelQuotaStyle, .detailQuotaStyle: result[key.rawValue] = "card"
            default: result[key.rawValue] = false
            }
        }
        for name in defaults.dictionaryRepresentation().keys where Prefix.allCases.contains(where: { name.hasPrefix($0.rawValue) }) { result[name] = name.hasPrefix(Prefix.quota.rawValue) && (!name.hasPrefix(Prefix.quota.rawValue + "panel.") || panelQuotaExpanded) }
        return result
    }
}

struct SettingsDestination {
    var category = "integrations"
    var provider: String?
    var accountKey: String?
    var hostID: String?
    var section: String?
    var machineID: String?
    var normalizedCategory: String {
        switch category {
        case "sources", "accounts", "codexAuth", "agyAuth": return "integrations"
        case "hosts": return "servers"
        case "connection": return "general"
        default: return category
        }
    }
}

struct DashboardDateRange: Codable, Equatable {
    var kind: String
    var start: String?
    var end: String?
    static func day(_ date: Date) -> String { formatter.string(from: date) }
    static func date(_ day: String?) -> Date { day.flatMap { formatter.date(from: $0) } ?? Date() }
    private static let formatter: DateFormatter = {
        let value = DateFormatter(); value.locale = Locale(identifier: "en_US_POSIX"); value.calendar = Calendar(identifier: .gregorian); value.timeZone = .autoupdatingCurrent; value.dateFormat = "yyyy-MM-dd"; return value
    }()
    var parameters: [String: Any] { var result: [String: Any] = ["kind":kind]; if let start { result["start"] = start }; if let end { result["end"] = end }; return result }
}

struct DashboardFilterPreference: Codable, Equatable {
    var provider = "all", source = "all", account = "all", model = "all"
    var days = 1
    var dateRange: DashboardDateRange?
    static func read(scope: String? = nil, defaults: UserDefaults = .standard) -> Self {
        guard let data = scope.flatMap({ defaults.data(forKey: "dashboard.filters.v2." + $0) }) ?? defaults.data(forKey: NativePanelKey.filters.rawValue), var value = try? JSONDecoder().decode(Self.self, from: data) else { return Self() }
        if value.provider == "agy" { value.provider = "antigravity" }
        if !CoreContract.providers.contains(value.provider) && value.provider != "all" { value.provider = "all" }
        if let range = value.dateRange, !["all", "custom"].contains(range.kind) { value.dateRange = nil }
        if ![1, 7, 30, 90, 365].contains(value.days) { value.days = 1 }
        return value.normalized(for: scope)
    }
    func normalized(for scope: String?) -> Self {
        var value = self
        value.account = "all"
        value.provider = CoreContract.usageProvider(value.provider)
        if scope == "overview" || scope == "panel" { value.days = 1; value.dateRange = nil; value.source = "all"; value.model = "all" }
        return value
    }
    func save(scope: String? = nil, defaults: UserDefaults = .standard) { defaults.set(try? JSONEncoder().encode(normalized(for: scope)), forKey: scope.map { "dashboard.filters.v2." + $0 } ?? NativePanelKey.filters.rawValue) }
    var isToday: Bool { dateRange == nil && days == 1 }
    var rangeTitle: String { dateRange.map { $0.kind == "all" ? L("所有") : ($0.start ?? "") + L(" 至 ") + ($0.end ?? "") } ?? (days == 1 ? L("今日") : L("最近 {0} 天" , days)) }
    var rangeChoice: String {
        get { dateRange?.kind ?? String(days) }
        set {
            if newValue == "all" { dateRange = DashboardDateRange(kind: "all") }
            else if newValue == "custom" { dateRange = DashboardDateRange(kind: "custom", start: DashboardDateRange.day(Calendar.current.date(byAdding: .day, value: -6, to: Date())!), end: DashboardDateRange.day(Date())) }
            else { dateRange = nil; days = Int(newValue) ?? 1 }
        }
    }
    var customStart: Date {
        get { DashboardDateRange.date(dateRange?.start) }
        set { dateRange = DashboardDateRange(kind: "custom", start: DashboardDateRange.day(newValue), end: dateRange?.end ?? DashboardDateRange.day(Date())) }
    }
    var customEnd: Date {
        get { DashboardDateRange.date(dateRange?.end) }
        set { dateRange = DashboardDateRange(kind: "custom", start: dateRange?.start ?? DashboardDateRange.day(Date()), end: DashboardDateRange.day(newValue)) }
    }
    func parameters(settings: Settings) -> [String: Any] {
        var params: [String: Any] = ["days": days]
        if let dateRange { params["dateRange"] = dateRange.parameters }
        if provider != "all" { params["provider"] = provider }
        if source != "all" { params["sourceId"] = source }
        if model != "all" { params["model"] = model }
        return params
    }
    mutating func reconcile(settings: Settings) {
        provider = CoreContract.usageProvider(provider)
        account = settings.accountAliases?[account] ?? (account.hasPrefix("agy:") ? "antigravity:" + account.dropFirst(4) : account)
        if account != "all", account != "none", !settings.filterAccounts.contains(where: { $0.key == account }) { account = "all" }
        if source != "all", !settings.sources.contains(where: { $0.id == source }) { source = "all" }
    }
}

extension CoreContract {
    static var usageProviders: [String] { agentProviders.flatMap { $0 == "codex" ? [$0, "chatgpt-work"] : [$0] } }
    static func usageProvider(_ provider: String) -> String { provider == "chatgpt-work" ? provider : agentProvider(provider) }
    static func quotaProviderName(_ provider: String) -> String { agentProvider(provider) == "codex" ? "Codex · ChatGPT Work" : Format.provider(provider) }
}

enum PanelAccountPreference {
    struct Choice: Codable { var mode = "auto"; var keys: [String] = [] }
    struct Preference: Codable { var version = 2; var providers: [String: Choice] = [:] }
    static func decode(_ json: String) -> Preference {
        guard let value = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any] else { return Preference() }
        if value["version"] != nil || value["providers"] != nil {
            guard value["version"] as? Int == 2, let providers = value["providers"] as? [String: Any] else { return Preference() }
            return Preference(providers: providers.mapValues { row in
                guard let choice = row as? [String: Any], choice["mode"] as? String == "custom", let keys = choice["keys"] as? [String] else { return Choice() }
                return Choice(mode: "custom", keys: keys)
            })
        }
        return Preference(providers: value.compactMapValues { ($0 as? [String]).map { Choice(mode: "custom", keys: $0) } })
    }
    static func migrated(_ json: String) -> String {
        String(data: (try? JSONEncoder().encode(decode(json))) ?? Data(), encoding: .utf8) ?? "{}"
    }
    static func migrateAntigravity(_ aliases: [String: String], defaults: UserDefaults = .standard) {
        let encoder = JSONEncoder(); encoder.outputFormatting = .sortedKeys
        let marker = (try? encoder.encode(aliases)).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
        guard defaults.string(forKey: NativePanelKey.aliasMigration.rawValue) != marker else { return }
        func key(_ value: String) -> String { aliases[value] ?? (value.hasPrefix("agy:") ? "antigravity:" + value.dropFirst(4) : value) }
        var pref = decode(defaults.string(forKey: NativePanelKey.accounts.rawValue) ?? defaults.string(forKey: NativePanelKey.accountsLegacy.rawValue) ?? "{}")
        if let old = pref.providers.removeValue(forKey: "agy") {
            let current = pref.providers["antigravity"]
            let values = ((current?.keys ?? []) + old.keys).map(key)
            var seen = Set<String>()
            pref.providers["antigravity"] = Choice(mode: current?.mode == "custom" || old.mode == "custom" ? "custom" : "auto", keys: values.filter { seen.insert($0).inserted })
            defaults.set(String(data: (try? JSONEncoder().encode(pref)) ?? Data(), encoding: .utf8), forKey: NativePanelKey.accounts.rawValue)
        }
        for (name, value) in defaults.dictionaryRepresentation() where name.hasPrefix(NativePanelKey.Prefix.quota.rawValue) {
            if let range = name.range(of: ".agy:") {
                let start = name.index(after: range.lowerBound), next = String(name[..<start]) + key(String(name[start...]))
                if defaults.object(forKey: next) == nil { defaults.set(value, forKey: next) }
            }
        }
        defaults.set(marker, forKey: NativePanelKey.aliasMigration.rawValue)
    }
    static func automatic(_ json: String, provider: String) -> Bool { decode(json).providers[provider]?.mode != "custom" }
    static func selections(_ json: String, accounts: [AgentAccount], order: [String]) -> [String: [String]] {
        let preference = decode(json)
        let eligible = accounts.filter { $0.archived != true && $0.quotaEnabled }
        let sorted = eligible.sorted { (order.firstIndex(of: $0.key) ?? Int.max) < (order.firstIndex(of: $1.key) ?? Int.max) }
        var result: [String: [String]] = [:]
        for provider in Set(eligible.map(\.provider)).union(preference.providers.keys) {
            let keys = sorted.filter { $0.provider == provider }.map(\.key)
            let choice = preference.providers[provider] ?? Choice()
            let automatic = sorted.filter { CoreContract.sameAgent($0.provider, provider) && preference.providers[$0.provider]?.mode != "custom" }.prefix(5).filter { $0.provider == provider }.map(\.key)
            let selected = choice.mode == "custom" ? choice.keys.filter { keys.contains($0) } : automatic
            result[provider] = selected.reduce(into: [String]()) { if !$0.contains($1) { $0.append($1) } }
        }
        return result
    }
    static func includeNew(_ account: AgentAccount, accounts: [AgentAccount], order: [String] = [], defaults: UserDefaults = .standard) {
        guard account.archived != true, account.quotaEnabled else { return }
        let raw = defaults.string(forKey: NativePanelKey.accounts.rawValue) ?? defaults.string(forKey: NativePanelKey.accountsLegacy.rawValue) ?? "{}"
        var pref = decode(raw)
        let choice = pref.providers[account.provider]
        var keys = choice?.mode == "custom" ? choice?.keys ?? [] : selections(raw, accounts: accounts.filter { $0.key != account.key }, order: order)[account.provider] ?? []
        guard !keys.contains(account.key) else { return }
        keys.append(account.key)
        pref.providers[account.provider] = Choice(mode: "custom", keys: keys)
        defaults.set(String(data: (try? JSONEncoder().encode(pref)) ?? Data(), encoding: .utf8), forKey: NativePanelKey.accounts.rawValue)
    }
    static func observeAccounts(_ accounts: [AgentAccount], previous: [AgentAccount]? = nil, order: [String] = [], aliases: [String: String] = [:], defaults: UserDefaults = .standard) {
        func canonical(_ key: String) -> String { aliases[key] ?? (key.hasPrefix("agy:") ? "antigravity:" + key.dropFirst(4) : key) }
        let known = Set((defaults.stringArray(forKey: NativePanelKey.knownAccounts.rawValue) ?? previous?.map(\.key) ?? accounts.map(\.key)).map(canonical))
        let existing = accounts.filter { known.contains($0.key) }
        for account in accounts where !known.contains(account.key) { includeNew(account, accounts: existing, order: order, defaults: defaults) }
        let next = known.union(accounts.map(\.key)).sorted()
        if defaults.stringArray(forKey: NativePanelKey.knownAccounts.rawValue) != next { defaults.set(next, forKey: NativePanelKey.knownAccounts.rawValue) }
    }
    static func encode(_ selections: [String: [String]], automatic: Set<String> = []) -> String {
        var value = Preference(providers: selections.mapValues { Choice(mode: "custom", keys: $0) })
        for provider in automatic { value.providers[provider] = Choice() }
        return String(data: (try? JSONEncoder().encode(value)) ?? Data(), encoding: .utf8) ?? "{}"
    }
}

struct Tokens: Codable, Equatable {
    var input: Double = 0, output: Double = 0, cacheRead: Double = 0, cacheWrite: Double = 0
    var allInput: Double { input + cacheRead + cacheWrite }
    var cacheRate: Double? { allInput > 0 ? cacheRead / allInput : nil }
}
struct Aggregate: Codable, Identifiable, Equatable {
    var key = "", tokens = Tokens(), total: Double = 0, cost: Double = 0, pricedTokens: Double = 0
    var events: Double? = nil
    var nativeCredits: [String: NativeCreditsTotal]?
    var hasNativeCredits: Bool { nativeCredits?.values.contains { $0.requests > 0 } == true }
    var costAvailable: Bool { pricedTokens > 0 || (total == 0 && !hasNativeCredits) }
    var id: String { key }
}
struct NativeCreditsTotal: Codable, Equatable {
    var credits: Double, billable: Double, nonBillable: Double, unknownBillability: Double
    var requests: Int
    var originalCredits: Double?, originalCreditsRequests: Int?
    var billableRequests: Int?, nonBillableRequests: Int?, unknownBillabilityRequests: Int?
}
struct QuotaWindow: Codable, Equatable, Identifiable {
    var name: String, usedPercent: Double, windowMinutes: Int?, resetsAt: Double?
    var stableId: String?, groupId: String?, groupName: String?
    var id: String { stableId.flatMap { $0.isEmpty ? nil : $0 } ?? name }
    var estimateGroup: String { groupId.flatMap { $0.isEmpty ? nil : $0 } ?? groupLabel }
    var groupLabel: String { groupName.flatMap { $0.isEmpty ? nil : $0 } ?? name.components(separatedBy: " · ").dropLast().joined(separator: " · ") }
    enum CodingKeys: String, CodingKey { case name, usedPercent, windowMinutes, resetsAt, groupId, groupName; case stableId = "id" }
}
struct QuotaType: Codable, Equatable, Identifiable {
    var provider: String
    var id: String
    var label: String
}
struct ResetCredit: Codable, Equatable, Identifiable {
    var id: String, status: String, expiresAt: Double?, title: String?
}
struct BankReset: Codable, Equatable { var availableCount: Int, credits: [ResetCredit]? }
struct Balance: Codable, Equatable, Identifiable {
    var currency: String, total: String, granted: String, toppedUp: String
    var id: String { currency }
    /// The provider split the balance into bonus and top-up, and at least one part is not zero.
    var hasComposition: Bool {
        let parts = [granted, toppedUp].map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        return !parts.isEmpty && parts.contains { Double($0).map { $0 != 0 } ?? true }
    }
}
struct ExtraUsageWallet: Codable, Equatable {
    var currency: String, total: String
    var balance: String?, monthlyLimitEnabled: Bool?, monthlyLimit: String?, monthlyUsed: String?
    func amount(_ value: String?) -> String { value.map { currency + " " + $0 } ?? L("未提供") }
    var monthlyLimitLabel: String {
        if monthlyLimitEnabled == true { return L("月度上限 ") + amount(monthlyLimit) }
        return monthlyLimitEnabled == false ? L("月度上限未启用") : L("月度上限状态未提供")
    }
}
struct CreditsBalance: Codable, Equatable { var hasCredits: Bool, unlimited: Bool, balance: String? }
struct AccountIdentity: Codable, Equatable {
    var key: String, email: String
    var providerAccountId: String? = nil
    var subscription: String?, checkedAt: Double?, stale: Bool?
    var displayName: String {
        if !email.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return email }
        if let providerAccountId { return L("账户 ID") + " " + providerAccountId }
        if key.hasPrefix("qoder:") || key.hasPrefix("qoder-cn:") { return L("身份已确认") }
        return key.isEmpty ? L("身份已确认") : key
    }
    var summary: String { displayName + (subscription.map { " · " + $0 } ?? L(" · 订阅未知")) + (stale == true ? L(" · 订阅待更新") : "") }
}
struct QuotaMeter: Codable, Equatable, Identifiable {
    var id: String
    var group: String? = nil
    var label: String
    var used: Double
    var usedKnown: Bool? = nil
    var total: Double? = nil, remaining: Double? = nil, overage: Double? = nil
    var unit: String
    var resetsAt: Double? = nil
    var estimated: Bool? = nil
    var unitLabel: String {
        switch unit {
        case "usd": return "$"
        case "cny": return "¥"
        case "requests": return L("次")
        case "points": return L("点")
        default: return L("积分")
        }
    }
    private func amount(_ value: Double) -> String {
        guard value.isFinite else { return "—" }
        let text = String(format: value.rounded() == value ? "%.0f" : "%.2f", value == 0 ? 0.0 : value)
        switch unit {
        case "usd", "cny": return unitLabel + text
        default: return text
        }
    }
    var summary: String {
        let suffix = unit == "usd" || unit == "cny" ? "" : " " + unitLabel
        var text: String
        if usedKnown == false {
            text = remaining.map { L("剩余 ") + amount($0) + suffix } ?? "—"
        } else {
            text = total.map { amount(used) + " / " + amount($0) + suffix } ?? amount(used) + suffix
            if let remaining { text += L(" · 剩余 ") + amount(remaining) }
        }
        if let overage, overage > 0 { text += L(" · 超额 ") + amount(overage) }
        if estimated == true { text += L(" · 估算") }
        return text
    }
    var availableCredits: Double? { remaining ?? total.flatMap { usedKnown == false ? nil : max(0, $0 - used) } }
    var remainingSummary: String {
        if availableCredits == nil && total == nil && usedKnown != false { return summary }
        let suffix = unit == "credits" ? " Credits" : " " + unitLabel
        return (availableCredits.map(amount) ?? "—") + (total.map { " / " + amount($0) } ?? "") + suffix
    }
    var fraction: Double? {
        guard usedKnown != false, let total, total > 0 else { return nil }
        return min(max(used / total, 0), 1)
    }
}
struct Quota: Codable, Equatable, Identifiable {
    var presentationHiddenTypes: Set<String>? = nil
    var presentationGroupsWindows: Bool? = nil
    var observationRevision: UInt64? = nil
    var identity: AccountIdentity? = nil
    var metadataError: String? = nil
    var extraUsage: ExtraUsageWallet? = nil
    var credits: CreditsBalance?, creditsUpdatedAt: Double?
    var sourceId: String, accountId: String, provider: String, name: String, updatedAt: Double, origin: String
    var balances: [Balance]?, isAvailable: Bool?
    var windows: [QuotaWindow], bankReset: BankReset?, bankUpdatedAt: Double?, plan: String?, error: String?
    /// The core's reading of `plan`: the provider reported a free tier.
    var freePlan: Bool? = nil
    var meters: [QuotaMeter]? = nil
    var subscriptionExpiresAt: Double? = nil
    var snapshotAt: Double? = nil, staleSince: Double? = nil
    var notice: String? = nil
    var id: String { provider + ":" + accountId }
    var visibleMeters: [QuotaMeter] {
        let visible = (meters ?? []).filter { meter in
            !(isCreditMeter(meter) && meter.total == 0 && meter.used == 0 && (meter.remaining ?? 0) <= 0 && (meter.overage ?? 0) <= 0)
        }
        guard ["qoder", "qoder-cn"].contains(provider) else { return visible }
        let order = ["userQuota", "addOnQuota", "orgResourcePackage"]
        return visible.sorted { (order.firstIndex(of: $0.id) ?? order.count) < (order.firstIndex(of: $1.id) ?? order.count) }
    }
    func isCreditMeter(_ meter: QuotaMeter) -> Bool {
        ["qoder", "qoder-cn"].contains(provider) || meter.unit == "credits"
    }
    var cardIdentity: String? {
        if ["qoder", "qoder-cn"].contains(provider) {
            return identity?.email.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false ? identity?.email : nil
        }
        return identity?.displayName
    }
    func meterSummary(_ meter: QuotaMeter) -> String {
        isCreditMeter(meter) ? meter.remainingSummary : meter.summary
    }
    /// Shown data age: the provider's own snapshot time when it reports one.
    var snapshotAge: Double? {
        if let snapshotAt, snapshotAt > 0 { return snapshotAt }
        return updatedAt > 0 ? updatedAt : nil
    }
    var isStale: Bool { (staleSince ?? 0) > 0 }
    /// Any provider whose windows share a group name is shown grouped, like Antigravity models.
    var groupsWindows: Bool {
        if let presentationGroupsWindows { return presentationGroupsWindows }
        if provider == "codex" { return false }
        if provider == "antigravity" { return true }
        var counts: [String: Int] = [:]
        for window in windows where !(window.groupName ?? "").isEmpty { counts[window.groupLabel, default: 0] += 1 }
        return counts.values.contains { $0 > 1 }
    }
    func quotaType(_ id: String, _ label: String) -> QuotaType {
        QuotaType(provider: CoreContract.agentProvider(provider), id: id, label: label)
    }
    func quotaType(_ window: QuotaWindow) -> QuotaType {
        let group = window.estimateGroup
        if !group.isEmpty && (groupsWindows || group.hasPrefix("limits:") || group.hasPrefix("seven_day_")) {
            let label = window.groupLabel
            let key = group.lowercased()
            let aliases = ["gemini models": "gemini", "claude and gpt models": "claude-gpt", "gemini 4 argon": "gemini-4-argon"]
            let id = provider == "antigravity" ? aliases[key] ?? key : key
            return quotaType("window:" + id, label.hasSuffix(" · 7d") ? String(label.dropLast(5)) : label.isEmpty ? group : label)
        }
        return quotaType("windows", "订阅额度")
    }
    func quotaType(_ meter: QuotaMeter) -> QuotaType { quotaType("meter:" + meter.id, meter.label) }
    var quotaTypes: [QuotaType] {
        var types = windows.map(quotaType) + visibleMeters.map(quotaType)
        if balances?.isEmpty == false { types.append(quotaType("balance", "可用余额")) }
        if extraUsage != nil { types.append(quotaType("extraUsage", "额外用量余额")) }
        if let credits, credits.hasCredits || credits.unlimited || credits.balance != nil { types.append(quotaType("credits", "Credits")) }
        if types.isEmpty, ["qoder", "qoder-cn"].contains(provider),
           queryFailure == nil, visibleNotice == nil, metadataError == nil {
            types.append(quotaType("empty", "空额度卡片"))
        }
        var seen = Set<String>()
        return types.filter { seen.insert($0.id).inserted }
    }
    var hasQuotaContent: Bool {
        !windows.isEmpty || !visibleMeters.isEmpty || !(balances ?? []).isEmpty || extraUsage != nil || credits != nil
    }
    var visibleNotice: String? {
        guard let text = notice?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return nil }
        return text
    }
    var queryFailure: String? {
        guard let reason = error?.trimmingCharacters(in: .whitespacesAndNewlines), !reason.isEmpty else { return nil }
        return reason
    }
}
struct SyncIssue: Codable, Equatable { var path: String?; var message: String; var code: String?; var step: Int? }
func syncFailureReason(error: String?, partial: Bool?, issues: [SyncIssue]?) -> String? {
    if let error { return error }
    guard partial == true else { return nil }
    let visible = (issues ?? []).filter { $0.code != "unknownModel" && $0.code != "missingHistoryBase" }
    if !(issues ?? []).isEmpty && visible.isEmpty { return nil }
    return visible.isEmpty ? L("部分记录需要处理") : visible.map { ($0.path.map { $0 + " · " } ?? "") + $0.message }.joined(separator: "；")
}
struct SourceStatus: Codable, Equatable {
    var partial: Bool?, issues: [SyncIssue]?, forkHistoryIssues: [SyncIssue]?
    var updatedAt: Double?, files: Int?, readBytes: Int?, error: String?
    var failureReason: String? { syncFailureReason(error: error, partial: partial, issues: issues) }
}
struct AutomaticValuationStatus: Codable, Equatable { var state: String?, note: String?, accountKey: String?, updatedAt: Double? }
struct AutomaticValuationConfig: Codable, Equatable { var enabled: Bool, consentVersion: Int; var mode: String? }
struct SourceSummary: Codable, Identifiable, Equatable { var id: String, name: String, provider: String, enabled: Bool, status: SourceStatus?, accountIds: [String]?; var autoValuationStatus: AutomaticValuationStatus? }
struct DayModel: Codable, Identifiable, Equatable {
    var day: String, model: String, usage: Aggregate
    var id: String { day + ":" + model }
}
struct PricingGap: Codable, Identifiable, Equatable {
    var model: String, priceId: String?, tokens: Tokens, unpricedTokens: Double
    var id: String { model }
    func resolved(prices: [ModelPrice], mappings: [String: String]) -> Bool {
        let price: ModelPrice?
        if let mapped = mappings[model] { price = prices.first { $0.id == mapped } }
        else if let exact = prices.first(where: { $0.id == model }) { price = exact }
        else {
            let matches = prices.filter { $0.id.split(separator: "/", maxSplits: 1).dropFirst().first.map(String.init) == model }
            price = matches.count == 1 ? matches.first : nil
        }
        guard let price, !model.hasPrefix("antigravity-unknown-") else { return false }
        return [(tokens.input, price.input), (tokens.output, price.output), (tokens.cacheRead, price.cacheRead), (tokens.cacheWrite, price.cacheWrite)].allSatisfy { $0.0 == 0 || ($0.1.map { $0.isFinite && $0 >= 0 } ?? false) }
    }
    var missing: String { [(L("输入"), tokens.input), (L("输出"), tokens.output), (L("缓存读取"), tokens.cacheRead), (L("缓存写入"), tokens.cacheWrite)].filter { $0.1 > 0 }.map { $0.0 }.joined(separator: "、") }
}
struct AccountConnection: Codable, Equatable { var sourceId: String; var profileId: String? }
struct AgentConfiguration: Codable, Equatable, Identifiable {
    var provider: String, enabled: Bool, machineIds: [String]
    var id: String { provider }
}
struct AccountDeviceSettings: Codable, Equatable { var machineId: String; var preCommand: String; var preCommandResetRequired: Bool? = nil }
struct AntigravityLoginState: Decodable {
    var id: String, phase: String, message: String, authUrl: String?
    var authenticated: Bool, identityConfirmed: Bool
    var identity: AccountIdentity?, current: Bool?, metadataError: String?
    var accountStatus: AccountDeviceStatus?
    var workspaceConfirmationRequired: Bool?
}
struct AccountTarget: Decodable, Identifiable {
    var accountKey: String, accountName: String, provider: String, sourceId: String, sourceName: String, path: String, machineId: String, machineName: String
    var profileId: String?, current: Bool?, credential: Bool?, checkedAt: Double?, reason: String?
    var canWake: Bool, canSwitch: Bool
    var canDraft: Bool? = nil, available: Bool? = nil, draftReason: String? = nil
    var bound: Bool? = nil
    var nativeConnectionId: String? = nil
    var id: String { accountKey + ":" + sourceId + ":" + (profileId ?? "") }
    var displayMachine: String { machineId == "local" ? L("本机") : machineName }
    var wakeupLocationLabel: String {
        let location = path.count > 55 ? "…" + path.suffix(54) : path
        let state = available == false ? L(" · 已暂停") : canWake ? "" : L(" · 执行待确认")
        return [displayMachine, location].joined(separator: " · ") + state
    }
}
struct AccountTargetRefresh: Decodable {
    struct Issue: Decodable { var message: String }
    var issues: [Issue]
}
struct AccountDeviceStatus: Codable, Equatable, Identifiable {
    var identity: AccountIdentity? = nil
    var metadataError: String? = nil
    var authenticated: Bool?, identityConfirmed: Bool?
    var accountKey: String, sourceId: String, machineId: String
    var current: Bool?, credential: Bool?, checkedAt: Double?, error: String?, note: String?
    var id: String { accountKey + ":" + sourceId }
    var identitySummary: String? {
        guard let identity else { return authenticated == true ? L("登录有效 · 账户身份待确认") : nil }
        return (current == nil ? L("当前登录 ") : current == false ? L("身份不一致 · 当前登录 ") : L("正在使用 ")) + identity.summary + (error != nil ? L(" · 上次检查") : "")
    }
    var machineIdentitySummary: String? { identity.map { L("当前登录 ") + $0.summary + (error != nil ? L(" · 上次检查") : "") } }
}
struct AccountDeviceCounts: Equatable {
    let total: Int, logged: Int, using: Int
    let pending: Bool
    init(accountKey: String, machines: [String], rows: [AccountDeviceStatus]) {
        let ids = Set(machines)
        let matching = rows.filter { $0.accountKey == accountKey }
        total = ids.count
        logged = ids.filter { id in matching.contains { $0.machineId == id && ($0.current == true || $0.credential == true) } }.count
        using = ids.filter { id in matching.contains { $0.machineId == id && $0.current == true } }.count
        pending = ids.contains { id in let rows = matching.filter { $0.machineId == id }; return rows.isEmpty || rows.contains { $0.current == nil || $0.credential == nil || $0.error != nil } }
    }
    var loginText: String { L("已登录设备 {0}/{1}" , logged, total) }
    var usageText: String { L("使用中设备 {0}/{1}" , using, total) }
    var inlineSummary: String { L("已登录 {0}/{1} · 使用中 {2}/{3}", logged, total, using, total) }
    var summary: String { loginText + " · " + usageText + (pending ? L(" · 有设备待确认") : "") }
}
struct QuotaResetNotificationSettings: Codable, Equatable {
    var unexpected: Bool?
    var natural: Bool?
}

struct AgentAccount: Codable, Equatable, Identifiable {
    var upstreamIdentity: String?
    var pendingName: Bool?
    var quotaResetNotifications: QuotaResetNotificationSettings?
    var quotaRefreshSeconds: Int?
    var deviceSettings: [AccountDeviceSettings]?
    var connections: [AccountConnection]?
    var identityKey: String?
    var profileRefs: [String] { Array(Set(([quotaProfileId].compactMap { $0 }) + (connections ?? []).compactMap(\.profileId))).sorted() }
    func uses(_ source: AgentSource) -> Bool { provider == source.provider && (source.accountId == id || source.managedHomeId.map { home in profileRefs.contains { $0.hasPrefix(home + ":") } } == true) }
    var quotaProfileId: String?
    var id = UUID().uuidString, name = "", provider = "codex", quotaEnabled = true
    var quotaSourceId: String?
    var archived: Bool?
    var key: String { provider + ":" + id }
}
struct HealthStats: Codable, Equatable {
    let n: Int
    let min, p10, p25, p50, p75, p90, p95, p99, max, mean: Double
}
struct HealthRow: Codable, Equatable {
    let agent, model, day: String
    let speed, ttft, throughput: HealthStats?
}
struct ModelHealth: Codable, Equatable {
    let defaultModels: [String: String]?
    let days: [String]
    let rows: [HealthRow]
}
struct Dashboard: Codable, Equatable {
    var modelHealth: ModelHealth?
    var billingSummary: CodexBillingSummary?
    var generatedAt: Double = 0, summary = Aggregate(), heatmap: [Aggregate] = [], models: [Aggregate] = []
    var trendDays: [Aggregate] = [], dayModels: [DayModel] = [], pricingGaps: [PricingGap] = []
    var heatmapDayModels: [DayModel]? = nil
    var modelOptions: [String]? = nil
    var modelDisplayNames: [String: String]? = nil
    func modelName(_ key: String) -> String { modelDisplayNames?[key] ?? key }
    var quotaOrder: [String]? = nil, quotaEstimates: [QuotaEstimate]? = nil, creditEstimates: [QuotaEstimate]? = nil
    var automaticEstimateSummaries: [QuotaEstimate]?
    var quotas: [Quota] = [], sources: [SourceSummary] = []
    /// Same filters over the preceding equal run of natural days; nil for "all".
    var comparison: PeriodComparison? = nil
}
struct PeriodSide: Codable, Equatable {
    var start = "", end = ""
    var total: Double = 0, cost: Double = 0, pricedTokens: Double = 0
    var recordCount: Double = 0
    var pricingComplete = true
}
struct PeriodComparison: Codable, Equatable {
    var current = PeriodSide(), previous = PeriodSide()
    var currentOpen = false
}
/// The previous-period line under an analysis KPI, shared with the Windows/Linux rules.
struct PeriodChange: Equatable {
    enum Direction: String { case up, down, flat }
    var text: String, direction: Direction?, note: String, title: String
    static func make(_ comparison: PeriodComparison?, cost: Bool) -> PeriodChange? {
        guard let comparison else { return nil }
        let current = comparison.current, previous = comparison.previous
        let note = ""
        let title = L("上一周期：{0} – {1}", previous.start, previous.end)
        func result(_ text: String, _ direction: Direction? = nil) -> PeriodChange { PeriodChange(text: text, direction: direction, note: note, title: title) }
        if previous.recordCount <= 0 { return result(L("上一周期无记录")) }
        let now = cost ? current.cost : current.total, before = cost ? previous.cost : previous.total
        guard before > 0 else { return now > 0 ? result(L("上一周期为 0")) : result(L("与上一周期持平"), .flat) }
        let percent = (now - before) / before * 100, rounded = Int(abs(percent).rounded())
        let direction: Direction = rounded == 0 ? .flat : percent > 0 ? .up : .down
        let change = direction == .flat ? L("持平") : (direction == .up ? "↑" : "↓") + "\(rounded)%"
        let days = PeriodChange.days(current.start, current.end)
        return result(days == 1 && comparison.currentOpen ? L("较昨日全天 {0}", change) : L("较前 {0} 天 {1}", days, change), direction)
    }
    private static let daysLock = NSLock()
    private static let utcDayFormatter: DateFormatter = {
        let formatter = DateFormatter()
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone(identifier: "UTC")
        formatter.dateFormat = "yyyy-MM-dd"
        return formatter
    }()
    static func days(_ start: String, _ end: String) -> Int {
        daysLock.lock(); defer { daysLock.unlock() }
        guard let a = utcDayFormatter.date(from: start), let b = utcDayFormatter.date(from: end) else { return 1 }
        return Int((b.timeIntervalSince(a) / 86400).rounded()) + 1
    }
    /// Values of the selected days only; trendDays may start earlier than the range.
    static func series(_ days: [Aggregate], _ comparison: PeriodComparison?, cost: Bool) -> [Double] {
        guard let range = comparison?.current else { return [] }
        return days.filter { $0.key >= range.start && $0.key <= range.end }.map { cost ? $0.cost : Double($0.total) }
    }
}
struct DashboardStatus: Decodable {
    var quotas: [Quota], sources: [SourceSummary]
    var quotaOrder: [String]?, quotaEstimates: [QuotaEstimate]?, creditEstimates: [QuotaEstimate]?
    var automaticEstimateSummaries: [QuotaEstimate]?
}
extension Dashboard {
    /// generatedAt marks readiness; payload timestamps remain part of equality.
    func hasSameContent(as next: Dashboard) -> Bool {
        guard (generatedAt > 0) == (next.generatedAt > 0) else { return false }
        var value = next; value.generatedAt = generatedAt
        return self == value
    }
    func presentationEstimates(account: String, credits: Bool = false) -> [QuotaEstimate] {
        ((credits ? creditEstimates : quotaEstimates) ?? []).filter { $0.accountKey == account }
        + (automaticEstimateSummaries ?? []).filter { $0.accountKey == account && ($0.kind == "credits") == credits }
    }
    mutating func applyStatus(_ status: DashboardStatus) {
        quotas = status.quotas; sources = status.sources; quotaOrder = status.quotaOrder
        quotaEstimates = status.quotaEstimates; creditEstimates = status.creditEstimates
        automaticEstimateSummaries = status.automaticEstimateSummaries
    }
}
struct ProxySettings: Codable, Equatable { var mode = "system", url = "" }
struct ProxyAddressDraft: Equatable {
    var scheme = "http", host = "127.0.0.1", port = "7890", customURL = ""
    init(url: String) {
        customURL = url
        guard !url.isEmpty else { return }
        guard let parts = URLComponents(string: url), let scheme = parts.scheme, ["http", "https", "socks5", "socks5h"].contains(scheme), let host = parts.host, !host.isEmpty,
              parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil, ["", "/"].contains(parts.path) else { self.scheme = "url"; return }
        self.scheme = scheme; self.host = host.trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
        self.port = parts.port.map(String.init) ?? (scheme == "http" ? "80" : scheme == "https" ? "443" : "1080")
    }
    var url: String {
        if scheme == "url" { return customURL }
        let hostname = host.trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
        guard !hostname.isEmpty, !hostname.contains(where: { $0.isWhitespace || "/@?#".contains($0) }), let number = Int(port.trimmingCharacters(in: .whitespacesAndNewlines)), (1...65535).contains(number) else { return "invalid-proxy-address" }
        return scheme + "://" + (hostname.contains(":") ? "[" + hostname + "]" : hostname) + ":" + port.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}
struct SubscriptionConfig: Codable, Equatable {
    var mode = "", credentialRef = "", workspaceId = ""
    var nativeConfigDir: String?
}
struct AgentSource: Codable, Equatable, Identifiable {
    var isDirectorySource: Bool { subscription == nil && !path.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    // Recognize only generated local labels. Keep the persisted name and SSH aliases intact.
    var displayName: String {
        guard hostId == nil, !unbound else { return name }
        let brand = Format.provider(provider)
        guard ["本机", "Local", "local"].contains(where: { name == brand + " · " + $0 }) else { return name }
        return brand + " · " + L("本机")
    }
    var displayLocation: String {
        guard !path.isEmpty else { return displayName }
        let shortened = path.count > 60 ? "…" + path.suffix(59) : path
        return displayName + " · " + shortened
    }
    var machineBinding: String?
    var lastMachineName: String?
    var unbound: Bool { machineBinding == "unbound" }
    var autoValuation: AutomaticValuationConfig?
    var subscription: SubscriptionConfig?
    var codexHomeId: String?
    var agyHomeId: String?
    var managedHomeId: String? { codexHomeId ?? agyHomeId }
    var id = UUID().uuidString, name = "", provider = "codex", accountId = ""
    var path = "", hostId: String?, enabled = true, quotaCommand = "", quotaPreCommand = "", codexBinary = CoreContract.binaries["codex"]!, agyBinary: String? = CoreContract.binaries["antigravity"], proxy: ProxySettings?
}
enum CollectionMode: CaseIterable {
    case history, records, live
    var title: String {
        switch self {
        case .history: L("仅保留历史")
        case .records: L("仅采集记录")
        case .live: L("采集记录并监控会话")
        }
    }
}

struct Host: Codable, Equatable, Identifiable {
    var monitoringEnabled: Bool?
    var sessionMonitoringEnabled: Bool?
    var quotaMonitoringEnabled: Bool?
    var id = UUID().uuidString, name = "", target = "", port: Int?, identityFile = "", shell = "/bin/bash", preCommand = "", enabled = true
    var metrics = ["cpu", "memory", "gpu", "filesystems", "disk", "network"], devices: [String] = []
    var details: [String]? = Host.defaultDetailKeys
    static let defaultDetailKeys = ["uptime", "cpuTimes", "memoryCache", "swap", "fsAvailable", "fsType", "inodes", "diskIops", "diskBusy", "networkTotals", "networkErrors", "gpuMemory", "gpuThermals"]
    var authMode: String?, username: String?, passwordRef: String?
    static var detailOptions: [(String, String)] { [("uptime", L("连续运行时间")), ("cpuTimes", L("CPU 时间分布")), ("memoryCache", L("内存缓存 / Buffer")), ("swap", "Swap"), ("fsAvailable", L("文件系统可用空间")), ("fsType", L("文件系统类型 / 设备")), ("inodes", "inode"), ("diskIops", L("磁盘 IOPS")), ("diskBusy", L("磁盘忙碌率")), ("networkTotals", L("累计流量")), ("networkErrors", L("网络错误 / 丢包")), ("gpuMemory", L("GPU 显存")), ("gpuThermals", L("GPU 温度 / 功耗"))] }
    var connectionIdentity: String { [target, port.map(String.init) ?? "", identityFile, shell, preCommand, authMode ?? "ssh", username ?? "", passwordRef ?? ""].joined(separator: "\u{0}") }
    /// Copyable OpenSSH command; credentials are never embedded.
    var sshCommand: String {
        func quote(_ value: String) -> String {
            value.range(of: #"^[A-Za-z0-9_./:@=,+~-]+$"#, options: .regularExpression) != nil ? value : "'" + value.replacingOccurrences(of: "'", with: "'\\''") + "'"
        }
        var arguments = ["ssh"]
        if let port { arguments += ["-p", String(port)] }
        if !identityFile.isEmpty { arguments += ["-i", quote(identityFile)] }
        let destination = !(username ?? "").isEmpty && !target.contains("@") ? username! + "@" + target : target
        if destination.hasPrefix("-") { arguments.append("--") }
        arguments.append(quote(destination))
        return arguments.joined(separator: " ")
    }
    func shows(_ key: String) -> Bool { details?.contains(key) ?? true }
    // Also filter retained samples immediately when the device selection changes.
    func selectedDevices(_ group: String, _ rows: [DeviceMetric]?) -> [DeviceMetric] {
        guard metrics.contains(group) else { return [] }
        let selected = Set(devices.filter { $0.hasPrefix(group + ":") })
        return (rows ?? []).filter { (selected.isEmpty && (group != "filesystems" || MonitorSelection.recommendedFilesystem($0.id, type: $0.type))) || (group == "cpu" && $0.id == "cpu") || selected.contains(group + ":__all__") || selected.contains(group + ":" + $0.id) }
    }
}
struct AppearanceSettings: Codable, Equatable {
    var language = "zh-CN"
    var theme = "system", accent = "indigo", chartPalette = "classic", chartContrast = "high"
    var settingsAgentIds: [String]? = nil
    init() {}
    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        language = AieyesLocale.normalize(try container.decodeIfPresent(String.self, forKey: .language))
        theme = try container.decodeIfPresent(String.self, forKey: .theme) ?? "system"
        accent = try container.decodeIfPresent(String.self, forKey: .accent) ?? "indigo"
        chartPalette = try container.decodeIfPresent(String.self, forKey: .chartPalette) ?? "classic"
        chartContrast = try container.decodeIfPresent(String.self, forKey: .chartContrast) ?? "high"
        settingsAgentIds = try container.decodeIfPresent([String].self, forKey: .settingsAgentIds)
    }
}
struct LocalMonitor: Codable, Equatable {
    var enabled = true
    var metrics = Host().metrics, devices: [String] = [], details: [String]? = Host().details
    var host: Host { var h = Host(); h.id = "local"; h.name = L("本机"); h.target = L("本机"); h.enabled = enabled; h.metrics = metrics; h.devices = devices; h.details = details; return h }
    init() {}
    init(_ h: Host) { enabled = h.enabled; metrics = h.metrics; devices = h.devices; details = h.details }
}
struct NativeConnection: Codable, Equatable, Identifiable {
    var providerAccountId: String? = nil
    var clientKind: String?, authMethod: String?
    var upstreamIdentity: String?, tokenExpiredAt: Double?
    var machineFingerprint: String?, sourceId: String?, sourcePath: String?
    var id: String, provider: String, machineId: String, root: String, configPath: String, selector: String, kind: String
    var accountKey: String?, identityKey: String?
    var email: String, baseUrl: String, models: [String], hasCredential: Bool, status: String, note: String, checkedAt: Double
    var displayName: String { !email.isEmpty ? email : providerAccountId.map { L("账户 ID") + " " + $0 } ?? (kind == "api" ? (baseUrl.isEmpty ? L("原生 API") : baseUrl) : identityKey.map { ["qoder", "qoder-cn"].contains(provider) ? (CoreContract.providerNames[provider] ?? provider) + " · " + $0.dropFirst(provider.count + 1).prefix(12) : (CoreContract.providerNames[provider] ?? provider) + L(" 账户") } ?? L("账户身份待确认")) }
    var clientLabel: String {
        if clientKind == "desktop" { return L("桌面客户端") }
        guard clientKind == "cli" else { return "" }
        return authMethod == "pat" ? L("CLI · 凭据登录（PAT）") : authMethod == "browser" ? L("CLI · 浏览器认证登录") : "CLI"
    }
    // Legacy "pending"/"unavailable" rows read as identified/past accounts; detection is automatic now.
    var statusLabel: String {
        switch status {
        case "stale": return L("打开 {0} 一次即可刷新", CoreContract.providerNames[provider] ?? provider)
        case "remembered", "unavailable": return L("历史账号")
        case "expired": return L("已过期")
        default: return clientKind == "desktop" && identityKey == nil ? L("已登录，账户身份待确认") : L("已识别账户")
        }
    }
}
struct SessionSoundSettings: Codable, Equatable {
    var needsInput: Bool? = true
    var complete: Bool? = true
    var needsInputTone: String? = "default"
    var completeTone: String? = "default"
    var volume: Double? = 1
    var playbackVolume: Float { let value = volume ?? 1; return value.isFinite ? Float(min(1, max(0, value))) : 1 }
    func tone(for kind: String) -> String {
        let selected = (kind == "needsInput" ? needsInputTone : completeTone) ?? "default"
        return CoreContract.sessionSoundTones.contains { $0.id == selected } ? selected : "default"
    }
    func file(for kind: String) -> String? {
        guard ["needsInput", "complete"].contains(kind) else { return nil }
        let selected = tone(for: kind)
        return selected == "default" ? (kind == "needsInput" ? "needs-input" : "complete") : CoreContract.sessionSoundTones.first { $0.id == selected }?.file
    }
}
/// Core `webhooks::Target`: one receiver and the body format it expects.
struct WebhookTarget: Codable, Equatable, Identifiable {
    var id = UUID().uuidString.lowercased()
    var name = "", url = "", format = "json", enabled = true
    static let formats = ["json", "text", "bark", "slack", "wechat", "feishu"]
    static func formatTitle(_ format: String) -> String {
        switch format {
        case "text": return L("纯文本")
        case "bark": return "Bark"
        case "slack": return "Slack"
        case "wechat": return L("企业微信")
        case "feishu": return L("飞书")
        default: return "JSON"
        }
    }
}
/// Core `webhooks::Preferences`. Payloads carry identity fields only, never session content.
struct WebhookSettings: Codable, Equatable {
    var enabled = false
    var targets: [WebhookTarget] = []
    var quotaReset = true, sessionNeedsInput = true, sessionComplete = true, sessionFailed = true, serverAlert = true
}
/// Core `host_history::AlertPreferences`: sustained CPU or memory use above a threshold.
struct ServerAlertSettings: Codable, Equatable {
    var enabled = false
    var cpuPercent: Double = 90, memoryPercent: Double = 90
    var durationSeconds = 300
}
struct Settings: Codable, Equatable {
    var sessionSounds: SessionSoundSettings?
    var quotaAutoResume: Bool?
    var codexFailureAutoResume: Bool?
    var quotaResetNotifications: QuotaResetNotificationSettings?
    var webhooks: WebhookSettings?
    var serverAlerts: ServerAlertSettings?
    var nativeConnections: [NativeConnection]?
    /// Core-owned macOS Keychain consent for Claude Code; never holds the token.
    var claudeKeychain: ClaudeKeychainConsent?
    var codexApis: [CodexAPIConnection]?
    var deletedAccounts: [AgentAccount]?
    var historicalAccounts: [AgentAccount] { accounts + (deletedAccounts ?? []) }
    var historyShowDeletedAccounts: Bool?
    var preciseCounting: Bool?
    /// Settings → Advanced. Hidden free accounts are still queried.
    var hideFreeQuotaCards: Bool?
    var hiddenQuotaTypes: [QuotaType]?
    func hidesQuotaType(_ type: QuotaType) -> Bool {
        hiddenQuotaTypes?.contains { $0.provider == type.provider && $0.id == type.id } == true
    }
    func visibleQuota(_ quota: Quota) -> Quota? {
        let provider = CoreContract.agentProvider(quota.provider)
        let hidden = Set((hiddenQuotaTypes ?? []).filter { $0.provider == provider }.map(\.id))
        guard !hidden.isEmpty else { return quota }
        // Decide from the original reading so hiding the last meter cannot create an empty card.
        let types = quota.quotaTypes
        if !types.isEmpty && types.allSatisfy({ hidden.contains($0.id) }) { return nil }
        var shown = quota
        shown.presentationHiddenTypes = hidden
        shown.presentationGroupsWindows = quota.groupsWindows
        shown.windows.removeAll { hidden.contains(quota.quotaType($0).id) }
        shown.meters?.removeAll { hidden.contains(quota.quotaType($0).id) }
        if hidden.contains("balance") { shown.balances = []; shown.isAvailable = nil }
        if hidden.contains("extraUsage") { shown.extraUsage = nil }
        if hidden.contains("credits") { shown.credits = nil }
        return shown
    }
    /// An account's quota card is hidden only after its provider reported a free plan.
    func hidesFreeQuota(_ account: AgentAccount, quotas: [Quota]) -> Bool {
        hideFreeQuotaCards == true && quotas.contains { $0.freePlan == true && $0.provider == account.provider && $0.accountId == account.id }
    }
    var filterAccounts: [AgentAccount] { accounts + (historyShowDeletedAccounts == true ? deletedAccounts ?? [] : []) }
    func accountFilterName(_ account: AgentAccount) -> String {
        account.name + (accounts.contains { $0.key == account.key } ? (account.archived == true ? L("（已归档）") : "") : L("（已删除）"))
    }
    var agents: [AgentConfiguration]?
    var accountAliases: [String: String]?

    var appearance: AppearanceSettings?

    var configurationIssues: [String]?
    var localDeviceEnabled: Bool?
    var localSessionMonitoringEnabled: Bool?
    var localQuotaMonitoringEnabled: Bool?
    func monitorsQuota(_ id: String) -> Bool {
        if id == "local" { return localQuotaMonitoringEnabled ?? localDeviceEnabled ?? true }
        guard let host = hosts.first(where: { $0.id == id }) else { return false }
        return host.quotaMonitoringEnabled ?? host.enabled
    }
    mutating func setCollection(_ id: String, enabled: Bool, live: Bool? = nil) {
        let quota = monitorsQuota(id)
        if id == "local" {
            localQuotaMonitoringEnabled = quota
            localDeviceEnabled = enabled
            if let live { localSessionMonitoringEnabled = live }
        } else if let index = hosts.firstIndex(where: { $0.id == id }) {
            hosts[index].quotaMonitoringEnabled = quota
            hosts[index].enabled = enabled
            if let live { hosts[index].sessionMonitoringEnabled = live }
        }
    }
    func collectionMode(_ id: String) -> CollectionMode {
        if id == "local" {
            return localDeviceEnabled == false ? .history : localSessionMonitoringEnabled == false ? .records : .live
        }
        guard let host = hosts.first(where: { $0.id == id }), host.enabled else { return .history }
        return host.sessionMonitoringEnabled == false ? .records : .live
    }
    var version = 11, sources: [AgentSource] = [], accounts: [AgentAccount] = [], hosts: [Host] = [], proxy = ProxySettings()
    var refreshSeconds = 300, serverRefreshSeconds = 10, menuMetric = "icon"
    /// The first account's quota ring around the menu bar icon (core `MenuQuotaRing`).
    var menuQuotaRing: MenuQuotaRing?
    var historyRefreshSeconds: Int?, serverForegroundRefreshSeconds: Int?, localMonitor: LocalMonitor?
    var historyInterval: Int { get { historyRefreshSeconds ?? max(10, refreshSeconds) } set { historyRefreshSeconds = newValue } }
    var foregroundInterval: Int { get { serverForegroundRefreshSeconds ?? 2 } set { serverForegroundRefreshSeconds = newValue } }
    var monitoredHosts: [Host] {
        let local = (localMonitor ?? LocalMonitor()).host
        return [local] + hosts.map { var host = $0; host.enabled = host.monitoringEnabled != false; return host }
    }
    func sourceEnabled(_ source: AgentSource, forQuota: Bool = false) -> Bool {
        let configured = (agents ?? []).filter { $0.provider == source.provider }
        let id = source.hostId ?? "local"
        let available = forQuota ? monitorsQuota(id) : collectionMode(id) != .history
        return source.enabled && !source.unbound && available && configured.count <= 1
            && (configured.first.map { $0.enabled && $0.machineIds.contains(source.hostId ?? "local") } ?? true)
    }
    var usageSources: [AgentSource] { sources.filter { $0.provider != "deepseek" && sourceEnabled($0) } }
    var modelMappings: [String: String] = [:]
    var proxyTestUrls: [String]?
}
/// Core `MenuQuotaRing`: the first account's ring around the menu bar icon and up to two labels beside it.
struct MenuQuotaRing: Codable, Equatable {
    var enabled = true
    var values: [String] = ["topReset"]
    static let options = ["topRemaining", "topReset", "bottomRemaining", "bottomReset"]
    static func optionTitle(_ value: String) -> String {
        switch value {
        case "topRemaining": return L("上半圈剩余额度")
        case "topReset": return L("上半圈重置时间")
        case "bottomRemaining": return L("下半圈剩余额度")
        case "bottomReset": return L("下半圈重置时间")
        default: return L("不显示")
        }
    }
}

struct ClaudeKeychainConsent: Codable, Equatable {
    var askedAt: Double = 0, granted = false, result: String?
    var state: String { result ?? (granted ? "granted" : "denied") }
}
struct ClaudeKeychainStatus: Decodable { var granted: Bool?, result: String?, available: Bool? }
enum ModelSearch {
    static func normalized(_ value: String) -> String {
        value.folding(options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive], locale: Locale(identifier: "en_US_POSIX"))
            .replacingOccurrences(of: "([a-z])([0-9])", with: "$1 $2", options: .regularExpression)
            .replacingOccurrences(of: "([0-9])([a-z])", with: "$1 $2", options: .regularExpression)
            .components(separatedBy: CharacterSet.alphanumerics.inverted).filter { !$0.isEmpty }.joined(separator: " ")
    }
    static func terms(_ query: String) -> [String] { normalized(query).split(separator: " ").map(String.init) }
    static func matches(_ price: ModelPrice, terms: [String]) -> Bool {
        let text = normalized(price.id + " " + price.name)
        return terms.allSatisfy { text.contains($0) }
    }
}
struct ModelPrice: Codable, Equatable, Identifiable {
    var id = "", name = "", input: Double?, output: Double?, cacheRead: Double?, cacheWrite: Double?, fetchedAt: Double = 0
}
struct PriceReferenceResult: Decodable {
    var settings: Settings, matched: Int, unmatched: [String], skipped: Int
}
struct CodexAPIConnection: Codable, Equatable, Identifiable {
    var id = "", sourceId = "", name = "OpenAI API", baseUrl = "https://api.openai.com/v1", revision = ""
}
struct CodexSelectedConnection: Decodable { var kind: String; var provider: String?, connectionId: String?, revision: String?, name: String? }
struct CodexBillingSummary: Codable, Equatable {
    var apiCost: Double?, apiTokens: Double?, apiPricedTokens: Double?, apiHistoryTokens: Double?, apiUnmeteredTokens: Double?
    var subscriptionEquivalentCost: Double?, subscriptionTokens: Double?, subscriptionPricedTokens: Double?, unknownTokens: Double?, incompleteRequests: Int?
    var visible: Bool {
        let accountedTokens: Double = (apiTokens ?? 0) + (subscriptionTokens ?? 0)
        let otherTokens: Double = (unknownTokens ?? 0) + (apiUnmeteredTokens ?? 0)
        return accountedTokens + otherTokens > 0 || (incompleteRequests ?? 0) > 0
    }
}
struct GPUMemoryUser: Codable, Equatable, Hashable, Identifiable {
    var user: String, memoryUsedMiB: Double
    var id: String { user }
}
struct DeviceMetric: Codable, Identifiable, Equatable {
    var id: String, name: String?, device: String?, type: String?
    var utilization: Double?, userPercent: Double?, systemPercent: Double?, iowaitPercent: Double?, stealPercent: Double?
    var total: Double?, available: Double?, used: Double?, inodes: Double?, inodesFree: Double?
    var memoryUsedMiB: Double?, memoryTotalMiB: Double?, temperature: Double?, powerWatts: Double?
    var memoryUsers: [GPUMemoryUser]? = nil
    var rxBytes: Double?, txBytes: Double?, rxBytesPerSecond: Double?, txBytesPerSecond: Double?, rxErrors: Double?, txErrors: Double?, rxDrops: Double?, txDrops: Double?
    var readBytesPerSecond: Double?, writeBytesPerSecond: Double?, readIops: Double?, writeIops: Double?, busyMsPerSecond: Double?
}
struct GPUVRAMSegment: Identifiable {
    let user: String?, memoryUsedMiB: Double, start: Double, fraction: Double
    var id: String { user.map { "user:" + $0 } ?? "other" }
    var label: String { user ?? L("其他") }
    var amount: String { Format.bytes(memoryUsedMiB * 1048576) }
    var percent: Double { fraction * 100 }
    var title: String { label + " · " + amount + " · " + Format.percent(percent) }
}
struct GPUVRAMUserGPU: Identifiable {
    let id: String, memoryUsedMiB: Double, percent: Double
    var amount: String { Format.bytes(memoryUsedMiB * 1048576) }
    var percentText: String { Format.percent(percent) }
}
struct GPUVRAMUserDetail: Identifiable {
    let id: String, user: String?
    var gpus: [GPUVRAMUserGPU] = []
    var label: String { user ?? L("其他") }
    var memoryUsedMiB: Double { gpus.reduce(0) { $0 + $1.memoryUsedMiB } }
    var amount: String { Format.bytes(memoryUsedMiB * 1048576) }
}
struct GPUVRAMBreakdown {
    let byGPU: [String: [GPUVRAMSegment]], byUser: [String: GPUVRAMUserDetail]
    var users: [GPUVRAMUserDetail] { Array(byUser.values) }
    static let highVRAMBytes: Double = 48_000_000_000
    static func isHighVRAMHost(_ gpus: [DeviceMetric]) -> Bool {
        gpus.count >= 2 || gpus.reduce(0.0) { $0 + ($1.memoryTotalMiB ?? 0) } * 1048576 >= highVRAMBytes
    }
    static func build(reported: [DeviceMetric], visible: [DeviceMetric], showMemory: Bool, highVramHost: Bool? = nil) -> GPUVRAMBreakdown? {
        guard showMemory, highVramHost == true || isHighVRAMHost(reported) else { return nil }
        var byGPU: [String: [GPUVRAMSegment]] = [:], byUser: [String: GPUVRAMUserDetail] = [:]
        for gpu in visible {
            guard let used = gpu.memoryUsedMiB, let total = gpu.memoryTotalMiB, used > 0, total > 0 else { continue }
            let users = (gpu.memoryUsers ?? []).filter { !$0.user.isEmpty && $0.memoryUsedMiB.isFinite && $0.memoryUsedMiB > 0 }
            let sum = users.reduce(0.0) { $0 + $1.memoryUsedMiB }
            // A process may allocate memory between the device and process queries.
            let scale = sum > used ? used / sum : 1
            var start = 0.0
            func append(_ user: String?, _ size: Double) {
                let part = GPUVRAMSegment(user: user, memoryUsedMiB: size, start: start, fraction: size / total)
                start += part.fraction
                byGPU[gpu.id, default: []].append(part)
                let row = GPUVRAMUserGPU(id: gpu.id, memoryUsedMiB: size, percent: part.percent)
                byUser[part.id, default: .init(id: part.id, user: user)].gpus.append(row)
            }
            for row in users { append(row.user, row.memoryUsedMiB * scale) }
            if used > sum { append(nil, used - sum) }
        }
        guard byUser.values.contains(where: { $0.user != nil }) else { return nil }
        return GPUVRAMBreakdown(byGPU: byGPU, byUser: byUser)
    }
}
struct MemoryMetric: Codable, Equatable {
    var total: Double?, available: Double?, cached: Double?, buffers: Double?, swapTotal: Double?, swapFree: Double?
    var reportedUsed: Double? = nil
    enum CodingKeys: String, CodingKey {
        case total, available, cached, buffers, swapTotal, swapFree
        case reportedUsed = "used"
    }
    var used: Double? { reportedUsed ?? Format.usedCapacity(total, available) }
    var swapUsed: Double? { Format.usedCapacity(swapTotal, swapFree) }
}
/// One address of a host's physical interface. The core already drops loopback, link-local and
/// virtual interfaces, removes duplicates and lists IPv4 first.
struct HostAddress: Codable, Equatable, Hashable {
    var interface: String, family: String, address: String
}
struct MetricSample: Codable, Equatable {
    var timestamp: Double, uptime: Double?, load: [Double], errors: [String: String]
    var cpu: [DeviceMetric]?, memory: MemoryMetric?, gpu: [DeviceMetric]?, filesystems: [DeviceMetric]?, disk: [DeviceMetric]?, network: [DeviceMetric]?
    /// Absent in samples from older cores; the card then shows no address row.
    var addresses: [HostAddress]? = nil
    var highVramHost: Bool? = nil
}
struct HostResult: Codable, Identifiable, Equatable {
    var id: String, name: String, sample: MetricSample?, error: String?
    var sampleSession: String? = nil, sampleVersion: UInt64? = nil
}

/// The server page shows one choice: everything, hosts with issues, paused hosts, or one host.
enum ServerView {
    static let fixed = ["all", "errors", "paused"]
    /// Allow one scheduled poll plus jitter, keeping the existing floor for rapid polling.
    static func staleAfter(_ interval: Int) -> Double {
        max(10, Double(interval) + max(2, Double(interval) / 4))
    }
    static func issue(_ host: Host, _ result: HostResult?, now: Double, staleAfter: Double = 10) -> Bool {
        guard host.enabled, let result else { return false }
        if result.error != nil { return true }
        guard let sample = result.sample else { return false }
        return !sample.errors.isEmpty || now - sample.timestamp > staleAfter
    }
    static func matches(_ view: String, host: Host, result: HostResult?, now: Double, staleAfter: Double = 10) -> Bool {
        switch view {
        case "all", "": return true
        case "paused": return !host.enabled
        case "errors": return issue(host, result, now: now, staleAfter: staleAfter)
        default: return host.id == view
        }
    }
    /// The former host + status pair has no exact single value: a surviving host wins, then a status filter.
    static func migrate(selection: String, filter: String, hostIDs: [String]) -> String {
        if selection != "all" && hostIDs.contains(selection) { return selection }
        return ["errors", "paused"].contains(filter) ? filter : "all"
    }
    /// A stored host that no longer exists falls back to everything.
    static func resolve(_ value: String, hostIDs: [String]) -> String { fixed.contains(value) || hostIDs.contains(value) ? value : "all" }
}
struct HostMonitorState: Decodable {
    var rows: [HostResult], inFlight: [String], pending: [String]
    var sampleSession: String, version: UInt64, paused: Bool
}
struct HostSampleBatch: Decodable {
    var rows: [HostResult]
    init(from decoder: Decoder) throws {
        let value = try decoder.singleValueContainer()
        if let legacy = try? value.decode([HostResult].self) { rows = legacy }
        else { rows = try value.decode(Envelope.self).rows }
    }
    private struct Envelope: Decodable { var rows: [HostResult] }
}

enum Format {
    private static let dateLock = NSLock()
    private static let displayDateFormatter = DateFormatter()
    private static let clockFormatter = DateFormatter()
    private static var displayDateConfigKey = ""
    private static var clockConfigKey = ""
    private static var cachedTwelveHourLocale = ""
    private static var cachedTwelveHourValue = false
    private static let creditsFormatter: NumberFormatter = {
        let formatter = NumberFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.numberStyle = .decimal
        formatter.usesGroupingSeparator = false
        formatter.minimumFractionDigits = 2
        formatter.maximumFractionDigits = 2
        return formatter
    }()
    private static let creditsPattern = try? NSRegularExpression(pattern: #"^[+-]?[0-9]+(?:\.[0-9]*)?(?:[eE][+-]?[0-9]+)?$"#)
    private static let relativeFormatter: RelativeDateTimeFormatter = { let value = RelativeDateTimeFormatter(); value.unitsStyle = .short; return value }()
    private static func usesTwelveHourClockLocked() -> Bool {
        let locale = Locale.current
        let id = locale.identifier
        if cachedTwelveHourLocale != id {
            cachedTwelveHourLocale = id
            cachedTwelveHourValue = (DateFormatter.dateFormat(fromTemplate: "j", options: 0, locale: locale) ?? "HH").contains("a")
        }
        return cachedTwelveHourValue
    }
    /// The interface language controls month/day-period labels; the user's current locale controls the clock.
    static var usesTwelveHourClock: Bool {
        dateLock.lock(); defer { dateLock.unlock() }
        return usesTwelveHourClockLocked()
    }
    private static func displayDate(_ stamp: Double, includeDate: Bool = true) -> String {
        dateLock.lock(); defer { dateLock.unlock() }
        let locale = AieyesLocale.locale
        let timeZone = TimeZone.current
        let twelveHour = usesTwelveHourClockLocked()
        let key = "\(locale.identifier)|\(timeZone.identifier)|\(twelveHour ? 1 : 0)"
        let formatter = includeDate ? displayDateFormatter : clockFormatter
        if includeDate {
            if displayDateConfigKey != key {
                displayDateConfigKey = key
                formatter.locale = locale
                formatter.timeZone = timeZone
                formatter.setLocalizedDateFormatFromTemplate("MMdd" + (twelveHour ? "hhmma" : "HHmm"))
            }
        } else {
            if clockConfigKey != key {
                clockConfigKey = key
                formatter.locale = locale
                formatter.timeZone = timeZone
                formatter.setLocalizedDateFormatFromTemplate(twelveHour ? "hhmma" : "HHmm")
            }
        }
        return formatter.string(from: Date(timeIntervalSince1970: stamp))
    }
    static func usedCapacity(_ total: Double?, _ available: Double?) -> Double? {
        guard let total, let available, total.isFinite, available.isFinite else { return nil }
        return total - available
    }
    static func capacityPercent(_ used: Double?, _ total: Double?) -> Double? {
        guard let used, let total, used.isFinite, total.isFinite, total > 0 else { return nil }
        return used / total * 100
    }
    static func uptime(_ seconds: Double?) -> String {
        guard let seconds, seconds.isFinite, seconds >= 0, seconds / 60 < Double(Int.max) else { return "—" }
        let minutes = Int(seconds / 60)
        var parts: [String] = []
        if minutes >= 1440 { parts.append(L("{0} 天" , minutes / 1440)) }
        if minutes >= 60 { parts.append(L("{0} 小时" , minutes % 1440 / 60)) }
        parts.append(L("{0} 分" , minutes % 60))
        return parts.joined(separator: " ")
    }
    // A zero usage percentage does not establish whether a window has started.
    // Only the source timestamp can establish its next reset.
    static func resetDisplayTime(_ stamp: Double?, now: Date = Date()) -> Double? {
        guard let stamp, stamp.isFinite, stamp > 0, stamp > now.timeIntervalSince1970 else { return nil }
        return stamp
    }
    static func resetCountdown(_ stamp: Double?, now: Date = Date()) -> String {
        guard let target = resetDisplayTime(stamp, now: now) else {
            return stamp.map { $0.isFinite && $0 > 0 ? L("确认重置中") : L("重置时间未知") } ?? L("重置时间未知")
        }
        let rawMinutes = ceil((target - now.timeIntervalSince1970) / 60)
        guard rawMinutes.isFinite, rawMinutes > 0, rawMinutes < Double(Int.max) else { return L("重置时间未知") }
        let minutes = Int(rawMinutes)
        var parts: [String] = []
        if minutes >= 1440 { parts.append(L("{0} 天" , minutes / 1440)) }
        if minutes % 1440 >= 60 { parts.append(L("{0} 小时" , minutes % 1440 / 60)) }
        if minutes < 1440 && minutes % 60 > 0 { parts.append(L("{0} 分" , minutes % 60)) }
        return parts.joined(separator: " ") + L("后重置")
    }
    static func quotaReset(_ window: QuotaWindow, now: Date = Date()) -> String {
        if !(window.resetsAt.map { $0.isFinite && $0 > 0 } ?? false), window.usedPercent == 0 {
            if window.windowMinutes == CoreContract.fiveHourMinutes { return "5h" }
            if window.windowMinutes == CoreContract.weekMinutes { return "7d" }
        }
        let countdown = resetCountdown(window.resetsAt, now: now)
        guard let stamp = resetDisplayTime(window.resetsAt, now: now) else { return countdown }
        return countdown + " · " + displayDate(stamp)
    }
    static func subscription(_ plan: String) -> String {
        let name = plan.trimmingCharacters(in: .whitespacesAndNewlines)
        // Qoder API codes -> public product tiers: docs.qoder.cn/product-overview/account-and-subscription
        if let label = ["personal_standard":"Free", "personal_professional":"Pro", "personal_professional_plus":"Pro+", "personal_ultra":"Ultra"][name.lowercased()] { return label }
        return ["plus":"Plus", "pro":"Pro", "free":"Free", "max":"Max", "team":"Team", "business":"Business", "enterprise":"Enterprise", "api":"API"][name.lowercased()] ?? (name.prefix(1).uppercased() + name.dropFirst())
    }
    static func creditPrimary(_ balance: CreditsBalance?) -> String {
        if balance?.unlimited == true { return L("无限") }
        guard let raw = balance?.balance else { return balance?.hasCredits == true ? L("数量未知") : "—" }
        return credits(raw)
    }

    static func compact(_ value: Double) -> String {
        if value >= 999_995_000 { return String(format: "%.2fB", value / 1_000_000_000) }
        if value >= 999_950 { return String(format: "%.2fM", value / 1_000_000) }
        if value >= 999.5 { return String(format: "%.1fK", value / 1_000) }
        return String(format: "%.0f", value)
    }
    static func counterTotal(_ received: Double?, _ sent: Double?) -> String {
        guard let received, let sent, received.isFinite, sent.isFinite, received >= 0, sent >= 0, (received + sent).isFinite else { return "—" }
        return compact(received + sent)
    }
    static func credits(_ value: String?) -> String {
        guard let value else { return "—" }
        let input=value.trimmingCharacters(in: .whitespacesAndNewlines)
        let fullRange = NSRange(input.startIndex..<input.endIndex, in: input)
        guard let pattern = creditsPattern, pattern.firstMatch(in: input, range: fullRange) != nil,
              var decimal = Decimal(string: input, locale: Locale(identifier: "en_US_POSIX")), !decimal.isNaN else { return "—" }
        var rounded = Decimal()
        NSDecimalRound(&rounded, &decimal, 2, .plain)
        dateLock.lock(); defer { dateLock.unlock() }
        return creditsFormatter.string(from: NSDecimalNumber(decimal: rounded)) ?? "—"
    }
    static func creditBalance(_ balance: CreditsBalance?, estimate: QuotaEstimate?) -> String {
        if balance?.unlimited == true { return L("余额 无限") }
        guard let raw = balance?.balance else { return balance?.hasCredits == true ? L("余额 数量未知") : L("余额 —") }
        let formatted = credits(raw)
        var text = L("余额 ") + formatted + (formatted == "—" ? "" : " credits")
        if let value = creditDollars(balance, estimate: estimate) { text += " ≈ " + value + " USD" }
        return text
    }
    /// The balance in USD at the valuation's rate ("$237.63"); nil without a settled valuation.
    static func creditDollars(_ balance: CreditsBalance?, estimate: QuotaEstimate?) -> String? {
        guard balance?.unlimited != true, let raw = balance?.balance, credits(raw) != "—", let amount = Double(raw), amount.isFinite,
              let estimate, estimate.status != "pending", let unit = estimate.valuePer1000, unit.isFinite, (amount * unit / 1000).isFinite,
              let decimal = Decimal(string: raw), let rate = Decimal(string: String(unit)) else { return nil }
        var value = decimal * rate / 1000, rounded = Decimal()
        NSDecimalRound(&rounded, &value, 2, .plain)
        return "$" + credits(NSDecimalNumber(decimal: rounded).stringValue)
    }
    /// A balance with its currency sign where one is common ("¥230.56", "$12.00"), otherwise its code.
    static func currencyAmount(_ currency: String, _ amount: String) -> String {
        let code = currency.trimmingCharacters(in: .whitespaces).uppercased(), value = amount.trimmingCharacters(in: .whitespaces)
        if ["CNY", "RMB"].contains(code) { return "¥" + value }
        if code == "USD" { return "$" + value }
        return code.isEmpty ? value : code + " " + value
    }
    static func creditValue(_ estimate: QuotaEstimate) -> String {
        if estimate.status == "pending" { return L("待确认") }
        guard let value=estimate.valuePer1000, value.isFinite else { return estimate.issueLabel }
        return "1000 credit ≈ " + money(value) + " USD"
    }
    static func compactMoney(_ value: Double?) -> String {
        guard let value, value.isFinite else { return "—" }
        for (size, suffix) in [(1e12, "T"), (1e9, "B"), (1e6, "M"), (1e3, "K")] where abs(value) >= size * 0.999995 { return String(format: "$%.2f", value / size) + suffix }
        return money(value)
    }
    static func capacityPair(_ used: Double?, _ total: Double?) -> String {
        let maximum = max(used.flatMap { $0.isFinite ? $0 : nil } ?? 0, total.flatMap { $0.isFinite ? $0 : nil } ?? 0)
        let units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"]
        let power = maximum > 0 ? min(units.count - 1, max(0, Int(log(maximum) / log(1024)))) : 0
        func number(_ value: Double?) -> String {
            guard let value, value.isFinite else { return "—" }
            let text = String(format: "%.1f", value / pow(1024, Double(power)))
            return text.hasSuffix(".0") ? String(text.dropLast(2)) : text
        }
        return number(used) + "/" + number(total) + " " + units[power]
    }
    static func money(_ value: Double) -> String { value.formatted(.currency(code: "USD").locale(AieyesLocale.locale).presentation(.narrow)) }
    static func percent(_ value: Double?) -> String { value.map { String(format: "%.1f%%", $0) } ?? "—" }
    static func bytes(_ value: Double?) -> String {
        guard let value, value.isFinite, value >= 0, value < Double(Int64.max) else { return "—" }
        if value == 0 { return "0 B" }
        return ByteCountFormatter.string(fromByteCount: Int64(value), countStyle: .binary)
    }
    static func speed(_ value: Double?) -> String { value.map { bytes($0) + "/s" } ?? "—" }
    static func date(_ stamp: Double?) -> String {
        guard let stamp, stamp > 0 else { return "—" }
        return displayDate(stamp)
    }
    /// Past-only and in the app's language: a timestamp slightly ahead of this clock reads "now", never "in 0 sec".
    static func relative(_ date: Date, now: Date = Date()) -> String {
        dateLock.lock(); defer { dateLock.unlock() }
        let locale = AieyesLocale.locale
        if relativeFormatter.locale != locale { relativeFormatter.locale = locale }
        let past = min(date, now)
        // Named style only for the zero case ("now"); everything else stays numeric ("5 min ago").
        relativeFormatter.dateTimeStyle = now.timeIntervalSince(past) < 1 ? .named : .numeric
        return relativeFormatter.localizedString(for: past, relativeTo: now)
    }
    static func time(_ stamp: Double) -> String { displayDate(stamp, includeDate: false) }
    /// Age of a status beside a title: "just now", seconds, minutes, then hours; a reading older than a
    /// day shows its date and time instead.
    static func statusAge(_ date: Date, now: Date = Date()) -> String {
        let seconds = max(0, now.timeIntervalSince(date))
        if seconds < 10 { return L("刚刚") }
        if seconds < 60 { return L("{0} 秒前", Int(seconds)) }
        if seconds < 3600 { return L("{0} 分钟前", Int(seconds / 60)) }
        if seconds < 86_400 { return L("{0} 小时前", Int(seconds / 3600)) }
        return displayDate(date.timeIntervalSince1970)
    }
    /// A sample's age on a server card; readings older than an hour show their time.
    static func sampleAge(_ stamp: Double, now: Date = Date()) -> String {
        let seconds = max(0, now.timeIntervalSince1970 - stamp)
        if seconds < 60 { return L("{0} 秒前采样", Int(seconds)) }
        if seconds < 3600 { return L("{0} 分钟前采样", Int(seconds / 60)) }
        return L("采样 ") + displayDate(stamp)
    }
    /// How long something has waited, in its largest whole unit: "40 s", "4 min", "2 hours".
    static func waited(_ seconds: TimeInterval) -> String {
        let value = max(0, seconds)
        if value < 60 { return L("{0} 秒", Int(value)) }
        if value < 3600 { return L("{0} 分钟", Int(value / 60)) }
        return L("{0} 小时", Int(value / 3600))
    }
    static func provider(_ key: String) -> String { L(CoreContract.providerNames[key] ?? key) }
}

struct QuotaEstimate: Codable, Identifiable, Equatable {
    var samplingMode: String?
    var sampleCount: Int?, lookbackDays: Int?, halfLifeDays: Int?
    var quotaPlan: String?
    var checkpointWindows: [QuotaWindow]?
    var recordKey: String { (kind == "credits" ? "credits:" : "quota:") + id }
    var groupId: String?

    var calculationStatus: String?, originalEstimateId: String?, repairedAt: Double?
    var rollingExcludedReason: String?
    var hasValue: Bool { [fiveHourValue, weeklyValue, valuePer1000].compactMap { $0 }.contains { $0.isFinite } }
    var calculationIssue: String? {
        guard let calculationStatus else { return nil }
        return ["boundary":L("用量边界待确认"), "noUsage":L("暂无有效用量"), "unpriced":L("模型价格不完整"), "insufficientUsage":L("等待可确认的消耗"), "invalidPrice":L("价格数据无效")][calculationStatus]
    }
    var issueLabel: String {
        if let reason = rollingExcludedReason, !reason.isEmpty { return reason }
        if status == "pending" { return reason.isEmpty ? L("待确认") : reason }
        return calculationIssue ?? (calculationNote.isEmpty ? L("尚无估值") : calculationNote)
    }

    var kind: String?, consumedCredits: Double?, valuePer1000: Double?
    var id: String, accountKey: String, windowId: String, windowName: String
    var sourceIds: [String], sourceNames: [String], status: String, reason: String
    var startedAt: Double, checkpointAt: Double, endedAt: Double?
    var consumedPercent: Double?
    var cost: Double, totalTokens: Double, pricedTokens: Double
    var weeklyValue: Double?, calculationNote: String
    var prices: [ModelPrice]?
    var valuationMode: String?, fiveHourValue: Double?, weeklyDirectValue: Double?, weeklyRatioValue: Double?
    var capacity: CapacityInfo?, segments: [EstimateSegment]?
    var statusLabel: String { ["active":L("采样中"), "pending":L("需要确认"), "completed":L("已结束")][status] ?? status }
}

struct CapacityInfo: Codable, Equatable {
    var ratio: Double?
    var samples = 0
    var weeklyPercent: Double = 0
    var updatedAt: Double = 0
    var note: String { updatedAt > 0 && Date().timeIntervalSince1970 - updatedAt > 14 * 86400 ? L("历史倍率") : weeklyPercent < 5 ? L("倍率样本较少") : L("近期倍率") }
}
struct EstimateSegment: Codable, Equatable {
    var startedAt: Double, endedAt: Double, fivePercent: Double, weeklyPercent: Double?, cost: Double
}
struct NetworkSite: Codable, Equatable { var url: String, latencyMs: Double?, error: String? }
extension NetworkSite {
    var host: String { URLComponents(string:url)?.host ?? "—" }
    var reading: String {
        if let latencyMs { return String(Int(latencyMs)) + " ms" }
        let message = error?.lowercased() ?? ""
        if ["timeout","timed out","超时"].contains(where:message.contains) { return L("连接超时") }
        if ["dns","resolve","解析"].contains(where:message.contains) { return L("域名解析失败") }
        if ["tls","certificate","证书"].contains(where:message.contains) { return L("证书或 TLS 错误") }
        return L("连接失败")
    }
}
struct NetworkTest: Codable, Equatable {
    var testedAt: Double, mode: String, averageMs: Double?, status: String, sites: [NetworkSite]
    /// "Direct · Latency 73 ms": the connection mode in words, then the measured average.
    var label: String { status == "unstable" ? L("连接不稳定") : status == "failed" ? L("连接失败") : L("{0} · 延迟 {1} ms", mode == "direct" ? L("直连") : mode == "system" ? L("系统代理") : L("代理"), String(Int(averageMs ?? 0))) }
    var detail: String { sites.map { $0.host + " · " + $0.reading }.joined(separator: "\n") + L("\n测试于 ") + Format.date(testedAt) }
}

enum EstimatePresentation {
    struct AutomaticState {
        var label: String, note: String, sourceNames: [String]
    }
    static func automaticState(_ record: QuotaEstimate, settings: Settings, sources: [SourceSummary]) -> AutomaticState? {
        guard ["rolling", "automatic"].contains(record.samplingMode ?? ""), !(record.samplingMode == "automatic" && record.status == "completed") else { return nil }
        let account = settings.accounts.first { $0.key == record.accountKey }
        let enabled = settings.usageSources.filter { $0.autoValuation?.enabled == true && account?.uses($0) == true }
        let rows = enabled.map { source in (source, sources.first { $0.id == source.id }?.autoValuationStatus) }
            .filter { $0.1?.accountKey == nil || $0.1?.accountKey == "" || $0.1?.accountKey == record.accountKey }
        let priority = ["waitingCoverage", "waitingIdentity", "waitingManual", "waiting", "collecting", "sampling"]
        let selected = rows.first { !priority.contains($0.1?.state ?? "") } ?? priority.compactMap { state in rows.first { $0.1?.state == state } }.first
        let labels = ["sampling": L("自动采样中"), "collecting": L("积累样本中"), "waiting": L("等待有效样本"), "waitingCoverage": L("等待完整目录用量"), "waitingIdentity": L("等待订阅登录"), "waitingManual": L("等待手动采样结束")]
        return AutomaticState(label: selected == nil ? (enabled.isEmpty ? L("已暂停") : L("当前账户未采样")) : labels[selected?.1?.state ?? ""] ?? L("等待首个实时快照"), note: selected?.1?.note.map { L($0) } ?? "", sourceNames: rows.map { $0.0.displayName })
    }
    struct Visibility {
        var five: Bool, direct: Bool, ratio: Bool
        var rolling = false
        var periods: String { [five ? "5h" : "", direct || ratio ? "7d" : ""].filter { !$0.isEmpty }.joined(separator: " / ") }
        var help: String {
            if rolling { return L("滚动估值：汇总最近 90 天的有效片段，权重每 7 天减半，按额度消耗量加权。") + (five ? L("5h 按对应额度片段计算。") : "") + (direct ? L("7d 按对应周额度片段计算。") : "") + (ratio ? L("7d 容量推算为滚动 5h 价值乘近期容量倍率。") : "") + L("金额为 API 等价价值，不可兑换。") }
            if ratio && direct { return L("7d 左值：5h 等价值 × 近期容量倍率；右值：同一采样时段的 API 等价成本 ÷ 周额度消耗比例。旧记录显示整周估值；这些金额为 API 等价价值。") }
            if ratio { return L("7d：5h 等价值 × 近期容量倍率；这些金额为 API 等价价值。") }
            if direct { return L("7d：同一采样时段的 API 等价成本 ÷ 周额度消耗比例。旧记录显示整周估值；这些金额为 API 等价价值。") }
            return L("按采样时段的 API 等价成本与对应额度消耗比例计算。")
        }
    }
    static func visibility(_ quota: Quota?, records: [QuotaEstimate], group: String? = nil) -> Visibility {
        let latest = canonical(records).first
        let scope = group.flatMap { $0.isEmpty ? nil : $0 } ?? latest?.groupId ?? ""
        let windows = quota.flatMap { $0.windows.isEmpty ? nil : $0.windows } ?? latest?.checkpointWindows ?? []
        let rows = scope.isEmpty ? windows : windows.filter { ($0.groupId.flatMap { $0.isEmpty ? nil : $0 } ?? $0.groupName) == scope }
        let five = windows.isEmpty ? latest?.valuationMode == "fiveHour" : rows.contains { $0.windowMinutes == CoreContract.fiveHourMinutes }
        let provider = quota?.provider ?? latest?.accountKey.components(separatedBy: ":").first
        let plan = (quota?.plan.flatMap { $0.isEmpty ? nil : $0 } ?? latest?.quotaPlan ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return Visibility(five: five, direct: !(provider == "codex" && plan == "plus"), ratio: five, rolling: latest?.samplingMode == "rolling")
    }
    static func windows(_ quota: Quota) -> [QuotaWindow] {
        if quota.provider == "antigravity" {
            func group(_ window: QuotaWindow) -> String {
                window.groupId.flatMap { $0.isEmpty ? nil : $0 } ?? window.groupName ?? ""
            }
            var groups = Set<String>()
            return quota.windows.compactMap { window in
                let key = group(window)
                guard groups.insert(key).inserted,
                      ["gemini", "gemini models", "gemini-4-argon", "gemini 4 argon", "claude-gpt", "claude and gpt models"].contains(key.lowercased()) else { return nil }
                let rows = quota.windows.filter { group($0) == key }
                let five = rows.filter { $0.windowMinutes == CoreContract.fiveHourMinutes }
                let week = rows.filter { $0.windowMinutes == CoreContract.weekMinutes }
                return five.count == 1 ? five.first : five.isEmpty && week.count == 1 ? week.first : nil
            }
        }
        let five = quota.windows.filter { $0.windowMinutes == CoreContract.fiveHourMinutes }
        if five.count == 1 { return five }
        if quota.provider == "claude", let overall = five.first(where: { $0.stableId == "five_hour" }) { return [overall] }
        let week = quota.windows.filter { $0.windowMinutes == CoreContract.weekMinutes }
        return week.count == 1 ? week : week.filter { quota.provider == "claude" && $0.stableId == "seven_day" }
    }
    struct Entry: Identifiable {
        var id: String, label: String, value: Double, record: QuotaEstimate
        var historical: Bool
    }
    static func canonical(_ records: [QuotaEstimate]) -> [QuotaEstimate] {
        let replaced = Set(records.compactMap(\.originalEstimateId))
        return records.filter { !replaced.contains($0.id) && ($0.rollingExcludedReason ?? "").isEmpty }.sorted {
            if ($0.samplingMode == "rolling") != ($1.samplingMode == "rolling") { return $0.samplingMode == "rolling" }
            return $0.startedAt == $1.startedAt ? ($0.repairedAt ?? 0) > ($1.repairedAt ?? 0) : $0.startedAt > $1.startedAt
        }
    }
    static func entries(_ records: [QuotaEstimate], credits: Bool = false, quota: Quota? = nil, group: String? = nil) -> [Entry] {
        let canonical = canonical(records)
        let rolling = canonical.filter { $0.samplingMode == "rolling" }
        let all = rolling.isEmpty ? canonical : rolling
        let visible = visibility(quota, records: records, group: group)
        let fields: [(String, String, KeyPath<QuotaEstimate, Double?>)] = credits
            ? [("credits", "1000 credits", \.valuePer1000)]
            : [("five", "5h", \.fiveHourValue), ("week", L("7d 同期 / 整周"), \.weeklyValue), ("ratio", L("7d 容量倍率"), \.weeklyRatioValue)]
        return fields.compactMap { id, label, path in
            guard credits || (id == "five" ? visible.five : id == "week" ? visible.direct : visible.ratio) else { return nil }
            guard let record = all.first(where: { $0.status != "pending" && $0[keyPath: path]?.isFinite == true }), let value = record[keyPath: path] else { return nil }
            let title = id == "week" ? (record.valuationMode == "fiveHour" ? L("7d 同期") : L("7d 整周")) : label
            return Entry(id: id, label: title, value: value, record: record, historical: record.id != all.first?.id || record.status == "completed")
        }
    }
    static func summary(_ records: [QuotaEstimate], quota: Quota? = nil, group: String? = nil) -> String {
        summaryParts(records, quota: quota, group: group).joined(separator: "  ")
    }
    static func summaryParts(_ records: [QuotaEstimate], quota: Quota? = nil, group: String? = nil) -> [String] {
        let values = entries(records, quota: quota, group: group)
        func value(_ id: String) -> String? { values.first { $0.id == id }.map { Format.compactMoney($0.value) } }
        let week = [value("ratio"), value("week")].compactMap { $0 }
        let parts = [value("five").map { "5h ≈ " + $0 } ?? "", week.isEmpty ? "" : "7d ≈ " + week.joined(separator: "/")].filter { !$0.isEmpty }
        return parts.isEmpty ? [L("额度估值")] : parts
    }
    static func creditSummary(_ records: [QuotaEstimate]) -> String {
        guard let entry = entries(records, credits: true).first else { return L("credits 估值") }
        return L("credits 估值（1000 credits ≈ ") + Format.compactMoney(entry.value) + "）"
    }
    static func credit(_ records: [QuotaEstimate]) -> QuotaEstimate? { entries(records, credits: true).first?.record }
}

struct AccountCleanupTask: Decodable, Identifiable { var id: String, name: String, machine: String; var root: String?, error: String?
    var machineId: String?
    var displayMachine: String { machineId == "local" ? L("本机") : machine }
}
struct AccountDeletionPreview: Decodable { var tasks: [AccountCleanupTask] }
struct AccountCleanupResult: Decodable { var deleted: Bool?, settings: Settings?, failedTasks: [AccountCleanupTask]? }
struct AccountCleanupRecord: Decodable, Identifiable { var accountKey: String, name: String, tasks: [AccountCleanupTask]; var id: String { accountKey } }

// BEGIN GENERATED CORE CONTRACT
// Generated by scripts/sync-core-contracts.py; edit docs/core-contracts.json.
enum CoreContract {
    static let contractHash = "dd1f56f2652f174ef063090f1e03507d02a46fd5525c3ea320acc3bc16879bd5"
    static let providers = ["codex", "claude", "antigravity", "deepseek", "zcode", "qoder", "qoder-cn", "grok", "cursor", "opencode", "kimi", "deepseek-harness", "codebuddy", "pi", "omp", "chatgpt-work", "workbuddy", "copilot", "cline", "kilo", "roo", "kiro", "trae", "trae-cn", "custom"]
    static let wakeupProviders = ["codex", "claude", "antigravity"]
    static let agentProviders = ["codex", "claude", "antigravity", "deepseek", "zcode", "qoder", "qoder-cn", "grok", "cursor", "opencode", "kimi", "codebuddy", "pi", "omp", "workbuddy", "copilot", "cline", "kilo", "roo", "kiro", "trae", "trae-cn", "custom"]
    static let agentAliases: [String: String] = ["deepseek-harness": "deepseek", "chatgpt-work": "codex"]
    static let providerCapabilities: [String: Set<String>] = ["codex": ["accounts", "api", "history", "machines", "quota", "quotaReset", "sessions", "valuation", "fiveHourQuota"], "claude": ["accounts", "api", "history", "machines", "quota", "quotaReset", "sessions", "valuation", "fiveHourQuota"], "antigravity": ["accounts", "history", "machines", "quota", "quotaReset", "sessions", "valuation", "fiveHourQuota"], "deepseek": ["accounts", "quota"], "zcode": ["accounts", "api", "history", "machines", "quota", "quotaReset", "sessions", "valuation", "fiveHourQuota"], "qoder": ["accounts", "api", "history", "machines", "quota", "quotaReset", "sessions"], "qoder-cn": ["accounts", "api", "history", "machines", "quota", "quotaReset", "sessions"], "grok": ["accounts", "api", "history", "machines", "quota", "quotaReset", "sessions"], "cursor": ["accounts", "machines", "quota", "quotaReset", "sessions"], "opencode": ["accounts", "api", "history", "machines", "quota", "quotaReset", "sessions", "valuation", "fiveHourQuota"], "kimi": ["accounts", "api", "history", "machines", "quota", "quotaReset", "sessions", "valuation", "fiveHourQuota"], "deepseek-harness": ["accounts", "api", "history", "machines", "quota", "sessions"], "codebuddy": ["accounts", "api", "history", "machines", "quota", "sessions"], "pi": ["accounts", "api", "history", "machines", "quota", "quotaReset", "sessions"], "omp": ["accounts", "api", "history", "machines", "quota", "quotaReset", "sessions"], "chatgpt-work": ["quota", "quotaReset"], "workbuddy": ["accounts", "history", "machines", "quota", "sessions"], "copilot": ["accounts", "history", "machines", "quota", "quotaReset", "sessions"], "cline": ["accounts", "history", "machines", "quota", "sessions"], "kilo": ["accounts", "history", "machines", "quota", "sessions"], "roo": ["accounts", "history", "machines", "sessions"], "kiro": ["accounts", "history", "machines", "quota", "quotaReset", "sessions"], "trae": ["accounts", "history", "machines", "quota", "quotaReset", "sessions"], "trae-cn": ["accounts", "history", "machines", "quota", "quotaReset", "sessions"], "custom": ["accounts", "history", "machines"]]
    static let providerIcons: [String: String] = ["codex": "codex", "claude": "claude", "antigravity": "antigravity", "deepseek": "deepseek", "zcode": "zcode", "qoder": "qoder", "qoder-cn": "qoder", "grok": "grok", "cursor": "cursor", "opencode": "opencode", "kimi": "kimi", "deepseek-harness": "deepseek", "codebuddy": "codebuddy", "pi": "pi", "omp": "omp", "chatgpt-work": "chatgpt-work", "workbuddy": "workbuddy", "copilot": "copilot", "cline": "cline", "kilo": "kilo", "roo": "roo", "kiro": "kiro", "trae": "trae", "trae-cn": "trae"]
    static let providerDarkIcons: [String: String] = ["opencode": "opencode-dark", "kimi": "kimi-dark", "omp": "omp-dark"]
    static let monochromeIcons: Set<String> = ["codex", "zcode", "qoder", "qoder-cn", "grok", "cursor", "chatgpt-work", "copilot", "cline", "kilo", "roo"]
    static func agentProvider(_ provider: String) -> String { agentAliases[provider] ?? provider }
    static func sameAgent(_ lhs: String, _ rhs: String) -> Bool { agentProvider(lhs) == agentProvider(rhs) }
    static func supports(_ provider: String, _ feature: String) -> Bool { providerCapabilities[provider]?.contains(feature) == true }
    static func featureProvider(_ provider: String, _ feature: String) -> String? { providers.first { sameAgent($0, provider) && supports($0, feature) } }
    static let providerNames: [String: String] = ["codex": "Codex", "claude": "Claude Code", "antigravity": "Antigravity", "deepseek": "DeepSeek", "zcode": "ZCode", "qoder": "Qoder", "qoder-cn": "Qoder CN", "grok": "Grok", "cursor": "Cursor", "opencode": "OpenCode", "kimi": "Kimi Code", "deepseek-harness": "DeepSeek", "codebuddy": "CodeBuddy", "pi": "Pi", "omp": "Oh My Pi", "chatgpt-work": "ChatGPT Work", "workbuddy": "WorkBuddy", "copilot": "GitHub Copilot", "cline": "Cline", "kilo": "Kilo Code", "roo": "Roo Code", "kiro": "Kiro", "trae": "Trae", "trae-cn": "Trae CN", "custom": "自定义"]
    static let defaultPaths: [String: String] = ["codex": "~/.codex", "claude": "~/.claude", "antigravity": "~/.gemini/antigravity-cli", "deepseek": "", "zcode": "~/.zcode", "qoder": "~/.qoder", "qoder-cn": "~/.qoder-cn", "grok": "~/.grok", "cursor": "~/.cursor", "opencode": "~/.local/share/opencode", "kimi": "~/.kimi-code", "deepseek-harness": "~/.dsh", "codebuddy": "~/.codebuddy", "pi": "~/.pi/agent", "omp": "~/.omp/agent", "chatgpt-work": "~/.codex", "workbuddy": "~/.workbuddy", "copilot": "~/.copilot", "cline": "~/.cline/data", "kilo": "~/.local/share/kilo", "roo": "~/Library/Application Support/Code/User/globalStorage/rooveterinaryinc.roo-cline", "kiro": "~/.kiro", "trae": "~/Library/Application Support/Trae", "trae-cn": "~/Library/Application Support/Trae CN", "custom": "~/.aieyes"]
    static let binaries: [String: String] = ["codex": "codex", "claude": "claude", "antigravity": "agy", "deepseek": "", "zcode": "zcode", "qoder": "qodercli", "qoder-cn": "qoderclicn", "grok": "grok", "cursor": "agent", "opencode": "", "kimi": "kimi", "deepseek-harness": "dsh", "codebuddy": "codebuddy", "pi": "pi", "omp": "omp", "chatgpt-work": "", "workbuddy": "", "copilot": "copilot", "cline": "cline", "kilo": "kilo", "roo": "", "kiro": "kiro-cli", "trae": "trae-cli", "trae-cn": "", "custom": ""]
    static let subscriptionHints: [String: String] = ["deepseek": "输入 DeepSeek 官方 API Key 查询账户余额。第三方模型的额度请在对应服务商管理。", "zcode": "从对应地区的 Z.ai / 智谱账户获取 Coding Plan API Key。", "qoder": "CLI 登录直接查询当前账户 Credits，无需复制令牌；请先运行 qodercli login。也可使用对应站点 Cookie，旧中国站与 qoder.cn 新账户不互通。", "qoder-cn": "复用 Qoder CN 原生 CLI 的 PAT 或浏览器登录；请先运行 qoderclicn login。", "grok": "订阅：运行 grok login，从 ~/.grok/auth.json 复制账户 key。API 余额：填写 Management API Key 和 Team ID。", "opencode": "Go 使用 API Key，或 Console Cookie 与 Workspace ID 查询 Go / Zen 余额。外部订阅请连接对应服务商。", "kimi": "使用 Kimi Code 订阅的 API Key 或有效访问令牌；Moonshot 开放平台 Key 与自建模型不提供此订阅限额。请选择凭据对应地区。", "deepseek-harness": "仅用于 Harness 的 DeepSeek 官方 API 后端：输入该后端的 API Key 查询余额。自建及其他第三方模型不共用此余额。", "trae": "Trae 把登录加密保存在 IDE 中，Aieyes 不读取也不粘贴令牌；额度请在官方用量页查看。", "trae-cn": "Trae 把登录加密保存在 IDE 中，Aieyes 不读取也不粘贴令牌；额度请在官方用量页查看。"]
    static let subscriptionLoginURLs: [String: String] = ["deepseek": "https://platform.deepseek.com/usage", "zcode": "https://zcode.z.ai/en/docs/configuration", "qoder": "https://qoder.com/account/usage", "qoder-cn": "https://qoder.cn/account/usage", "grok": "https://grok.com", "opencode": "https://opencode.ai/console", "kimi": "https://www.kimi.com/code/console", "deepseek-harness": "https://platform.deepseek.com/usage", "trae": "https://www.trae.ai/account-setting#usage", "trae-cn": "https://www.trae.cn/account-setting#usage"]
    static let subscriptionModes: [String: [String: String]] = ["deepseek": ["api": "DeepSeek 官方 API 余额"], "zcode": ["global": "Z.ai 国际版 API Key", "cn": "智谱中国版 API Key"], "qoder": ["cli": "本机 Qoder CLI 登录", "global": "qoder.com Cookie", "cn-legacy": "qoder.com.cn 旧站点 Cookie"], "qoder-cn": ["cli": "本机 Qoder CN CLI 登录"], "grok": ["subscription": "Grok 订阅登录令牌", "api": "xAI API 余额"], "opencode": ["go": "Go API Key", "console": "Console Cookie / Workspace"], "kimi": ["cn": "Kimi Code 中国版 API Key / 访问令牌", "global": "Kimi Code 国际版 API Key / 访问令牌"], "deepseek-harness": ["api": "DeepSeek 官方 API 余额"], "trae": [:], "trae-cn": [:]]
    static let apiGuidance: [String: [String: String]] = ["antigravity": ["hint": "agy 自定义端点使用 Gemini 协议：在 CLI settings.json 设置 modelProvider=gemini，并在启动环境提供 GEMINI_API_KEY 和 GOOGLE_GEMINI_BASE_URL。OpenAI 兼容服务可通过官方 Python SDK 的 LocalOpenAIAgentConfig 使用。", "url": "https://www.antigravity.google/docs/install?tab=cli", "sdkUrl": "https://www.antigravity.google/docs/sdk/local-models"], "cursor": ["hint": "Cursor CLI 的 CURSOR_API_KEY 使用 Cursor 账户生成的用户 API Key。--endpoint / CURSOR_API_ENDPOINT 指向兼容 Cursor 服务协议的端点，包含账户密钥交换；普通 OpenAI 兼容模型地址无法直接替代。模型请通过 /model 选择。", "label": "CLI 登录与 API Key 说明", "url": "https://cursor.com/docs/cli/reference/authentication", "configurationUrl": "https://cursor.com/docs/cli/reference/configuration"], "pi": ["url": "https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/models.md", "hint": "配置 Pi 原生 API 模型。Pi 不提供统一订阅余额；额度由所选模型服务商提供。", "label": "Pi 模型与额度"], "omp": ["url": "https://github.com/can1357/oh-my-pi/blob/main/docs/models.md", "hint": "配置 Oh My Pi 原生 API 模型。额度属于所选模型服务商，不能由本地 Token 或预估费用推算余额。", "label": "Oh My Pi 模型与额度"]]
    static let fiveHourMinutes = 300
    static let weekMinutes = 10080
    static let excludedFilesystemTypes: Set<String> = ["tmpfs", "devtmpfs", "squashfs", "overlay", "proc", "procfs", "sysfs", "devfs", "autofs", "cgroup", "cgroup2"]
    static let excludedFilesystemPaths = ["/snap", "/var/lib/snapd/snap", "/run", "/efi", "/boot/efi", "/dev", "/proc", "/sys", "/system/volumes/preboot", "/system/volumes/vm", "/system/volumes/update", "/system/volumes/xarts", "/system/volumes/iscpreboot", "/system/volumes/hardware"]
    static let petFrameDurations: [[Int]] = [[280, 110, 110, 140, 140, 320], [120, 120, 120, 120, 120, 120, 120, 220], [120, 120, 120, 120, 120, 120, 120, 220], [140, 140, 140, 280], [140, 140, 140, 140, 280], [140, 140, 140, 140, 140, 140, 140, 240], [150, 150, 150, 150, 150, 260], [120, 120, 120, 120, 120, 220], [150, 150, 150, 150, 150, 280]]
    static let sessionSoundTones: [(id: String, name: String, file: String)] = [("default", "经典", "default"), ("bell", "清铃", "bell"), ("chime", "和弦", "chime"), ("marimba", "木琴", "marimba"), ("droplet", "水滴", "droplet"), ("pulse", "电子", "pulse")]
    static let methodLanes: [String: String] = [
        "accounts.autoScan": "accounts",
        "storage.summary": "main",
        "storage.status": "main",
        "storage.cancel": "main",
        "storage.preview": "configuration",
        "storage.cleanup": "configuration",
        "storage.remotePolicy": "configuration",
        "storage.restore": "configuration",
        "storage.policy": "configuration",
        "accounts.cleanup.list": "configuration",
        "accounts.connect": "configuration",
        "accounts.create": "configuration",
        "accounts.delete": "accounts",
        "accounts.deletion.preview": "configuration",
        "accounts.deployments.sync": "accounts",
        "accounts.native.remove": "accounts",
        "accounts.status.get": "configuration",
        "accounts.status.refresh": "accounts",
        "accounts.status.refreshBatch": "accounts",
        "accounts.targets": "configuration",
        "agentApi.inspect": "configuration",
        "agentApi.save": "main",
        "agents.manage": "configuration",
        "agents.set": "configuration",
        "agyAuth.adopt": "accounts",
        "agyAuth.cancel": "accounts",
        "agyAuth.confirmWorkspace": "accounts",
        "agyAuth.enable": "accounts",
        "agyAuth.inspect": "accounts",
        "agyAuth.login.cancel": "accounts",
        "agyAuth.login.confirmWorkspace": "accounts",
        "agyAuth.login.openUrl": "accounts",
        "agyAuth.login.start": "accounts",
        "agyAuth.login.status": "accounts",
        "agyAuth.login.submitCode": "accounts",
        "agyAuth.login.verify": "accounts",
        "agyAuth.openUrl": "accounts",
        "agyAuth.profiles.bind": "accounts",
        "agyAuth.profiles.inspect": "accounts",
        "agyAuth.profiles.list": "accounts",
        "agyAuth.profiles.remove": "accounts",
        "agyAuth.quota": "quotas",
        "agyAuth.reconcile": "accounts",
        "agyAuth.start": "accounts",
        "agyAuth.status": "accounts",
        "agyAuth.submitCode": "accounts",
        "agyAuth.switch.commit": "accounts",
        "agyAuth.switch.prepare": "accounts",
        "agyAuth.verify": "accounts",
        "agyOrchestrator.add": "accounts",
        "agyOrchestrator.inspect": "accounts",
        "agyOrchestrator.remove": "accounts",
        "agyOrchestrator.roles": "accounts",
        "agyOrchestrator.siwc.cancel": "accounts",
        "agyOrchestrator.siwc.start": "accounts",
        "agyOrchestrator.siwc.status": "accounts",
        "app.launch": "main",
        "autoEstimates.configure": "configuration",
        "autoEstimates.rebuild": "main",
        "autoEstimates.tick": "main",
        "estimates.history": "dashboard",
        "buddyAuth.cancel": "accounts",
        "buddyAuth.logout": "accounts",
        "buddyAuth.start": "accounts",
        "buddyAuth.status": "accounts",
        "claudeAuth.keychain": "quotas",
        "claudeAuth.status": "quotas",
        "codexApi.list": "accounts",
        "codexApi.probe": "accounts",
        "codexApi.remove": "accounts",
        "codexApi.save": "accounts",
        "codexApi.status": "accounts",
        "codexAuth.adopt": "main",
        "codexAuth.enable": "main",
        "codexAuth.inspect": "main",
        "codexAuth.list": "main",
        "codexAuth.login.cancel": "main",
        "codexAuth.login.start": "main",
        "codexAuth.login.status": "main",
        "codexAuth.model.list": "main",
        "codexAuth.openUrl": "main",
        "codexAuth.profiles.bind": "main",
        "codexAuth.profiles.list": "main",
        "codexAuth.profiles.remove": "main",
        "codexAuth.quota": "quotas",
        "codexAuth.reconcile": "accounts",
        "codexAuth.status": "main",
        "codexAuth.switch.commit": "main",
        "codexAuth.switch.prepare": "main",
        "copilotAuth.cancel": "accounts",
        "copilotAuth.start": "accounts",
        "copilotAuth.status": "accounts",
        "credentials.save": "main",
        "creditEstimates.get": "main",
        "creditEstimates.list": "main",
        "creditEstimates.repair": "main",
        "creditEstimates.restart": "main",
        "creditEstimates.start": "main",
        "creditEstimates.stop": "main",
        "dashboard": "dashboard",
        "dashboard.cancel": "dashboard",
        "dashboard.status": "dashboard",
        "dashboard.summary": "dashboard",
        "hello": "main",
        "hostAlerts.take": "hosts",
        "hosts.credentials.delete": "hosts",
        "hosts.credentials.save": "hosts",
        "hosts.discover": "hosts",
        "hosts.history": "hosts",
        "hosts.monitor.configure": "hosts",
        "hosts.monitor.refresh": "hosts",
        "hosts.sample": "hosts",
        "hosts.sshConfig.read": "hosts",
        "methods.manifest": "main",
        "network.status": "network",
        "network.test": "network",
        "operations.prepareUpdate": "configuration",
        "operations.resume": "configuration",
        "operations.status": "configuration",
        "pets.asset": "configuration",
        "pets.current": "configuration",
        "pets.import": "network",
        "pets.list": "configuration",
        "pets.select": "configuration",
        "pets.digimon.status": "configuration",
        "pets.digimon.configure": "configuration",
        "pets.digimon.evolve": "configuration",
        "pets.digimon.asset": "configuration",
        "prices.list": "main",
        "prices.recalculate": "main",
        "prices.reference": "main",
        "prices.save": "main",
        "prices.sync": "main",
        "qoderCli.status": "accounts",
        "quotaEstimates.get": "main",
        "quotaEstimates.list": "main",
        "quotaEstimates.repair": "main",
        "quotaEstimates.restart": "main",
        "quotaEstimates.start": "main",
        "quotaEstimates.stop": "main",
        "quotaResetNotifications.take": "configuration",
        "quotas.order.set": "main",
        "quotas.refresh": "quotas",
        "quotas.schedule": "dashboard",
        "runtime.revisions": "configuration",
        "sessions.focusTarget": "configuration",
        "sessions.hooks.remove": "configuration",
        "sessions.hooks.repair": "configuration",
        "sessions.hooks.status": "configuration",
        "sessions.list": "main",
        "settings.get": "configuration",
        "settings.patch": "configuration",
        "settings.save": "configuration",
        "sources.configure": "configuration",
        "sources.defaultPath": "configuration",
        "sources.rebind": "configuration",
        "sources.remove": "configuration",
        "sources.rescan": "main",
        "sources.scan": "main",
        "subscriptions.connect": "accounts",
        "subscriptions.openLogin": "accounts",
        "wakeups.delete": "wakeups",
        "wakeups.deploy": "wakeups",
        "wakeups.disable": "wakeups",
        "wakeups.enable": "wakeups",
        "wakeups.history": "wakeups",
        "wakeups.list": "wakeups",
        "wakeups.probe": "wakeups",
        "wakeups.remove": "wakeups",
        "wakeups.run": "wakeups",
        "wakeups.runNow": "wakeups",
        "wakeups.save": "wakeups",
        "wakeups.status": "wakeups",
        "wakeups.suggest": "wakeups",
        "webhooks.dispatch": "network",
        "webhooks.test": "network",
        "channels.start": "configuration",
        "channels.status": "configuration",
        "channels.configure": "configuration",
        "channels.pair": "configuration",
        "channels.unpair": "configuration",
        "channels.sessions": "configuration",
        "channels.commands": "configuration",
        "channels.retry": "configuration",
        "channels.cancel": "configuration",
        "channels.automation.take": "configuration",
        "channels.automation.finish": "configuration",
        "channels.dispatch": "network",
        "sessions.interaction.status": "configuration",
        "sessions.interaction.configure": "configuration",
        "sessions.interaction.inspect": "network",
        "sessions.interaction.respond": "network",
        "sessions.interaction.handoff": "network",
    ]
    static let updateBehaviors: [String: String] = ["accounts.autoScan": "cancel", "storage.summary": "observe", "storage.status": "observe", "storage.cancel": "observe", "storage.preview": "observe", "storage.cleanup": "finish", "storage.remotePolicy": "finish", "storage.restore": "finish", "storage.policy": "finish", "accounts.cleanup.list": "observe", "accounts.connect": "finish", "accounts.create": "finish", "accounts.delete": "finish", "accounts.deletion.preview": "finish", "accounts.deployments.sync": "finish", "accounts.native.remove": "finish", "accounts.status.get": "observe", "accounts.status.refresh": "cancel", "accounts.status.refreshBatch": "cancel", "accounts.targets": "observe", "agentApi.inspect": "observe", "agentApi.save": "finish", "agents.manage": "finish", "agents.set": "finish", "agyAuth.adopt": "finish", "agyAuth.cancel": "complete", "agyAuth.confirmWorkspace": "complete", "agyAuth.enable": "finish", "agyAuth.inspect": "finish", "agyAuth.login.cancel": "complete", "agyAuth.login.confirmWorkspace": "complete", "agyAuth.login.openUrl": "complete", "agyAuth.login.start": "finish", "agyAuth.login.status": "complete", "agyAuth.login.submitCode": "complete", "agyAuth.login.verify": "complete", "agyAuth.openUrl": "complete", "agyAuth.profiles.bind": "finish", "agyAuth.profiles.inspect": "finish", "agyAuth.profiles.list": "observe", "agyAuth.profiles.remove": "finish", "agyAuth.quota": "cancel", "agyAuth.reconcile": "cancel", "agyAuth.start": "finish", "agyAuth.status": "complete", "agyAuth.submitCode": "complete", "agyAuth.switch.commit": "complete", "agyAuth.switch.prepare": "finish", "agyAuth.verify": "complete", "agyOrchestrator.add": "finish", "agyOrchestrator.inspect": "finish", "agyOrchestrator.remove": "finish", "agyOrchestrator.roles": "finish", "agyOrchestrator.siwc.cancel": "complete", "agyOrchestrator.siwc.start": "finish", "agyOrchestrator.siwc.status": "complete", "app.launch": "finish", "autoEstimates.configure": "finish", "autoEstimates.rebuild": "cancel", "autoEstimates.tick": "cancel", "estimates.history": "cancel", "buddyAuth.cancel": "complete", "buddyAuth.logout": "finish", "buddyAuth.start": "finish", "buddyAuth.status": "complete", "claudeAuth.keychain": "finish", "claudeAuth.status": "cancel", "codexApi.list": "observe", "codexApi.probe": "cancel", "codexApi.remove": "finish", "codexApi.save": "finish", "codexApi.status": "observe", "codexAuth.adopt": "finish", "codexAuth.enable": "finish", "codexAuth.inspect": "finish", "codexAuth.list": "observe", "codexAuth.login.cancel": "complete", "codexAuth.login.start": "finish", "codexAuth.login.status": "complete", "codexAuth.model.list": "cancel", "codexAuth.openUrl": "complete", "codexAuth.profiles.bind": "finish", "codexAuth.profiles.list": "observe", "codexAuth.profiles.remove": "finish", "codexAuth.quota": "cancel", "codexAuth.reconcile": "cancel", "codexAuth.status": "cancel", "codexAuth.switch.commit": "complete", "codexAuth.switch.prepare": "finish", "copilotAuth.cancel": "complete", "copilotAuth.start": "finish", "copilotAuth.status": "complete", "credentials.save": "finish", "creditEstimates.get": "cancel", "creditEstimates.list": "observe", "creditEstimates.repair": "finish", "creditEstimates.restart": "finish", "creditEstimates.start": "finish", "creditEstimates.stop": "finish", "dashboard": "cancel", "dashboard.cancel": "observe", "dashboard.status": "cancel", "dashboard.summary": "cancel", "hello": "observe", "hostAlerts.take": "complete", "hosts.credentials.delete": "finish", "hosts.credentials.save": "finish", "hosts.discover": "cancel", "hosts.history": "observe", "hosts.monitor.configure": "observe", "hosts.monitor.refresh": "cancel", "hosts.sample": "cancel", "hosts.sshConfig.read": "cancel", "methods.manifest": "observe", "network.status": "finish", "network.test": "cancel", "operations.prepareUpdate": "observe", "operations.resume": "observe", "operations.status": "observe", "pets.asset": "observe", "pets.current": "observe", "pets.import": "cancel", "pets.list": "observe", "pets.select": "finish", "pets.digimon.status": "observe", "pets.digimon.configure": "finish", "pets.digimon.evolve": "finish", "pets.digimon.asset": "observe", "prices.list": "observe", "prices.recalculate": "finish", "prices.reference": "finish", "prices.save": "finish", "prices.sync": "cancel", "qoderCli.status": "observe", "quotaEstimates.get": "cancel", "quotaEstimates.list": "observe", "quotaEstimates.repair": "finish", "quotaEstimates.restart": "finish", "quotaEstimates.start": "finish", "quotaEstimates.stop": "finish", "quotaResetNotifications.take": "complete", "quotas.order.set": "finish", "quotas.refresh": "cancel", "quotas.schedule": "cancel", "runtime.revisions": "observe", "sessions.focusTarget": "finish", "sessions.hooks.remove": "finish", "sessions.hooks.repair": "finish", "sessions.hooks.status": "observe", "sessions.list": "cancel", "settings.get": "observe", "settings.patch": "finish", "settings.save": "finish", "sources.configure": "finish", "sources.defaultPath": "complete", "sources.rebind": "finish", "sources.remove": "finish", "sources.rescan": "cancel", "sources.scan": "cancel", "subscriptions.connect": "finish", "subscriptions.openLogin": "finish", "wakeups.delete": "finish", "wakeups.deploy": "finish", "wakeups.disable": "finish", "wakeups.enable": "finish", "wakeups.history": "cancel", "wakeups.list": "observe", "wakeups.probe": "cancel", "wakeups.remove": "finish", "wakeups.run": "finish", "wakeups.runNow": "finish", "wakeups.save": "finish", "wakeups.status": "cancel", "wakeups.suggest": "cancel", "webhooks.dispatch": "cancel", "webhooks.test": "cancel", "channels.start": "observe", "channels.status": "observe", "channels.configure": "finish", "channels.pair": "finish", "channels.unpair": "finish", "channels.sessions": "observe", "channels.commands": "observe", "channels.retry": "finish", "channels.cancel": "finish", "channels.automation.take": "finish", "channels.automation.finish": "finish", "channels.dispatch": "finish", "sessions.interaction.status": "observe", "sessions.interaction.configure": "finish", "sessions.interaction.inspect": "cancel", "sessions.interaction.respond": "finish", "sessions.interaction.handoff": "finish"]
    static let configurationMethods = Set(methodLanes.filter { $0.value == "configuration" }.keys)
}
// END GENERATED CORE CONTRACT
