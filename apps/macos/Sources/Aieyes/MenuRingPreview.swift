import SwiftUI

/// Uses the unfiltered menu dashboard and custom account order, just like the tray preview.
struct MenuRingPreview: View {
    @ObservedObject var model: AppModel
    private func reading() -> (name: String, provider: String, kind: QuotaRingKind)? {
        let dashboard = model.menuDashboard
        let order = dashboard.quotaOrder ?? []
        let accounts = model.quotaCardAccounts(dashboard.quotas).sorted {
            (order.firstIndex(of: $0.key) ?? Int.max) < (order.firstIndex(of: $1.key) ?? Int.max)
        }
        for account in accounts {
            guard let raw = dashboard.quotas.first(where: { $0.id == account.key }),
                  let quota = model.settingsDraft.visibleQuota(raw),
                  let item = QuotaRingModel.items(quota, accessory: true).first, item.kind != .empty else { continue }
            return (quotaDisplayAccountName(quota), quota.provider, item.kind)
        }
        return nil
    }
    var body: some View {
        SurfaceTimeline(interval: 60) { context in
            let preference = model.settingsDraft.menuQuotaRing ?? MenuQuotaRing()
            let source = reading()
            let now = context.date.timeIntervalSince1970
            let sample = QuotaRingKind.duo(
                top: QuotaRingArc(remaining: 65, resetsAt: now + 2 * 3600 + 13 * 60, windowMinutes: 300, unused: false, name: "5h"),
                bottom: QuotaRingArc(remaining: 58, resetsAt: now + 6 * 86400, windowMinutes: 10080, unused: false, name: "7d"))
            let kind = source?.kind ?? sample
            let label = preference.enabled ? QuotaRingModel.label(kind, values: preference.values, now: context.date) : ""
            let tooltip = ["Aieyes", L("会话状态"), label].filter { !$0.isEmpty }.joined(separator: " · ")
            VStack(alignment: .leading, spacing: 8) {
                Text(L("实时预览")).font(AppFont.caption).foregroundStyle(.secondary)
                HStack(spacing: 10) {
                    ZStack {
                        if preference.enabled {
                            QuotaRingView(kind: kind, healthy: QuotaRingModel.healthy(source?.provider ?? "codex"), lineWidth: 3, animated: false)
                        }
                        BrandMark().frame(width: 17, height: 17)
                    }.frame(width: 30, height: 30).accessibilityHidden(true)
                    Text(tooltip).font(AppFont.secondary).monospacedDigit().textSelection(.enabled)
                }.help(tooltip)
                Text(!preference.enabled ? L("菜单栏图标不显示额度圆环") : source.map { L("圆环取自「{0}」", $0.name) } ?? L("还没有额度读数，以示例数据预览"))
                    .font(AppFont.caption).foregroundStyle(.secondary)
            }
            .padding(12).frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: DesignTokens.radiusControl))
            .accessibilityElement(children: .combine).accessibilityIdentifier("menu-ring-preview")
        }
    }
}
