import SwiftUI

/// Uses the unfiltered menu dashboard and custom account order, just like the tray preview.
struct MenuRingPreview: View {
    @SurfaceModel var model: AppModel
    var slotValue: ((Int) -> Binding<String>)? = nil
    @State private var activeSlot = 0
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
                            QuotaRingView(kind: kind, healthy: QuotaRingModel.healthy(source?.provider ?? "codex"), lineWidth: 5, animated: false)
                        }
                        BrandMark().frame(width: 26, height: 26)
                    }.frame(width: 68, height: 68).contentShape(Rectangle())
                        .onTapGesture { location in activeSlot = location.y > 34 && kind.bottom != nil ? 1 : 0 }
                        .accessibilityHidden(true)
                    Text(tooltip).font(AppFont.section).monospacedDigit().textSelection(.enabled)
                }.help(tooltip)
                if preference.enabled, let slotValue {
                    let index = kind.bottom == nil ? 0 : activeSlot
                    ForEach(0..<(kind.bottom == nil ? 1 : 2),id:\.self) { slot in
                        let arc = slot == 0 ? kind.top : kind.bottom
                        let title = kind.top == nil ? L("余额") : slot == 0 ? L("上半圈") : L("下半圈")
                        let options = MenuQuotaRing.options.filter { kind.top == nil ? $0 == "topRemaining" : kind.bottom != nil || $0.hasPrefix("top") }
                        let binding = slotValue(slot)
                        let current = Binding<String>(get:{ options.contains(binding.wrappedValue) ? binding.wrappedValue : "" }, set:{ binding.wrappedValue = $0; activeSlot = slot })
                        HStack {
                            Button { activeSlot = slot } label: {
                                HStack {
                                    Image(systemName:index == slot ? "largecircle.fill.circle" : "circle")
                                    Text(title)
                                    if let arc {
                                        Text(arc.label).font(AppFont.secondary)
                                        Text(QuotaRingModel.remainingText(arc)).bold().monospacedDigit()
                                    }
                                }
                            }.buttonStyle(.plain)
                            Spacer()
                            Picker(slot == 0 ? L("圆环旁第一个值") : L("圆环旁第二个值"),selection:current) {
                                Text(L("不显示")).tag("")
                                ForEach(options,id:\.self) { Text(MenuQuotaRing.optionTitle($0)).tag($0) }
                            }.labelsHidden().fixedSize()
                        }.padding(9).background(index == slot ? Palette.accent.opacity(0.13) : Color.clear,in:RoundedRectangle(cornerRadius:8))
                    }
                }
                Text(!preference.enabled ? L("菜单栏图标不显示额度圆环") : source.map { L("圆环取自「{0}」", $0.name) } ?? L("还没有额度读数，以示例数据预览"))
                    .font(AppFont.caption).foregroundStyle(.secondary)
            }
            .padding(12).frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: DesignTokens.radiusControl))
            .accessibilityElement(children: .contain).accessibilityIdentifier("menu-ring-preview")
        }
    }
}
