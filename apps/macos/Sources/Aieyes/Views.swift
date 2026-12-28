import SwiftUI
import Charts

struct QuotaFullWidth: LayoutValueKey { static let defaultValue = false }

/// Quota cards have different heights, so each next card follows the shortest column.
/// Multi-account provider sections retain a full-width heading and their own card grid.
struct QuotaGridLayout: Layout {
    var columns: Int
    var spacing: CGFloat = 14
    var rowSpacing: CGFloat = 10

    private func measure(width: CGFloat, subviews: Subviews) -> (CGSize, [CGRect]) {
        let count = max(1, columns)
        let cell = max(0, (width - CGFloat(count - 1) * spacing) / CGFloat(count))
        var bottoms = Array(repeating: CGFloat.zero, count: count)
        var frames: [CGRect] = []
        for view in subviews {
            let full = view[QuotaFullWidth.self]
            let column = bottoms.indices.min(by: { bottoms[$0] < bottoms[$1] }) ?? 0
            let y = full ? bottoms.max() ?? 0 : bottoms[column]
            let proposal = ProposedViewSize(width: full ? width : cell, height: nil)
            let height = view.sizeThatFits(proposal).height
            frames.append(CGRect(x: full ? 0 : CGFloat(column) * (cell + spacing), y: y,
                                 width: proposal.width!, height: height))
            if full { bottoms = Array(repeating: y + height + rowSpacing, count: count) }
            else { bottoms[column] = y + height + rowSpacing }
        }
        return (CGSize(width: width, height: max(0, (bottoms.max() ?? 0) - (subviews.isEmpty ? 0 : rowSpacing))), frames)
    }
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        measure(width: max(0, proposal.width.flatMap { $0.isFinite ? $0 : nil } ?? 400), subviews: subviews).0
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let frames = measure(width: bounds.width, subviews: subviews).1
        for index in subviews.indices {
            let frame = frames[index]
            subviews[index].place(at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY),
                                 anchor: .topLeading, proposal: ProposedViewSize(frame.size))
        }
    }
}

/// Marks a subview of `QuotaMasonryLayout` as a group heading or one of its cards.
struct QuotaMasonryRole: Equatable { var group: String, span: Int, header: Bool }
struct QuotaMasonryItem: LayoutValueKey { static let defaultValue: QuotaMasonryRole? = nil }

/// Account groups as masonry, matching the Windows/Linux page: a group's heading spans
/// min(columns, accounts) columns placed on the lowest contiguous block; its cards follow the
/// shortest column inside that block, and only the columns it occupies advance. Later groups
/// therefore fill the space under shorter cards. Subviews stay in data order for focus and VoiceOver.
struct QuotaMasonryLayout: Layout {
    var columns: Int
    var spacing: CGFloat = 14
    var cardSpacing: CGFloat = 14
    var groupSpacing: CGFloat = 10
    var headerGap: CGFloat = 8
    func frames(width: CGFloat, subviews: Subviews) -> (CGSize, [CGRect]) {
        frames(width: width, count: subviews.count, role: { subviews[$0][QuotaMasonryItem.self] }, height: { subviews[$0].sizeThatFits(ProposedViewSize(width: $1, height: nil)).height })
    }
    /// Pure placement, also used by the layout verifier.
    func frames(width: CGFloat, count: Int, role: (Int) -> QuotaMasonryRole?, height: (Int, CGFloat) -> CGFloat) -> (CGSize, [CGRect]) {
        let columnCount = max(1, columns)
        let cell = max(0, (width - CGFloat(columnCount - 1) * spacing) / CGFloat(columnCount))
        let x = { (column: Int) in CGFloat(column) * (cell + spacing) }
        var filled = Array(repeating: CGFloat.zero, count: columnCount)
        var frames = Array(repeating: CGRect.zero, count: count)
        var index = 0
        while index < count {
            guard let group = role(index), group.header else {
                // An untagged or orphaned card behaves like a one-column group without heading.
                let column = filled.indices.min { filled[$0] < filled[$1] } ?? 0
                let h = height(index, cell)
                frames[index] = CGRect(x: x(column), y: filled[column], width: cell, height: h)
                filled[column] += h + groupSpacing; index += 1; continue
            }
            let span = min(columnCount, max(1, group.span))
            var start = 0, top = CGFloat.infinity
            for candidate in 0...(columnCount - span) {
                let y = filled[candidate..<(candidate + span)].max() ?? 0
                if y < top - 0.5 { start = candidate; top = y }
            }
            let blockWidth = CGFloat(span) * cell + CGFloat(span - 1) * spacing
            let headerHeight = height(index, blockWidth)
            frames[index] = CGRect(x: x(start), y: top, width: blockWidth, height: headerHeight)
            var next = Array(repeating: top + headerHeight + headerGap, count: span)
            var bottom = Array(repeating: top + headerHeight, count: span)
            index += 1
            while index < count, let card = role(index), !card.header, card.group == group.group {
                let column = next.indices.min { next[$0] < next[$1] } ?? 0
                let h = height(index, cell)
                frames[index] = CGRect(x: x(start + column), y: next[column], width: cell, height: h)
                bottom[column] = next[column] + h; next[column] = bottom[column] + cardSpacing; index += 1
            }
            for column in 0..<span { filled[start + column] = bottom[column] + groupSpacing }
        }
        let total = count == 0 ? 0 : max(0, (filled.max() ?? 0) - groupSpacing)
        return (CGSize(width: width, height: total), frames)
    }
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        frames(width: max(0, proposal.width.flatMap { $0.isFinite ? $0 : nil } ?? 400), subviews: subviews).0
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let placed = frames(width: bounds.width, subviews: subviews).1
        for index in subviews.indices {
            let frame = placed[index]
            subviews[index].place(at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY), anchor: .topLeading, proposal: ProposedViewSize(frame.size))
        }
    }
}

/// Fill the available width without reserving empty adaptive columns.
struct BalancedGridLayout: Layout {
    var minimumWidth: CGFloat
    var spacing: CGFloat = 10
    var maximumColumns: Int = .max
    /// A lone item in the last row takes the full width (server device summaries);
    /// card grids keep it in one column so it matches the row above.
    var stretchLoneRow = true
    struct Cache {
        struct Key: Equatable { let width: CGFloat, minimum: CGFloat, spacing: CGFloat; let maximum: Int, count: Int }
        struct Measurement { let key: Key, size: CGSize, points: [CGPoint], sizes: [CGSize] }
        var measurements: [Measurement] = []
    }
    func makeCache(subviews: Subviews) -> Cache { Cache() }
    func updateCache(_ cache: inout Cache, subviews: Subviews) { cache.measurements.removeAll(keepingCapacity: true) }
    private func columns(_ width: CGFloat, _ count: Int) -> Int {
        let available = Int(min(CGFloat(max(1, count)), max(1, (width + spacing) / max(1, minimumWidth + spacing))))
        let fit = max(1, min(count, maximumColumns, available))
        return max(1, Int(ceil(Double(count) / ceil(Double(max(1, count)) / Double(fit)))))
    }
    private func rows(_ width: CGFloat, _ subviews: Subviews) -> [[Int]] {
        let count = columns(width, subviews.count)
        return stride(from: 0, to: subviews.count, by: count).map { Array($0..<min($0 + count, subviews.count)) }
    }
    private func measure(_ proposedWidth: CGFloat?, subviews: Subviews, cache: inout Cache) -> Cache.Measurement {
        let width = max(0, proposedWidth.flatMap { $0.isFinite ? $0 : nil } ?? minimumWidth)
        let key = Cache.Key(width: width, minimum: minimumWidth, spacing: spacing, maximum: maximumColumns, count: subviews.count)
        if let known = cache.measurements.first(where: { $0.key == key }) { return known }
        let columns = columns(width, subviews.count)
        var points: [CGPoint] = [], sizes: [CGSize] = [], y: CGFloat = 0
        for row in rows(width, subviews) {
            let cell = max(0, row.count == 1 && stretchLoneRow ? width : (width - CGFloat(columns - 1) * spacing) / CGFloat(columns))
            var height: CGFloat = 0
            for (column, index) in row.enumerated() {
                let size = subviews[index].sizeThatFits(.init(width: cell, height: nil))
                points.append(CGPoint(x: CGFloat(column) * (cell + spacing), y: y)); sizes.append(CGSize(width: cell, height: size.height))
                height = max(height, size.height)
            }
            y += height + spacing
        }
        let result = Cache.Measurement(key: key, size: CGSize(width: width, height: max(0, y - (subviews.isEmpty ? 0 : spacing))), points: points, sizes: sizes)
        if cache.measurements.count >= 8 { cache.measurements.removeFirst() }
        cache.measurements.append(result); return result
    }
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout Cache) -> CGSize { measure(proposal.width, subviews: subviews, cache: &cache).size }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout Cache) {
        let measured = measure(bounds.width, subviews: subviews, cache: &cache)
        for index in subviews.indices {
            subviews[index].place(at: CGPoint(x: bounds.minX + measured.points[index].x, y: bounds.minY + measured.points[index].y), anchor: .topLeading, proposal: ProposedViewSize(measured.sizes[index]))
        }
    }
}

/// Measure each chart once. ViewThatFits would build and probe both a horizontal
/// and a vertical copy of the same expensive Chart/legend trees on every update.
struct ChartPairLayout: Layout {
    struct Cache { var width: CGFloat?; var sizes: [CGSize] = []; var proposals: [CGFloat] = []; var horizontal = false }
    func makeCache(subviews: Subviews) -> Cache { Cache() }
    func updateCache(_ cache: inout Cache, subviews: Subviews) { cache = Cache() }
    private func measure(_ proposed: CGFloat?, subviews: Subviews, cache: inout Cache) -> CGSize {
        let width = max(0, proposed.flatMap { $0.isFinite ? $0 : nil } ?? 818)
        if cache.width != width || cache.sizes.count != subviews.count {
            cache.width = width;cache.horizontal = subviews.count == 2 && width >= 818
            let first = max(450, (width - 18) / 2)
            cache.proposals = cache.horizontal ? [first, width - 18 - first] : Array(repeating:width,count:subviews.count)
            cache.sizes = subviews.indices.map { subviews[$0].sizeThatFits(.init(width:cache.proposals[$0],height:nil)) }
        }
        let height = cache.horizontal ? cache.sizes.map(\.height).max() ?? 0 : cache.sizes.map(\.height).reduce(0,+) + CGFloat(max(0,subviews.count-1))*18
        return CGSize(width:width,height:height)
    }
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout Cache) -> CGSize { measure(proposal.width,subviews:subviews,cache:&cache) }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout Cache) {
        _ = measure(bounds.width,subviews:subviews,cache:&cache)
        var point = bounds.origin
        for index in subviews.indices {
            subviews[index].place(at:point,anchor:.topLeading,proposal:.init(width:cache.proposals[index],height:cache.sizes[index].height))
            if cache.horizontal { point.x += cache.proposals[index]+18 } else { point.y += cache.sizes[index].height+18 }
        }
    }
}

private struct WorkspaceCardColumns: EnvironmentKey { static let defaultValue = 2 }
extension EnvironmentValues {
    var workspaceCardColumns: Int { get { self[WorkspaceCardColumns.self] } set { self[WorkspaceCardColumns.self] = newValue } }
}

/// Content x-offset and width inside an `EdgeFadingScroller`.
struct EdgeFadingScrollerMetrics: PreferenceKey {
    static let defaultValue: [CGFloat] = [0, 0]
    static func reduce(value: inout [CGFloat], nextValue: () -> [CGFloat]) {
        // Unmeasured siblings must not replace the scroll content's actual geometry.
        let next = nextValue()
        if next[1] > 0 { value = next }
    }
}
/// A single-line chip row that fades only the edge hiding chips, and keeps the selected chip in view.
/// Chips must carry `.id(value)` matching `selection`.
struct EdgeFadingScroller<Content: View, Selection: Hashable>: View {
    var selection: Selection
    var fade: CGFloat = 24
    var edgeControls = false
    @ViewBuilder var content: Content
    private enum Boundary: Hashable { case start, end }
    @State private var offset: CGFloat = 0
    @State private var contentWidth: CGFloat = 0
    @State private var viewport: CGFloat = 0
    @Namespace private var space
    /// Which edges currently hide content: "start", "end", both or neither.
    static func overflow(offset: CGFloat, contentWidth: CGFloat, viewport: CGFloat) -> (start: Bool, end: Bool) {
        (offset < -1, contentWidth > 0 && viewport > 0 && offset + contentWidth > viewport + 1)
    }
    var body: some View {
        let edges = Self.overflow(offset: offset, contentWidth: contentWidth, viewport: viewport)
        ScrollViewReader { proxy in
            ScrollView(.horizontal) {
                HStack(spacing: 0) {
                    if edgeControls { Color.clear.frame(width: 1).id(Boundary.start).accessibilityHidden(true) }
                    content
                    if edgeControls { Color.clear.frame(width: 1).id(Boundary.end).accessibilityHidden(true) }
                }.background(GeometryReader { geometry in
                    Color.clear.preference(key: EdgeFadingScrollerMetrics.self, value: [geometry.frame(in: .named(space)).minX, geometry.size.width])
                })
            }
            .scrollIndicators(.hidden)
            .coordinateSpace(name: space)
            .background(GeometryReader { geometry in
                Color.clear.onChange(of: geometry.size.width, initial: true) { _, width in viewport = width }
            })
            .onPreferenceChange(EdgeFadingScrollerMetrics.self) { values in
                if abs(offset - values[0]) > 0.5 { offset = values[0] }
                if abs(contentWidth - values[1]) > 0.5 { contentWidth = values[1] }
            }
            .mask {
                HStack(spacing: 0) {
                    LinearGradient(colors: [.clear, .black], startPoint: .leading, endPoint: .trailing).frame(width: edges.start ? fade : 0)
                    Rectangle()
                    LinearGradient(colors: [.black, .clear], startPoint: .leading, endPoint: .trailing).frame(width: edges.end ? fade : 0)
                }
            }
            .overlay(alignment: .leading) {
                if edgeControls && edges.start { edgeButton(.start, proxy: proxy) }
            }
            .overlay(alignment: .trailing) {
                if edgeControls && edges.end { edgeButton(.end, proxy: proxy) }
            }
            .accessibilityValue(edges.start || edges.end ? L("可左右滚动查看更多") : "")
            .onAppear { proxy.scrollTo(selection, anchor: .center) }
            .onChange(of: selection) { _, value in withMotion(.spring) { proxy.scrollTo(value, anchor: .center) } }
        }
    }
    private func edgeButton(_ edge: Boundary, proxy: ScrollViewProxy) -> some View {
        let start = edge == .start
        let title = start ? L("向左查看更多") : L("向右查看更多")
        return Button {
            withMotion(.spring) { proxy.scrollTo(edge, anchor: start ? .leading : .trailing) }
        } label: {
            Image(systemName: start ? "chevron.left" : "chevron.right")
                .font(AppFont.caption.weight(.semibold)).frame(width: 24, height: 24)
                .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 6))
                .contentShape(Rectangle())
        }.buttonStyle(.plain).help(title).accessibilityLabel(title)
    }
}

struct Surface<Content: View>: View {
    var title: String?
    var spacing: CGFloat = DesignTokens.spaceCardContent
    var padding: CGFloat = DesignTokens.spaceCard
    var tint: Color = .clear
    var minimumHeight: CGFloat? = nil
    @ViewBuilder var content: Content
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        VStack(alignment: .leading, spacing: spacing) {
            if let title { Text(title).font(.system(size: DesignTokens.fontCardTitle, weight: DesignTokens.weightStrong)) }
            content
        }
        .frame(maxWidth: .infinity, alignment: .leading).padding(padding)
        .frame(minHeight: minimumHeight, alignment: .topLeading)
        .modifier(NeutralCard(tint: tint))
    }
}

private struct AccessibleSurfacePreview: EnvironmentKey { static let defaultValue = false }
private struct TranslucentPanel: EnvironmentKey { static let defaultValue = false }
extension EnvironmentValues {
    var translucentPanel: Bool {
        get { self[TranslucentPanel.self] }
        set { self[TranslucentPanel.self] = newValue }
    }
    var previewAccessibleSurfaces: Bool {
        get { self[AccessibleSurfacePreview.self] }
        set { self[AccessibleSurfacePreview.self] = newValue }
    }
}
struct NeutralCard: ViewModifier {
    var tint: Color = .clear
    @Environment(\.translucentPanel) private var translucentPanel
    @Environment(\.previewAccessibleSurfaces) private var previewAccessible
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.colorSchemeContrast) private var contrast
    @Environment(\.colorScheme) private var scheme
    private var plain: Bool { previewAccessible || reduceTransparency || contrast == .increased }
    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: Palette.radiusCard)
        content.background {
            if plain { shape.fill(Color(nsColor: .controlBackgroundColor)) }
            else if translucentPanel {
                // A neutral gray wash lets the popover material and surrounding colors show through.
                shape.fill((scheme == .light ? Color(white: 0.9) : Color(nsColor: .controlBackgroundColor)).opacity(DesignTokens.panelCardOpacity))
            }
            // The detail page already sits on a material; a second blur under each card only muddies it.
            // The card is lifted by its own shadow, so text inside casts none.
            else { shape.fill(Palette.detailCard).modifier(CardElevation(dark: scheme == .dark)) }
            shape.fill(LinearGradient(colors: [tint.opacity(0.18), tint.opacity(0.04)], startPoint: .topLeading, endPoint: .bottomTrailing))
        }
        .overlay {
            if !plain {
                shape.strokeBorder(LinearGradient(colors: [.white.opacity(DesignTokens.edgeHighlightOpacity), .clear], startPoint: .top, endPoint: .init(x: 0.5, y: 0.12)), lineWidth: DesignTokens.borderWidth).allowsHitTesting(false)
            }
        }
        // Panel cards are translucent, so the whole card keeps the soft shadow in both appearances.
        .shadow(color: .black.opacity(!plain && translucentPanel ? (scheme == .light ? 0.035 : DesignTokens.elevationShadowDark) : 0), radius: DesignTokens.elevationShadowBlur, y: DesignTokens.elevationShadowY)
        .overlay(shape.strokeBorder(Palette.cardBorder.opacity(previewAccessible || contrast == .increased ? 1 : DesignTokens.cardBorderOpacity), lineWidth: previewAccessible || contrast == .increased ? 2 : DesignTokens.borderWidth))
    }
}
/// Card elevation on the detail page. Light cards are lighter than the page and carry a contact
/// shadow plus a soft key shadow; dark cards are lighter by colour and keep the soft shadow alone.
struct CardElevation: ViewModifier {
    var dark: Bool
    func body(content: Content) -> some View {
        content
            .shadow(color: .black.opacity(dark ? DesignTokens.elevationContactDark : DesignTokens.elevationContactLight), radius: DesignTokens.elevationContactBlur, y: DesignTokens.elevationContactY)
            .shadow(color: .black.opacity(dark ? DesignTokens.elevationShadowDark : DesignTokens.elevationShadowLight), radius: DesignTokens.elevationShadowBlur, y: DesignTokens.elevationShadowY)
    }
}
struct RootView: View, Equatable {
    static func == (lhs: Self, rhs: Self) -> Bool { lhs.model === rhs.model && lhs.compact == rhs.compact && lhs.page == rhs.page && lhs.nativePanelBackground == rhs.nativePanelBackground }
    @Environment(\.workspaceCardColumns) private var workspaceCardColumns
    let model: AppModel
    @StateObject private var observation: SurfaceObservation
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorSchemeContrast) private var contrast
    @Environment(\.previewAccessibleSurfaces) private var previewAccessible
    var compact = true
    var nativePanelBackground = false
    private let snapshotPage: String?
    private var activePage: String { compact ? (snapshotPage ?? tab) : page }
    private let page: String
    private var scope: String { compact ? "panel" : activePage == "analysis" ? "analysis" : "overview" }
    private var filters: DashboardFilterPreference {
        get { model.filters(for: scope) }
        nonmutating set { model.updateFilters(newValue, scope: scope) }
    }
    private func filterBinding<Value>(_ key: WritableKeyPath<DashboardFilterPreference, Value>) -> Binding<Value> { Binding(get: { filters[keyPath: key] }, set: { filters[keyPath: key] = $0 }) }
    @AppStorage private var tab: String
    @AppStorage private var costMode: Bool
    @AppStorage private var serverFilter: String
    @AppStorage private var serverSelection: String
    @AppStorage private var serverView: String
    /// Tallest collapsed card per quota group, measured once per group.
    @State private var collapsedQuotaHeights: [String: CGFloat] = [:]
    @AppStorage private var trendExpanded: Bool
    @AppStorage private var sessionsExpanded: Bool
    @AppStorage(NativePanelKey.accounts.rawValue) private var panelAccounts = "{}"
    @AppStorage private var quotaStyle: String
    @AppStorage(QuotaSort.storageKey) private var quotaSortRaw = QuotaSort.custom.rawValue
    @Namespace private var agentChips
    @Namespace private var serverChips
    private var usageDashboard: Dashboard { compact ? model.panelDashboard : activePage == "analysis" ? model.dashboard : model.overviewDashboard }
    init(model: AppModel, compact: Bool = true, page: String = "agent", nativePanelBackground: Bool = false) {
        self.model = model; self.compact = compact; self.page = page;
        _observation = StateObject(wrappedValue: SurfaceObservation(model: model, compact: compact, page: page)); self.nativePanelBackground = nativePanelBackground
        self.snapshotPage = CommandLine.arguments.contains("--render") ? page : nil
        _tab = AppStorage(wrappedValue: page, NativePanelKey.scoped(.panelPage, .detailPage, compact: compact))
        _serverFilter = AppStorage(wrappedValue: "all", NativePanelKey.scoped(.panelServerFilter, .detailServerFilter, compact: compact))
        _serverSelection = AppStorage(wrappedValue: "all", NativePanelKey.scoped(.panelServerSelection, .detailServerSelection, compact: compact))
        _serverView = AppStorage(wrappedValue: "", NativePanelKey.scoped(.panelServerView, .detailServerView, compact: compact))
        _trendExpanded = AppStorage(wrappedValue: false, NativePanelKey.scoped(.panelTrend, .detailTrend, compact: compact))
        _sessionsExpanded = AppStorage(wrappedValue: false, NativePanelKey.scoped(.panelSessions, .detailSessions, compact: compact))
        _costMode = AppStorage(wrappedValue: false, NativePanelKey.scoped(.panelCost, .detailCost, compact: compact))
        _quotaStyle = AppStorage(wrappedValue: QuotaCardStyle.card.rawValue, QuotaCardStyle.storageKey(compact: compact))
    }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        accountObservedContent
            .overlay(alignment: .top) { AccountFlowNotice(model: model) }
            .onChange(of: tab) { _, value in if compact { model.setServerVisible(value == "servers", window: "panel"); if value == "servers" { Task { await model.sampleHosts() } } } }
            .onAppear { if compact { model.setServerVisible(activePage == "servers", window: "panel") } }
    }
    // Keep each modifier chain small enough for release-build type checking.
    private var rootLayout: some View {
        VStack(spacing: 0) {
            QueryProgressView(activity: model.queryActivity, cancel: model.cancelDashboardQuery)
            if compact { header }
            Divider().opacity(0.55)
            ScrollViewReader { proxy in
            ScrollView {
                Group {
                    if activePage == "servers" { LazyVStack(alignment: .leading, spacing: compact ? 8 : 12) { serverContent }.transition(.page(reduced: reduceMotion)) }
                    else { VStack(alignment: .leading, spacing: compact ? DesignTokens.panelSectionGap : DesignTokens.spaceSection) { if activePage == "analysis" { analysisContent } else { agentContent } }.transition(.page(reduced: reduceMotion)) }
                }.padding(compact ? DesignTokens.panelPadding : DesignTokens.contentPadding).background(OverlayScrollStyle()).background(ScrollMemory(key: scope + "." + activePage, ready: usageDashboard.generatedAt > 0))
                    .background { if !compact && activePage == "agent" { AccountFocusScroller(store: model.accountFocus, proxy: proxy, reveal: revealAccount) } }
            }
            }
            Divider().opacity(0.55)
            footer
        }
    }
    private var styledContent: some View {
        rootLayout
        .accessibilityIdentifier(activePage == "servers" ? "server-overview" : "agent-overview")
        .frame(height: compact ? model.panelHeight : nil)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background { rootBackground }
        .environment(\.translucentPanel, compact)
        .environment(\.surfaceActive, model.isWindowVisible(compact ? "panel" : "detail") && (compact || model.detailPage == activePage))
        .pageMotion(value: activePage)
        .font(AppFont.body).disabled(model.installingUpdate)
        .aieyesAccent()
    }
    private var accountObservedContent: some View {
        styledContent
        .onAppear { initializePanelAccounts() }
        .onChange(of: model.settings) { _, _ in initializePanelAccounts() }
        .onChange(of: usageDashboard.generatedAt) { _, _ in initializePanelAccounts() }
        .onChange(of: usageDashboard.quotaOrder) { _, _ in initializePanelAccounts() }
    }
    @ViewBuilder private var rootBackground: some View {
        if compact {
            // NSPopover already supplies behind-window vibrancy. Avoid stacking blur layers.
            if !nativePanelBackground { Color(nsColor: .windowBackgroundColor).opacity(reduceTransparency || contrast == .increased || previewAccessible ? 1 : 0.12) }
        } else {
            ZStack {
                Rectangle().fill(.ultraThinMaterial)
                Color(nsColor: .windowBackgroundColor).opacity(0.5)
            }
        }
    }
    private func initializePanelAccounts() {
        guard compact && model.settingsLoaded && usageDashboard.generatedAt > 0 && !CommandLine.arguments.contains("--render") else { return }
        if panelAccounts == "{}" { panelAccounts = PanelAccountPreference.migrated(UserDefaults.standard.string(forKey: NativePanelKey.accountsLegacy.rawValue) ?? "{}") }
    }
    private var header: some View { SurfaceHeader(model: model, tab: $tab, compact: compact, activePage: activePage) }
    private var footer: some View { SurfaceFooter(model: model, compact: compact, activePage: activePage) }
    @ViewBuilder private var agentContent: some View {
        WhatsNewBanner(service: model.outbound) { model.openWhatsNew() }
        let needsSetup = model.settings.sources.isEmpty && model.settings.accounts.isEmpty && !hasUsageData && displayedQuotaAccounts.isEmpty
        if needsSetup {
            connectionGuide
            sessionStrip
        } else {
            // One chip row (not ViewThatFits) so the sliding selection has a single matched source.
            EdgeFadingScroller(selection: filters.provider, edgeControls: true) { HStack(spacing: 4) { agentButtons }.motion(.spring, value: filters.provider) }
            sessionStrip
            Surface(spacing: 6, padding: 12) {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing:24) { todayHeading; todayReading; Spacer(minLength:8); analysisAction }
                    VStack(alignment:.leading,spacing:8) { HStack { todayHeading; Spacer(); analysisAction }; todayReading }
                }
                if dashboardReady && usageDashboard.summary.total > 0 { TokenComposition(tokens: usageDashboard.summary.tokens, barWidth: compact ? 120 : 200) }
            }
            quotaSection
        }
        if !model.runningEstimates.isEmpty { samplingNotice }
    }
    private var samplingNotice: some View {
        SamplingNotice(count: model.runningEstimates.count, attention: model.samplingNeedsAttention) { model.openSettings(.init(category: "general", section: "advanced")) }
    }
    private var todayHeading: some View { HStack(spacing:6) { Text(L("今日用量")).font(AppFont.caption).foregroundStyle(.secondary); RefreshIndicator(model:model,key:"scan") }.fixedSize() }
    /// The first read has not arrived: the same row as a skeleton, so no zero shows and nothing moves when it lands.
    @ViewBuilder private var todayReading: some View {
        if dashboardReady { todayMetrics } else { todayMetrics.modifier(LoadingPlaceholder(active: true)) }
    }
    private var dashboardReady: Bool { usageDashboard.generatedAt > 0 }
    private var todayMetrics: some View {
        HStack(spacing:20) {
            FloatingTokenCard(total:usageDashboard.summary.total,tokens:usageDashboard.summary.tokens,inline:true,valueSize:compact ? DesignTokens.fontPanelOverview : DesignTokens.fontNumber)
            HStack(spacing:6) { Text(L("API 等价成本")).foregroundStyle(.secondary); todayCost.font(.system(size:compact ? DesignTokens.fontPanelOverview : DesignTokens.fontNumber,weight:.semibold)) }
        }.font(AppFont.secondary).monospacedDigit().fixedSize(horizontal:true,vertical:false)
    }
    private var todayCost: some View {
        let value = usageDashboard.summary.costAvailable ? Format.money(usageDashboard.summary.cost) : "—"
        return Text(value).numericTransition(value: value)
    }
    private var analysisAction: some View { HStack { Button(L("查看分析"),systemImage:"arrow.up.right") { model.openAnalysis(from:scope) }.font(AppFont.caption).tint(.primary).fixedSize(); PricingWarning { model.openPricing() }.opacity(usageDashboard.summary.pricedTokens < usageDashboard.summary.total ? 1 : 0).allowsHitTesting(usageDashboard.summary.pricedTokens < usageDashboard.summary.total).disabled(usageDashboard.summary.pricedTokens >= usageDashboard.summary.total).accessibilityHidden(usageDashboard.summary.pricedTokens >= usageDashboard.summary.total) }.fixedSize() }
    @ViewBuilder private var agentButtons: some View {
        agentButton("all", title: L("全部"))
        ForEach(model.overviewAgentProviders, id: \.self) { provider in agentButton(provider, title: Format.provider(provider)) }
    }
    private func agentButton(_ provider: String, title: String) -> some View {
        Button(title) { filters.provider = provider }.buttonStyle(.chip(selected: filters.provider == provider, tint: Palette.category(provider), in: agentChips)).id(provider)
    }
    @State private var showingHealth = false
    @ViewBuilder private var analysisContent: some View {
        if !compact {
            Picker(L("用量分析"), selection: $showingHealth) {
                Text(L("使用概览")).tag(false)
                Text(L("模型状况")).tag(true)
            }.pickerStyle(.segmented).labelsHidden().frame(width: 240)
        }
        if showingHealth && !compact {
            AnalysisQueryNotice(model: model)
            ModelHealthView(appModel: model)
        } else {
            usageContent
        }
    }
    @ViewBuilder private var usageContent: some View {
        if model.settings.sources.isEmpty { connectionGuide }
        FlowLayout(spacing: 8) {
            Picker("Agent", selection: filterBinding(\.provider)) {
                Text(L("全部 Agent")).tag("all")
                ForEach(CoreContract.usageProviders, id: \.self) { Text(Format.provider($0)).tag($0) }
            }.labelsHidden()

            if !compact {
                Picker(L("数据源"), selection: filterBinding(\.source)) {
                    Text(L("全部数据源")).tag("all")
                    ForEach(selectableSources) { Text($0.displayName).tag($0.id) }
                }.labelsHidden()
                Picker(L("模型"), selection: filterBinding(\.model)) {
                    Text(L("全部模型")).tag("all")
                    ForEach(Array(Set(model.modelOptions + (filters.model == "all" ? [] : [filters.model]))).sorted(), id: \.self) { Text(usageDashboard.modelName($0)).tag($0) }
                }.labelsHidden()
            }
            Group { Picker(L("时间范围"), selection: Binding(get: { filters.rangeChoice }, set: { filters.rangeChoice = $0 })) { Text(L("今日")).tag("1"); Text(L("最近 7 天")).tag("7"); Text(L("最近 30 天")).tag("30"); Text(L("最近 90 天")).tag("90"); Text(L("最近一年")).tag("365"); Text(L("所有")).tag("all"); Text(L("自定义日期")).tag("custom") }.labelsHidden().fixedSize() }
        }.controlSize(.regular)
        activeFilters
        if scope == "analysis" { AnalysisQueryNotice(model: model) }
        let displayed = scope == "analysis" ? model.appliedAnalysisFilters ?? filters : filters

        HStack(alignment: .firstTextBaseline) {
            Text(displayed.isToday ? L("今日概览") : L("使用概览")).font(.system(size: compact ? DesignTokens.fontPanelOverview : DesignTokens.fontTitle, weight: DesignTokens.weightStrong)); RefreshIndicator(model: model, key: "scan")
            Spacer()
        }
        if filters.dateRange?.kind == "custom" {
            VStack(alignment: .leading, spacing: 8) {
                DatePicker(L("开始日期"), selection: Binding(get: { filters.customStart }, set: { filters.customStart = $0 }), in: ...filters.customEnd, displayedComponents: .date).environment(\.locale, AieyesLocale.locale)
                DatePicker(L("结束日期"), selection: Binding(get: { filters.customEnd }, set: { filters.customEnd = $0 }), in: filters.customStart..., displayedComponents: .date).environment(\.locale, AieyesLocale.locale)
            }.font(AppFont.secondary)
        }
        if hasUsageData {
            HStack(spacing: 10) {
                if compact { FloatingTokenCard(total: usageDashboard.summary.total, tokens: usageDashboard.summary.tokens) } else { StatCard(title: L("总 Token"), value: Format.compact(usageDashboard.summary.total), detail: "", icon: "sparkle", accent: Palette.accent, change: PeriodChange.make(usageDashboard.comparison, cost: false), series: PeriodChange.series(usageDashboard.trendDays, usageDashboard.comparison, cost: false)) }
                StatCard(title: L("API 等价成本"), value: usageDashboard.summary.costAvailable ? Format.money(usageDashboard.summary.cost) : "—", detail: "", icon: "dollarsign.circle", accent: Palette.accent, pricingIncomplete: usageDashboard.summary.total > usageDashboard.summary.pricedTokens, onPricing: { model.openPricing() }, change: compact ? nil : PeriodChange.make(usageDashboard.comparison, cost: true), series: compact ? [] : PeriodChange.series(usageDashboard.trendDays, usageDashboard.comparison, cost: true))
            }
            if !compact { CacheSummaryCard(tokens: usageDashboard.summary.tokens) }
        } else if !dashboardReady && !model.settings.sources.isEmpty { usageSkeleton }
        else if !model.settings.sources.isEmpty { usageEmptyState }
        if !model.runningEstimates.isEmpty { samplingNotice }
        if hasUsageData {
            if compact {
                DisclosureGroup(filters.dateRange == nil ? L("近 {0} 天趋势与每日明细" , max(7, filters.days)) : L("所选日期趋势与每日明细"), isExpanded: $trendExpanded) { UsageChart(days: recentDays, rows: recentRows, cost: false, modelNames: usageDashboard.modelDisplayNames ?? [:]).equatable().frame(minHeight: 220); DailyUsage(days: recentDays, rows: recentRows, compact: true, modelNames: usageDashboard.modelDisplayNames ?? [:]).equatable() }.font(AppFont.secondary)
                Button { model.showDetailPage?("agent") } label: { Text(L("用量详情")).frame(maxWidth: .infinity) }.buttonStyle(.aieyes).accessibilityLabel(L("打开用量详情"))
            } else {
                HStack { Label(L("使用趋势"), systemImage:"chart.xyaxis.line").font(AppFont.section); Spacer(); Picker(L("统计指标"), selection: $costMode) { Text("Token").tag(false); Text(L("API 等价成本")).tag(true) }.pickerStyle(.segmented).frame(width: 230) }
                ChartPairLayout { trendSurface(today: displayed.isToday); modelSurface(today: displayed.isToday) }
                Surface(title: displayed.dateRange == nil ? L("过去 365 天") : L("所选日期用量")) {
                    let heatModels = usageDashboard.heatmapDayModels ?? usageDashboard.dayModels
                    let names = usageDashboard.modelDisplayNames ?? [:]
                    Group {
                    if displayed.dateRange == nil {
                        Heatmap(days: usageDashboard.heatmap, cost: costMode, dayModels: heatModels, modelNames: names).equatable()
                    } else {
                        YearlyHeatmaps(days: usageDashboard.heatmap, cost: costMode, dayModels: heatModels, modelNames: names)
                    }
                    }.environment(\.selectedHeatDays, $heatSelection)
                    .environment(\.showHeatRange, $showHeatRange)
                    HeatRangeTools(days: usageDashboard.heatmap, dayModels: heatModels, names: names, cost: costMode,
                                   range: $heatSelection, showDetail: $showHeatRange) { range in
                        filters.dateRange = DashboardDateRange(kind: "custom", start: range.lowerBound, end: range.upperBound)
                        heatSelection = nil
                    }
                }
            }
        }
    }
    private func trendSurface(today: Bool) -> some View { Surface(title: today ? L("近 7 天趋势") : L("每日用量")) { UsageChart(days: usageDashboard.trendDays, rows: usageDashboard.dayModels, cost: costMode, modelNames: usageDashboard.modelDisplayNames ?? [:]).equatable().frame(minHeight: DesignTokens.chartSurfaceHeight) } }
    private func modelSurface(today: Bool) -> some View { Surface(title: today ? L("今日模型分布") : L("模型分布")) { ModelChart(models: usageDashboard.models, cost: costMode, modelNames: usageDashboard.modelDisplayNames ?? [:]).equatable().frame(minHeight: DesignTokens.chartSurfaceHeight) } }
    /// Stands in for the stat cards until the first read, instead of an empty state that would be wrong.
    private var usageSkeleton: some View {
        HStack(spacing: 10) {
            if compact { FloatingTokenCard(total: 0, tokens: Tokens()) } else { StatCard(title: L("总 Token"), value: "—", detail: "", icon: "sparkle", accent: Palette.accent) }
            StatCard(title: L("API 等价成本"), value: "—", detail: "", icon: "dollarsign.circle", accent: Palette.accent)
        }.modifier(LoadingPlaceholder(active: true))
    }
    private var usageEmptyState: some View {
        let onlyQuota = model.settings.sources.allSatisfy { $0.provider == "deepseek" }
        let failed = usageDashboard.sources.contains { $0.enabled && $0.status?.failureReason != nil }
        return Surface(title: onlyQuota ? L("此来源提供账户额度") : failed ? L("记录同步失败") : hasActiveFilters ? L("没有匹配的用量记录") : model.dataTime == 0 ? L("尚未同步用量记录") : L("此时间范围暂无用量")) {
            Text(onlyQuota ? L("连接账户查看额度与余额；添加日志目录后分析用量。") : failed ? L("请检查对应来源的错误后重试。") : filters.rangeChoice == "all" ? (hasActiveFilters ? L("尝试清除筛选。") : L("可以同步最新日志。")) : L("保留筛选与日期入口，可同步记录或扩大范围。")).font(AppFont.secondary).foregroundStyle(.secondary)
            HStack { if onlyQuota { Button(L("添加日志来源")) { model.openSettings(.init(provider: "codex", section: "machines")) } } else { Button(L("同步记录")) { Task { await model.scan() } }; if filters.rangeChoice != "all" { Button(L("查看所有日期")) { filters.rangeChoice = "all" } }; if hasActiveFilters { Button(L("清除筛选")) { filters.provider = "all"; filters.account = "all"; filters.source = "all"; filters.model = "all" } } } }
        }
    }
    private var hasActiveFilters: Bool { filters.provider != "all" || filters.source != "all" || filters.model != "all" || filters.account != "all" }
    private var hasUsageData: Bool {
        usageDashboard.summary.total > 0 || usageDashboard.summary.hasNativeCredits || usageDashboard.trendDays.contains { $0.total > 0 || $0.hasNativeCredits } || usageDashboard.heatmap.contains { $0.total > 0 || $0.hasNativeCredits }
    }
    private var connectionGuide: some View {
        Surface(title: L("启用你的第一个 Agent")) {
            Text(L("添加日志目录查看用量，登录账户查看额度。")).font(AppFont.secondary).foregroundStyle(.secondary)
            ViewThatFits(in: .horizontal) {
                HStack { connectionButtons }
                VStack(alignment: .leading, spacing: 8) { connectionButtons }
            }
        }
    }
    @ViewBuilder private var connectionButtons: some View {
        Button(L("配置向导"), systemImage: "checklist") { model.showDetailPage?("setup") }.buttonStyle(.aieyesPrimary).controlSize(.large)
        Button(L("手动设置"), systemImage: "folder") { model.openSettings(.init(section: "machines")) }
    }
    @ViewBuilder private var activeFilters: some View {
        if hasActiveFilters || !filters.isToday {
            filterChips
        }
    }
    private var filterChips: some View {
            FlowLayout {
                if filters.provider != "all" { filterChip("Agent：" + Format.provider(filters.provider)) { filters.provider = "all" } }
                if !filters.isToday { filterChip(filters.rangeTitle) { filters.rangeChoice = "1" } }
                Button(L("清除全部")) { filters.provider = "all"; filters.account = "all"; filters.source = "all"; filters.model = "all"; filters.rangeChoice = "1" }
                if filters.source != "all" {
                    filterChip(L("数据源：") + (model.settings.sources.first { $0.id == filters.source }?.displayName ?? filters.source)) { filters.source = "all" }
                }
                if filters.model != "all" { filterChip(L("模型：") + usageDashboard.modelName(filters.model)) { filters.model = "all" } }
            }
    }
    private func filterChip(_ title: String, clear: @escaping () -> Void) -> some View {
        HStack(spacing: 8) {
            Text(title).font(AppFont.secondary).lineLimit(2).help(title)
            Button(action: clear) { Image(systemName: "xmark.circle.fill").frame(width: DesignTokens.iconButtonSize, height: DesignTokens.iconButtonSize) }.buttonStyle(.plain).accessibilityLabel(L("清除") + title)
        }.padding(.leading, DesignTokens.controlPaddingX).background(Palette.accent.opacity(DesignTokens.controlTintOpacity), in: RoundedRectangle(cornerRadius: DesignTokens.radiusControl))
    }
    private var recentDays: [Aggregate] { filters.dateRange == nil ? Array(usageDashboard.trendDays.suffix(max(7, filters.days))) : usageDashboard.trendDays }
    private var selectableSources: [AgentSource] {
        model.settings.sources.filter { filters.provider == "all" || CoreContract.sameAgent($0.provider, filters.provider) }
    }
    private var recentRows: [DayModel] {
        let dates = Set(recentDays.map(\.key))
        return usageDashboard.dayModels.filter { dates.contains($0.day) }
    }
    private var sessionStrip: some View { SessionStrip(model: model, status: model.sessionStripStatus, expanded: $sessionsExpanded, compact: compact, provider: filters.provider) }
    private func filtered(_ account: AgentAccount) -> Bool { filters.provider == "all" || CoreContract.sameAgent(filters.provider, account.provider) }
    private var candidateQuotaAccounts: [AgentAccount] {
        let selections = PanelAccountPreference.selections(panelAccounts, accounts: model.panelCandidates(usageDashboard.quotas), order: usageDashboard.quotaOrder ?? [])
        return model.quotaCardAccounts(usageDashboard.quotas).filter { account in
            filtered(account) && (!compact || selections[account.provider]?.contains(account.key) == true)
        }
    }
    private var displayedQuotaAccounts: [AgentAccount] {
        candidateQuotaAccounts.filter { account in
            guard let quota = usageDashboard.quotas.first(where: { $0.id == account.key }) else { return true }
            return model.settings.visibleQuota(quota) != nil
        }
    }
    /// Every account the current Agent filter would show was hidden as free.
    private var onlyFreeQuotaHidden: Bool {
        !model.quotaCardAccounts(usageDashboard.quotas).contains(where: filtered) && model.quotaAccounts.contains(where: filtered)
    }
    private var displayedQuotas: [Quota] { usageDashboard.quotas.compactMap(model.settings.visibleQuota) }
    private var quotaProviders: [String] {
        let order = usageDashboard.quotaOrder ?? []
        let custom = CoreContract.agentProviders.filter { provider in displayedQuotaAccounts.contains { CoreContract.sameAgent($0.provider, provider) } }.sorted { left, right in
            let leftRank = order.firstIndex { CoreContract.sameAgent(String($0.split(separator: ":", maxSplits: 1).first ?? ""), left) } ?? Int.max
            let rightRank = order.firstIndex { CoreContract.sameAgent(String($0.split(separator: ":", maxSplits: 1).first ?? ""), right) } ?? Int.max
            return leftRank == rightRank ? (CoreContract.agentProviders.firstIndex(of: left) ?? 0) < (CoreContract.agentProviders.firstIndex(of: right) ?? 0) : leftRank < rightRank
        }
        guard quotaSort != .custom else { return custom }
        // Groups follow the first account each contributes to the sorted list.
        let sorted = quotaSort.ordered(custom.flatMap(customQuotaAccounts).map(\.key), quotas: quotaLookup)
        let accounts = Dictionary(displayedQuotaAccounts.map { ($0.key, $0.provider) }, uniquingKeysWith: { first, _ in first })
        return custom.sorted { left, right in
            let rank: (String) -> Int = { provider in sorted.firstIndex { accounts[$0].map { CoreContract.sameAgent($0, provider) } == true } ?? Int.max }
            let (a, b) = (rank(left), rank(right))
            return a != b ? a < b : (custom.firstIndex(of: left) ?? 0) < (custom.firstIndex(of: right) ?? 0)
        }
    }
    private var quotaSort: QuotaSort { QuotaSort(rawValue: quotaSortRaw) ?? .custom }
    private var quotaLookup: [String: Quota] { Dictionary(displayedQuotas.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first }) }
    private var quotaColumns: Int { compact ? 1 : workspaceCardColumns }
    /// Dial or two-column rings; nil keeps the account cards.
    private var ringStyle: QuotaCardStyle? { QuotaCardStyle(rawValue: quotaStyle).flatMap { $0 == .card ? nil : $0 } }
    private func customQuotaAccounts(_ provider: String) -> [AgentAccount] {
        displayedQuotaAccounts.filter { CoreContract.sameAgent($0.provider, provider) }.sorted {
            (usageDashboard.quotaOrder?.firstIndex(of: $0.key) ?? Int.max) < (usageDashboard.quotaOrder?.firstIndex(of: $1.key) ?? Int.max)
        }
    }
    /// One group's accounts in the chosen sort; the custom order breaks ties.
    private func quotaAccounts(_ provider: String) -> [AgentAccount] {
        let accounts = customQuotaAccounts(provider)
        guard quotaSort != .custom else { return accounts }
        let byKey = Dictionary(accounts.map { ($0.key, $0) }, uniquingKeysWith: { first, _ in first })
        return quotaSort.ordered(accounts.map(\.key), quotas: quotaLookup).compactMap { byKey[$0] }
    }
    /// Brings one account's card into the overview for `AccountFocusScroller`: widens the Agent
    /// filter when it hides the account and opens the account's group. Returns the scroll target.
    private func revealAccount(_ key: String) -> String? {
        guard let account = model.quotaCardAccounts(usageDashboard.quotas).first(where: { $0.key == key }),
              let provider = CoreContract.agentProviders.first(where: { CoreContract.sameAgent($0, account.provider) }) else { return nil }
        if !filtered(account) { var next = filters; next.provider = "all"; model.updateFilters(next, scope: scope) }
        guard ringStyle == nil else {
            // Ring styles have one tile per quota group; the account's first tile is the target.
            return displayedQuotas.first { $0.id == key }.flatMap { QuotaRingModel.items($0).first?.id } ?? key
        }
        UserDefaults.standard.set(true, forKey: "quota.group." + scope + "." + provider)
        return AccountFocusStore.anchor(key)
    }
    private func quotaGroup(_ provider: String) -> some View {
        let accounts = quotaAccounts(provider)
        return QuotaGroupSection(key: "quota.group." + scope + "." + provider, model: model, provider: provider,
            accountCount: accounts.count,
            quotas: displayedQuotas.filter { quota in CoreContract.sameAgent(quota.provider, provider) && accounts.contains { $0.key == quota.id } }) {
            ForEach(accounts, id: \.key) { account in
                let quota = displayedQuotas.first { $0.id == account.key }
                Group {
                if let quota { AccountObservedQuota(model: model, quota: quota, compact: compact, defaultExpanded: false) }
                else { QuotaAwaitingCard(model: model, account: account, provider: provider) }
                }.modifier(AccountCardActions(model: model, account: account, opensMainWindow: compact, quotaTypes: quota?.quotaTypes ?? []))
                    .modifier(AccountFocusHighlight(store: model.accountFocus, account: compact ? "" : account.key))
                    .modifier(ReadingHighlight(stamp: displayedQuotas.first(where: { $0.id == account.key })?.updatedAt))
                    .id(AccountFocusStore.anchor(account.key))
                    // Collapsed cards of one group share the tallest collapsed height.
                    .environment(\.collapsedQuotaHeight, collapsedQuotaHeights[provider] ?? 0)
                    .transformPreference(CollapsedQuotaMeasurements.self) { values in values = values.values.max().map { [provider: $0] } ?? [:] }
                    .layoutValue(key: QuotaMasonryItem.self, value: QuotaMasonryRole(group: provider, span: accounts.count, header: false))
                    .transition(.opacity)
            }
        }
    }
    @State private var showHeatRange = false
    @State private var heatSelection: ClosedRange<String>?
    @State private var showingRingFailures = false
    private var failedRingAccounts: [Quota] {
        let keys = Set(displayedQuotaAccounts.map(\.key))
        return displayedQuotas.filter { keys.contains($0.id) && $0.queryFailure != nil }
    }
    private var quotaHeading: some View {
        HStack(spacing: 8) {
            Text(L("账户额度")).font(compact ? AppFont.section : AppFont.title)
            if !displayedQuotaAccounts.isEmpty { Text(L("{0} 个账户", displayedQuotaAccounts.count)).font(AppFont.caption).foregroundStyle(.secondary).monospacedDigit() }
            RefreshIndicator(model: model, key: "quotas")
            if ringStyle != nil {
                if !failedRingAccounts.isEmpty {
                    Button(L("{0} 个失败", failedRingAccounts.count), systemImage: "exclamationmark.triangle") { showingRingFailures = true }
                        .font(AppFont.caption).buttonStyle(.plain).foregroundStyle(Palette.warn)
                        .popover(isPresented: $showingRingFailures) {
                            QuotaFailureList(model: model, provider: "", failures: failedRingAccounts, close: { showingRingFailures = false }) { quota in
                                showingRingFailures = false
                                model.openSettings(.init(provider: quota.provider, accountKey: quota.id, section: "accounts"))
                            }
                        }
                } else { QuotaRingLegend().padding(.leading, 4) }
            }
        }.fixedSize()
    }
    private func quotaActions(labels: Bool = false) -> some View {
        HStack(spacing: 8) {
            QuotaStylePicker(showsLabels: labels, selection: $quotaStyle)
            // The main window names the order on the button; the panel keeps the icon.
            QuotaSortMenu(showsTitle: !compact) { model.openSettings(.init(category: "general", section: "panel")) }
            QuotaRefreshButton(model: model)
        }.fixedSize()
    }
    private var quotaSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            ViewThatFits(in: .horizontal) {
                HStack { quotaHeading; Spacer(minLength: 8); quotaActions(labels: !compact) }
                HStack { quotaHeading; Spacer(minLength: 8); quotaActions() }
                VStack(alignment: .leading, spacing: 6) {
                    quotaHeading
                    HStack { Spacer(minLength: 0); quotaActions() }
                }
            }
            if let ringStyle {
                QuotaRingSection(model: model, style: ringStyle, compact: compact, accounts: quotaProviders.flatMap(quotaAccounts), quotas: displayedQuotas)
            } else {
                QuotaMasonryLayout(columns: quotaColumns) {
                    ForEach(quotaProviders, id: \.self) { provider in quotaGroup(provider) }
                }
                .onPreferenceChange(CollapsedQuotaMeasurements.self) { values in
                    if values.contains(where: { abs((collapsedQuotaHeights[$0.key] ?? 0) - $0.value) > 0.5 }) || values.count != collapsedQuotaHeights.count { collapsedQuotaHeights = values }
                }
            }
            if displayedQuotaAccounts.isEmpty, let account = candidateQuotaAccounts.first {
                Surface {
                    EmptyState(icon: "eye.slash", title: L("额度类型已全部隐藏"), message: L("选择需要显示的额度类型，即可在这里查看剩余额度。"), actionTitle: L("额度显示"), action: { model.openSettings(.init(provider: account.provider, section: "quota-display")) }, compact: compact)
                }
            } else if displayedQuotaAccounts.isEmpty && onlyFreeQuotaHidden {
                Surface { EmptyState(icon: "eye.slash", title: L("免费账户的额度卡片已隐藏"), message: L("可在高级设置中重新显示免费账户的额度。"), actionTitle: L("高级设置"), action: { model.openSettings(.init(category: "general", section: "advanced")) }, compact: compact) }
            } else if displayedQuotaAccounts.isEmpty {
                let candidates = !model.quotaCardAccounts(usageDashboard.quotas).isEmpty
                Surface { EmptyState(icon: "person.crop.circle", title: L("尚未显示账户"), message: compact && candidates ? L("选择要在面板中查看的账户。") : L("接入账户后，可在这里查看订阅额度与重置时间。"), actionTitle: compact && candidates ? L("选择面板账户") : L("接入账户"), action: { if compact && candidates { model.openSettings(.init(category: "general", section: "panel")) } else { model.openSettings(.init(section: "accounts")) } }, compact: compact) }
            }
            QuotaErrorNotice(model: model)
        }
    }
    private var hostIDs: [String] { model.settings.monitoredHosts.map(\.id) }
    /// Unmigrated windows read the former host + status pair once; missing hosts fall back to everything.
    private var currentServerView: String {
        ServerView.resolve(serverView.isEmpty ? ServerView.migrate(selection: serverSelection, filter: serverFilter, hostIDs: hostIDs) : serverView, hostIDs: hostIDs)
    }
    private var filteredHosts: [Host] {
        let now = Date().timeIntervalSince1970, view = currentServerView
        return model.settings.monitoredHosts.filter { host in ServerView.matches(view, host: host, result: model.hosts.first { $0.id == host.id }, now: now, staleAfter: model.hostStaleAfter) }
    }
    private func serverButton(_ id: String, title: String, count: Int? = nil) -> some View {
        Button { serverView = id } label: {
            HStack(spacing: 5) { Text(title).lineLimit(1); if let count { Text("\(count)").monospacedDigit().foregroundStyle(.secondary) } }
        }
            .buttonStyle(.chip(selected: currentServerView == id, in: serverChips)).help(title).id(id)
            .accessibilityLabel(count.map { title + L("，{0} 台", $0) } ?? title)
    }
    private var serverSelector: some View {
        let now = Date().timeIntervalSince1970, hosts = model.settings.monitoredHosts
        return EdgeFadingScroller(selection: currentServerView) {
            HStack(spacing: 4) {
                serverButton("all", title: L("全部"))
                serverButton("errors", title: L("异常"), count: hosts.filter { host in ServerView.issue(host, model.hosts.first { $0.id == host.id }, now: now, staleAfter: model.hostStaleAfter) }.count)
                serverButton("paused", title: L("已暂停"), count: hosts.filter { !$0.enabled }.count)
                if !hosts.isEmpty { Divider().frame(height: 16).padding(.horizontal, 2) }
                ForEach(hosts) { host in serverButton(host.id, title: host.name.isEmpty ? host.target : host.name) }
            }.motion(.spring, value: currentServerView)
        }.accessibilityLabel(L("服务器筛选"))
            .onChange(of: model.settingsLoaded, initial: true) { _, loaded in if loaded, serverView.isEmpty, !CommandLine.arguments.contains("--render") { serverView = currentServerView } }
            .onChange(of: hostIDs) { _, ids in if !serverView.isEmpty, ServerView.resolve(serverView, hostIDs: ids) != serverView { serverView = "all" } }
    }
    @ViewBuilder private var serverContent: some View {
        serverSelector
        HStack { if compact { Text(L("服务器")).font(AppFont.section) }; Text(currentServerView == "all" ? L("共 {0} 台主机", model.settings.monitoredHosts.count) : L("显示 {0} 台，共 {1} 台", filteredHosts.count, model.settings.monitoredHosts.count)).font(AppFont.secondary).foregroundStyle(.secondary); RefreshIndicator(model: model, key: "hosts"); Spacer()
            if !compact {
                Button(L("刷新所选 {0} 台", filteredHosts.filter(\.enabled).count)) {
                    let targets = filteredHosts.filter(\.enabled).map(\.id)
                    Task { await model.sampleHosts(hostIDs: targets) }
                }.disabled(model.hostRefreshBusy() || !filteredHosts.contains(where: \.enabled))
                    .help(L("刷新当前筛选中已启用的主机")).accessibilityLabel(L("刷新当前筛选中已启用的主机"))
            }
            Button { model.openSettings(.init(category: "servers", section: "add-host")) } label: { Image(systemName: "plus") }.help(L("添加 SSH 主机")).accessibilityLabel(L("添加 SSH 主机")) }
        if model.settings.monitoredHosts.isEmpty {
            EmptyState(icon: "server.rack", title: L("尚未添加服务器"), message: L("通过 SSH 采集日志或监控服务器资源。"), actionTitle: L("添加服务器"),
                       action: { model.openSettings(.init(category: "servers", section: "add-host")) }, compact: compact)
        }
        if !model.settings.monitoredHosts.isEmpty && filteredHosts.isEmpty {
            EmptyState(icon: "line.3.horizontal.decrease.circle", title: L("当前筛选没有匹配的服务器"), actionTitle: L("清除筛选"), action: { serverView = "all" }, compact: compact)
        }
        let trendGap = model.hostTrendGap
        ForEach(filteredHosts) { host in
            ServerHistoryCard(outbound: model.outbound, host: host, result: model.hosts.first(where: { $0.id == host.id }), compact: compact, gap: trendGap, staleAfter: model.hostStaleAfter, onRefresh: { Task { await model.sampleHosts(hostID: host.id) } }, onSettings: { model.openSettings(.init(category: "servers", hostID: host.id)) })
        }
    }
}

/// A server card with its minute history. The history publishes on its own schedule, outside the
/// surface snapshot, so this view observes the service that reads it.
private struct ServerHistoryCard: View {
    @ObservedObject var outbound: OutboundEventService
    var host: Host, result: HostResult?, compact: Bool, gap: Double, staleAfter: Double
    var onRefresh: () -> Void, onSettings: () -> Void
    var body: some View {
        ServerCard(host: host, result: result, trend: HostTrend(minutes: outbound.history[host.id] ?? [], gap: gap), compact: compact, staleAfter: staleAfter, onRefresh: onRefresh, onSettings: onSettings).equatable()
    }
}

extension AppModel {
    func canRefreshPage(_ page: String, compact: Bool) -> Bool {
        guard !installingUpdate else { return false }
        switch page {
        case "servers": return !hostRefreshBusy() && !serverRefreshTargets(compact: compact).isEmpty
        case "sessions": return true
        case "agent": return !busy && !quotaBusy && estimateBusy.isEmpty
        default: return !busy && estimateBusy.isEmpty
        }
    }
    func refreshPage(_ page: String, compact: Bool) {
        guard canRefreshPage(page, compact: compact) else { return }
        switch page {
        case "servers":
            let targets = serverRefreshTargets(compact: compact)
            Task { await sampleHosts(hostIDs: targets) }
        case "sessions": Task { await refreshSessions() }
        case "agent":
            // Both operations reload the dashboard. Finish one read before starting the next.
            Task { await scan(); await refreshQuotas() }
        default: Task { await scan() }
        }
    }
    func signInAgain(_ account: AgentAccount, sourceID: String?) {
        let source = settings.sources.first { $0.id == sourceID && $0.provider == account.provider }
        if let source, !settings.sourceEnabled(source, forQuota: true) {
            openSettings(.init(provider: account.provider, accountKey: account.key, section: "accounts", machineID: source.hostId))
        } else {
            WorkspaceSheets.shared.present(.login(account, source))
        }
    }
}

private struct SurfaceHeader: View {
    @SurfaceModel var model: AppModel
    @Binding var tab: String
    var compact: Bool, activePage: String
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    private var pinTitle: String { model.isPinned ? L("取消固定面板") : L("固定面板") }
    private var refreshEnabled: Bool { model.canRefreshPage(activePage, compact: compact) }
    private func refresh() { model.refreshPage(activePage, compact: compact) }
    var body: some View {
        let _ = interfaceLanguage
        HStack(spacing: DesignTokens.spaceControl) {
            BrandMark().frame(width: DesignTokens.panelHeadIconSize, height: DesignTokens.panelHeadIconSize)
            Spacer(minLength: 0)
            Picker(L("页面"), selection: Binding(get: { activePage }, set: { tab = $0 })) {
                Text(L("总览")).tag("agent"); Text(L("服务器")).tag("servers")
            }.pickerStyle(.segmented).labelsHidden().frame(maxWidth: DesignTokens.panelTabsContainerWidth)
            Spacer(minLength: 0)
            HStack(spacing: 4) {
                Button { model.isPinned.toggle() } label: {
                    Image(systemName: model.isPinned ? "pin.fill" : "pin")
                        .foregroundStyle(model.isPinned ? Palette.accent : Color.primary)
                        .frame(width: DesignTokens.iconButtonSize, height: DesignTokens.iconButtonSize).contentShape(Rectangle())
                }.buttonStyle(.plain).help(pinTitle).accessibilityLabel(pinTitle)
                refreshControl
            }.fixedSize()
        }.padding(.horizontal, compact ? DesignTokens.panelChromeInset : 28).padding(.vertical, compact ? DesignTokens.panelHeadPaddingY : 16)
    }
    private var refreshControl: some View {
        HStack(spacing: 0) {
            Button(action: refresh) {
                Image(systemName: "arrow.clockwise").frame(width: DesignTokens.iconButtonSize, height: DesignTokens.iconButtonSize).contentShape(Rectangle())
            }.buttonStyle(.plain).disabled(!refreshEnabled).help(L("刷新本页")).accessibilityLabel(L("刷新本页"))
            Divider().frame(height: DesignTokens.lineCaption)
            Menu {
                Button(L("刷新本页"), action: refresh).disabled(!refreshEnabled)
                Divider()
                Button(model.refreshLabel("scan")) { Task { await model.scan() } }.disabled(model.busy)
                Button(model.refreshLabel("quotas")) { Task { await model.refreshQuotas() } }.disabled(model.quotaBusy || !model.hasQuotaAccounts)
                Button(model.refreshLabel("prices")) { Task { await model.syncPrices() } }.disabled(model.busy || model.quotaBusy)
                Button(model.refreshLabel("hosts")) {
                    let ids = activePage == "servers" ? model.serverRefreshTargets(compact: compact) : nil
                    Task { await model.sampleHosts(hostIDs: ids) }
                }.disabled(model.hostRefreshBusy() || (activePage == "servers" && model.serverRefreshTargets(compact: compact).isEmpty))
            } label: {
                Image(systemName: "chevron.down").font(AppFont.caption).frame(width: DesignTokens.hitTarget, height: DesignTokens.iconButtonSize).contentShape(Rectangle())
            }.menuStyle(.borderlessButton).menuIndicator(.hidden).tint(.primary).help(L("刷新选项")).accessibilityLabel(L("刷新选项"))
        }.font(AppFont.secondary).background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: DesignTokens.radiusControl))
    }
}

private struct SurfaceFooter: View {
    @SurfaceModel var model: AppModel
    var compact: Bool, activePage: String
    @AppStorage(NativePanelKey.panelWidth.rawValue) private var panelWidth = PanelWidth.standard.rawValue
    @State private var statusDetailsOpen = false
    @State private var hovering = false
    private var narrowPanel: Bool { compact && panelWidth == PanelWidth.compact.rawValue }
    private var syncStatus: String { activePage == "servers" ? model.serverStatusText : model.statusText }
    private var footerStatus: String { syncStatus + L(" · 网络：") + (model.networkBusy ? L("测试中…") : model.networkTest?.label ?? L("连接未测试")) }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage
        VStack(alignment: .leading, spacing: compact ? 3 : 8) {
            Button { statusDetailsOpen.toggle() } label: {
                statusLine(narrowPanel ? syncStatus : footerStatus)
                    .padding(.horizontal, 6).frame(minHeight: DesignTokens.hitTarget)
                    .background(Color.primary.opacity(hovering || statusDetailsOpen ? 0.06 : 0), in: RoundedRectangle(cornerRadius: DesignTokens.radiusControl))
                    .contentShape(Rectangle())
            }.onHover { hovering = $0 }.help(footerStatus + "\n" + L("状态详情")).accessibilityHint(L("状态详情"))
                .popover(isPresented: $statusDetailsOpen, arrowEdge: .bottom) {
                    SurfaceStatusDetails(model: model, close: { statusDetailsOpen = false })
                }
            // The main window keeps global actions in the menu bar and toolbar; only the panel repeats them.
            if compact { HStack(spacing: 8) {
                Spacer(minLength: 0)
                ThemeMenuButton(model: model)
                UpdateMenuButton()
                Button { model.showDetailPage?(activePage) } label: { Image(systemName: "arrow.up.left.and.arrow.down.right").frame(width: DesignTokens.iconButtonSize, height: DesignTokens.iconButtonSize).contentShape(Rectangle()) }.help(L("打开详情")).accessibilityLabel(L("打开详情"))
                Button { model.openSettings(.init(category: "general")) } label: { Image(systemName: "gearshape").frame(width: DesignTokens.iconButtonSize, height: DesignTokens.iconButtonSize).contentShape(Rectangle()) }.help(L("设置")).accessibilityLabel(L("设置")).keyboardShortcut(",")
                Menu {
                    Button(L("面板显示账户…")) { model.openSettings(.init(category: "general", section: "panel")) }; Button(model.isPinned ? L("取消固定面板") : L("固定面板")) { model.isPinned.toggle() }; Divider()
                    Button(model.networkBusy ? L("出站测试中…") : L("测试出站连接")) { Task { await model.testNetwork() } }.disabled(model.networkBusy)
                    Divider()
                    Button(L("退出 Aieyes")) { NSApplication.shared.terminate(nil) }.keyboardShortcut("q")
                } label: { Image(systemName: "ellipsis").frame(width: DesignTokens.iconButtonSize, height: DesignTokens.iconButtonSize).contentShape(Rectangle()) }.menuStyle(.borderlessButton).menuIndicator(.hidden).tint(Color.primary).fixedSize().accessibilityLabel(L("更多操作")).help(L("面板账户、固定、出站测试与退出"))
            } }
            }.buttonStyle(.plain).padding(.horizontal, compact ? DesignTokens.panelChromeInset : 28).padding(.vertical, compact ? DesignTokens.panelFootPaddingY : 10)
    }
    private func statusLine(_ text: String) -> some View {
        HStack(spacing: 6) {
            Circle().fill(model.busy || model.quotaBusy || model.serverBusy ? Palette.accent : !model.actionFailures.isEmpty ? Palette.danger : (activePage == "servers" ? model.hasStaleHosts : model.hasStaleUsage) ? Palette.warn : Palette.ok).frame(width: 7, height: 7)
            Text(text).font(.system(size: compact ? DesignTokens.fontCaption : DesignTokens.fontSecondary)).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
            Spacer(minLength: 0)
            Image(systemName: "chevron.right").font(AppFont.caption).foregroundStyle(.secondary).accessibilityHidden(true)
        }.frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle()).accessibilityElement(children: .combine)
    }
}

private func needsCredentialRepair(_ reason: String) -> Bool {
    reason.range(of: #"(?i)(\b40[13]\b|unauthori[sz]ed|forbidden|invalid[_ -]?(grant|token|api.?key)|credential|sign[ -]?in|log[ -]?in|authenticat|token.{0,16}(expired|revoked)|登录|凭据|凭证|鉴权|认证|授权|令牌|密钥)"#, options: .regularExpression) != nil
}

private struct SurfaceStatusDetails: View {
    @SurfaceModel var model: AppModel
    let close: () -> Void
    @AppStorage("aieyes.language") private var language = "zh-CN"
    // Restored readings may predate the in-memory refresh log. Respect dismissals and don't
    // list the same source/account twice when a retry has also produced an ActionFailure.
    private var failures: [ActionFailure] {
        var rows = model.actionFailures
        for source in model.usageSources {
            if let reason = model.dashboard.sources.first(where: { $0.id == source.id })?.status?.failureReason,
               !rows.contains(where: { ["scan", "rescan"].contains($0.action) && $0.itemID == source.id }) {
                rows.append(ActionFailure(action: "scan", itemID: source.id, name: source.displayName, reason: reason))
            }
        }
        for quota in model.dashboard.quotas where model.quotaAccounts.contains(where: { $0.key == quota.id }) {
            if let reason = quota.queryFailure, !rows.contains(where: { $0.action == "quotas" && $0.itemID == quota.accountId }) {
                rows.append(ActionFailure(action: "quotas", itemID: quota.accountId, name: quota.name, reason: reason))
            }
        }
        for host in model.settings.monitoredHosts where host.enabled {
            guard let result = model.hosts.first(where: { $0.id == host.id }), !rows.contains(where: { $0.action == "hosts" && $0.itemID == host.id }) else { continue }
            let errors = result.sample?.errors.filter { host.metrics.contains($0.key) }.map(\.value).sorted() ?? []
            if let reason = result.error ?? errors.first {
                rows.append(ActionFailure(action: "hosts", itemID: host.id, name: host.name.isEmpty ? host.target : host.name, reason: reason))
            }
        }
        if let error = model.dashboardError, !rows.contains(where: { $0.reason == error }) {
            rows.append(ActionFailure(action: "dashboard", name: L("概览"), reason: error))
        }
        return rows.filter { !$0.dismissed }
    }
    var body: some View {
        let _ = language
        let rows = failures
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(L("状态详情")).font(AppFont.section)
                Spacer()
                Button(L("关闭"), action: close).keyboardShortcut(.cancelAction)
            }
            Text(model.statusText).fixedSize(horizontal: false, vertical: true)
            Text(model.serverStatusText).foregroundStyle(.secondary)
            Divider()
            if !rows.isEmpty {
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        group(L("同步记录"), rows: rows.filter { ["scan", "rescan", "prices", "dashboard"].contains($0.action) })
                        group(L("账户额度"), rows: rows.filter { $0.action == "quotas" })
                        group(L("服务器"), rows: rows.filter { $0.action == "hosts" })
                    }.frame(maxWidth: .infinity, alignment: .leading)
                }.frame(maxHeight: 245)
                Divider()
            }
            HStack {
                Text(L("网络")).font(AppFont.secondary.weight(.medium))
                Spacer()
                Button(model.networkBusy ? L("测试中…") : L("测试")) { Task { await model.testNetwork() } }.disabled(model.networkBusy)
            }
            Text(model.networkTest?.label ?? L("连接未测试")).monospacedDigit()
            if let test = model.networkTest {
                ScrollView { Text(test.detail).font(AppFont.caption).foregroundStyle(.secondary).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading) }.frame(maxHeight: 90)
            }
        }.buttonStyle(.bordered).controlSize(.small).font(AppFont.secondary).padding(DesignTokens.spaceCard).frame(width: 320)
    }
    @ViewBuilder private func group(_ title: String, rows: [ActionFailure]) -> some View {
        if !rows.isEmpty {
            Text(title).font(AppFont.secondary.weight(.semibold))
            ForEach(rows) { row in
                VStack(alignment: .leading, spacing: 5) {
                    Text(row.name).font(AppFont.secondary.weight(.medium)).textSelection(.enabled)
                    ErrorNotice(message: row.reason).font(AppFont.caption).textSelection(.enabled)
                    HStack {
                        if needsCredentialRepair(row.reason) { recovery(row) }
                        Button(L("重试")) { Task { await model.retry(row) } }
                            .disabled(row.action == "hosts" ? model.hostRefreshBusy(row.itemID) : row.action == "quotas" ? model.quotaBusy : model.busy)
                    }
                }.frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }
    @ViewBuilder private func recovery(_ row: ActionFailure) -> some View {
        if row.action == "hosts", let id = row.itemID {
            Button(L("监控设置")) { close(); model.openSettings(.init(category: "servers", hostID: id)) }
        } else if row.action == "quotas", let account = model.quotaAccounts.first(where: { $0.id == row.itemID }) {
            Button(L("重新登录")) {
                close()
                model.signInAgain(account, sourceID: model.dashboard.quotas.first { $0.id == account.key }?.sourceId ?? account.quotaSourceId)
            }
        } else if let source = model.usageSources.first(where: { $0.id == row.itemID }) {
            Button(L("重新登录")) {
                close()
                if let account = model.settings.accounts.first(where: { $0.id == source.accountId && $0.provider == source.provider }) {
                    model.signInAgain(account, sourceID: source.id)
                } else { model.openSettings(.init(provider: source.provider, section: "machines", machineID: source.hostId)) }
            }
        }
    }
}

/// Theme choices (§3.7): following the system stays one choice away instead of being lost to a two-state switch.
struct ThemeMenuButton: View {
    @SurfaceModel var model: AppModel
    @Environment(\.colorScheme) private var colorScheme
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    private var theme: String { model.settings.appearance?.theme ?? "system" }
    private var names: [(String, String)] { [("system", L("跟随系统")), ("light", L("浅色")), ("dark", L("深色"))] }
    var body: some View {
        let _ = interfaceLanguage;
        let label = L("主题：{0}", names.first { $0.0 == theme }?.1 ?? L("跟随系统"))
        Menu {
            Picker(L("主题"), selection: Binding(get: { theme }, set: { value in Task { await model.setTheme(value) } })) {
                ForEach(names, id: \.0) { Text($0.1).tag($0.0) }
            }.pickerStyle(.inline).labelsHidden()
        } label: {
            Image(systemName: theme == "system" ? "circle.lefthalf.filled" : colorScheme == .dark ? "moon" : "sun.max")
                .frame(width: DesignTokens.iconButtonSize, height: DesignTokens.iconButtonSize).contentShape(Rectangle())
        }.menuStyle(.borderlessButton).menuIndicator(.hidden).tint(Color.primary).fixedSize()
            .help(label).accessibilityLabel(label)
            .disabled(!model.settingsLoaded || model.settingsSaving)
    }
}

struct TokenBreakdown: View {
    var tokens: Tokens
    var inline = false
    private var values: [(String, String)] { [(L("普通输入"), Format.compact(tokens.input)), (L("输出"), Format.compact(tokens.output)), (L("缓存读取"), Format.compact(tokens.cacheRead)), (L("缓存写入"), Format.compact(tokens.cacheWrite)), (L("读取命中率"), Format.percent(tokens.cacheRate.map { $0 * 100 }))] }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        if inline {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 110), alignment: .leading)], alignment: .leading, spacing: 10) {
                ForEach(values, id: \.0) { label, value in VStack(alignment: .leading, spacing: 4) { Text(label).font(AppFont.secondary).foregroundStyle(.secondary); Text(value).font(AppFont.section).monospacedDigit().textSelection(.enabled) } }
            }
        } else {
            VStack(spacing: 6) { ForEach(values, id: \.0) { label, value in HStack { Text(label).foregroundStyle(.secondary); Spacer(); Text(value).monospacedDigit().textSelection(.enabled) }.font(AppFont.secondary) } }
        }
    }
}
struct CacheSummaryCard: View {
    var tokens: Tokens
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 120), alignment: .leading)], alignment: .leading, spacing: 12) {
            ForEach([(L("普通输入"), Format.compact(tokens.input)), (L("输出"), Format.compact(tokens.output)), (L("缓存读取"), Format.compact(tokens.cacheRead)), (L("缓存写入"), Format.compact(tokens.cacheWrite)), (L("读取命中率"), Format.percent(tokens.cacheRate.map { $0 * 100 }))], id: \.0) { label, value in
                VStack(alignment: .leading, spacing: 6) { Text(label).font(AppFont.secondary).foregroundStyle(.secondary); Text(value).font(AppFont.section).monospacedDigit().textSelection(.enabled) }
            }
        }.padding(DesignTokens.statPadding).modifier(NeutralCard()).help(L("读取命中率 = 缓存读取 ÷（普通输入 + 缓存读取 + 缓存写入）"))
    }
}

struct StatCard: View {
    var title: String, value: String, detail: String, icon: String, accent: Color
    var pricingIncomplete = false
    var onPricing: () -> Void = {}
    var change: PeriodChange? = nil
    var series: [Double] = []
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 6) {
                Text(title).font(.system(size: DesignTokens.fontSecondary, weight: DesignTokens.weightMedium)).foregroundStyle(.secondary)
                if pricingIncomplete {
                    PricingWarning(action: onPricing)
                }
                Spacer(); Image(systemName: icon).font(AppFont.secondary).foregroundStyle(accent) }
            Text(value).numericTransition(value: value).font(.system(size: DesignTokens.fontNumber, weight: DesignTokens.weightStrong, design: .default)).monospacedDigit().lineLimit(1).minimumScaleFactor(0.9)
            if !detail.isEmpty { Text(detail).font(AppFont.secondary).foregroundStyle(.secondary).lineLimit(1) }
            if change != nil || series.count >= 2 {
                HStack(spacing: 10) {
                    if let change {
                        (Text(change.text).foregroundStyle(change.direction == .up ? Palette.accent : .secondary) + Text(change.note.isEmpty ? "" : " · " + change.note).foregroundStyle(.secondary))
                            .font(AppFont.secondary).monospacedDigit().lineLimit(2).help(change.title)
                    }
                    Spacer(minLength: 0)
                    if series.count >= 2 { Sparkline(values: series).stroke(Palette.accent, style: StrokeStyle(lineWidth: 1.5, lineJoin: .round)).frame(width: 120, height: 24).accessibilityLabel(L("所选日期每日走势")) }
                }
            }
        }.padding(DesignTokens.statPadding).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .modifier(NeutralCard())
    }
}
/// A minimal daily trend line for one KPI; zero is the floor so flat usage stays low.
struct Sparkline: Shape {
    var values: [Double]
    func path(in rect: CGRect) -> Path {
        var path = Path()
        guard values.count >= 2, let maximum = values.max() else { return path }
        let minimum = min(0, values.min() ?? 0), span = maximum - minimum == 0 ? 1 : maximum - minimum
        for (index, value) in values.enumerated() {
            let point = CGPoint(x: rect.minX + rect.width * CGFloat(index) / CGFloat(values.count - 1), y: rect.maxY - 1 - (rect.height - 2) * CGFloat((value - minimum) / span))
            if index == 0 { path.move(to: point) } else { path.addLine(to: point) }
        }
        return path
    }
}

/// Immutable inputs shared by the plot and daily list; pointer movement never regroups data.
private final class UsageChartData {
    let days: [Aggregate], rows: [DayModel], models: [String], dates: [String], axisDates: [String]
    let grouped: [String: [DayModel]]
    let modelsByTokens: [String], modelsByCost: [String]
    private static let cache: NSCache<NSString, UsageChartData> = { let value = NSCache<NSString, UsageChartData>(); value.countLimit = 8; value.totalCostLimit = 8 * 1024 * 1024; return value }()
    static func get(days: [Aggregate], rows: [DayModel]) -> UsageChartData {
        var hash = Hasher()
        for day in days { hash.combine(day.key); hash.combine(day.total); hash.combine(day.cost) }
        for row in rows { hash.combine(row.day); hash.combine(row.model); hash.combine(row.usage.total); hash.combine(row.usage.cost) }
        let key = String(hash.finalize()) as NSString
        if let known = cache.object(forKey: key), known.days == days && known.rows == rows { return known }
        let value = UsageChartData(days: days, rows: rows)
        cache.setObject(value, forKey: key, cost: max(1, rows.count * 256 + days.count * 128)); return value
    }
    private init(days: [Aggregate], rows: [DayModel]) {
        self.days = days; self.rows = rows
        let usageRows = rows.filter { $0.usage.total > 0 }
        models = Array(Set(usageRows.map(\.model))).sorted(); dates = days.map(\.key)
        axisDates = days.enumerated().filter { $0.offset % max(1, days.count / 7) == 0 }.map { $0.element.key }
        grouped = Dictionary(grouping: usageRows, by: \.day)
        var tokens: [String: Double] = [:], costs: [String: Double] = [:]
        for row in rows {
            tokens[row.model, default: 0] += row.usage.total
            costs[row.model, default: 0] += row.usage.cost
        }
        modelsByTokens = models.sorted { (-tokens[$0, default: 0], $0) < (-tokens[$1, default: 0], $1) }
        modelsByCost = models.sorted { (-costs[$0, default: 0], $0) < (-costs[$1, default: 0], $1) }
    }
}
struct UsageChart: View, Equatable {
    @AppStorage("appearance.chartPalette") private var chartPalette = "classic"
    @AppStorage("appearance.chartContrast") private var chartContrast = "high"
    var days: [Aggregate], rows: [DayModel], cost: Bool
    var modelNames: [String: String] = [:]
    @State private var selected: String?
    @State private var detailSheet: HeatmapSheetItem?
    @State private var hidden = Set<String>()
    @AppStorage("analysis.moreModelsExpanded") private var legendExpanded = false
    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.days == rhs.days && lhs.rows == rhs.rows && lhs.cost == rhs.cost && lhs.modelNames == rhs.modelNames
    }
    private let data: UsageChartData
    private var models: [String] { data.models }
    init(days: [Aggregate], rows: [DayModel], cost: Bool, modelNames: [String: String] = [:]) {
        self.days = days; self.rows = rows; self.cost = cost; self.modelNames = modelNames
        data = UsageChartData.get(days: days, rows: rows)
    }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage
        VStack(alignment: .leading, spacing: 8) {
            // A new day range is a different chart: the old one fades out while the new one fades in.
            // Inside one range, refreshed and filtered values ease the bars in place.
            ZStack { usageChart.id(data.dates).transition(.opacity) }.motion(.standard, value: data.dates)
            selectedReading
            modelLegend
        }
        .sheet(item: $detailSheet) { item in
            HeatmapDayDetailSheet(
                days: days, initialIndex: item.index, groupedModels: data.grouped,
                initialCost: cost, modelNames: modelNames, onDismiss: { detailSheet = nil }
            )
        }
    }
    private var visibleRows: [DayModel] { rows.filter { $0.usage.total > 0 && !hidden.contains($0.model) } }
    private var modelColors: [Color] { models.map { Palette.model($0, preset: chartPalette, contrast: chartContrast) } }
    private var usageChart: some View {
        Chart {
            ForEach(visibleRows) { row in usageBar(row) }
            if let selected {
                RuleMark(x: .value(L("所选日期"), selected))
                    .foregroundStyle(Palette.accent)
                    .lineStyle(StrokeStyle(lineWidth: 1, dash: [3]))
            }
        }
        .chartForegroundStyleScale(domain: models, range: modelColors)
        .chartXScale(domain: data.dates)
        .chartLegend(.hidden)
        .chartXAxis { dateAxis }
        .chartYAxis { usageAxis }
        .chartOverlay { proxy in hoverOverlay(proxy) }
        .frame(height: DesignTokens.chartHeight)
        // Switching metric or hiding a model eases the bars and axis instead of snapping.
        .motion(.slow, value: cost)
        .motion(.slow, value: hidden)
        .motion(.slow, value: rows)
        .focusable()
        .focusEffectDisabled()
        .onKeyPress(.return) { openDay(selected) ? .handled : .ignored }
        .onKeyPress(.leftArrow) { move(-1); return .handled }
        .onKeyPress(.rightArrow) { move(1); return .handled }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(L("每日用量"))
        .accessibilityValue(readingText ?? "")
        .accessibilityHint(L("方向键选择日期，回车查看当天详情"))
    }
    private func usageBar(_ row: DayModel) -> some ChartContent {
        let amount = cost ? row.usage.cost : row.usage.total
        let reading = cost ? Format.money(amount) + " USD" : Format.compact(amount) + " Token"
        return BarMark(x: .value(L("日期"), row.day), y: .value(cost ? "USD" : "Token", amount))
            .foregroundStyle(by: .value(L("模型"), row.model))
            .accessibilityLabel(Text(modelNames[row.model] ?? row.model))
            .accessibilityValue(Text(row.day + " · " + reading))
    }
    private var dateAxis: some AxisContent {
        AxisMarks(values: data.axisDates) { value in
            AxisValueLabel {
                if let label = value.as(String.self) { Text(String(label.suffix(5))).font(AppFont.secondary) }
            }
        }
    }
    private var usageAxis: some AxisContent {
        AxisMarks(position: .leading, values: .automatic(desiredCount: 3)) { value in
            AxisGridLine().foregroundStyle(.primary.opacity(DesignTokens.chartGridOpacity))
            AxisValueLabel {
                if let amount = value.as(Double.self) { Text(cost ? Format.money(amount) : Format.compact(amount)).font(AppFont.secondary) }
            }
        }
    }
    @discardableResult
    private func openDay(_ key: String?) -> Bool {
        guard let key, let index = data.dates.firstIndex(of: key) else { return false }
        selected = key
        detailSheet = HeatmapSheetItem(index: index)
        return true
    }
    private func hoverOverlay(_ proxy: ChartProxy) -> some View {
        GeometryReader { geometry in
            Color.clear.contentShape(Rectangle()).onTapGesture { point in
                guard let frame = proxy.plotFrame, geometry[frame].contains(point) else { return }
                openDay(proxy.value(atX: point.x - geometry[frame].minX, as: String.self))
            }.onContinuousHover { phase in
                if case .active(let point) = phase, let frame = proxy.plotFrame {
                    let next = proxy.value(atX: point.x - geometry[frame].minX, as: String.self)
                    if selected != next { selected = next }
                }
            }
        }
    }
    private var readingText: String? {
        let filtered = models.contains { hidden.contains($0) }
        if filtered && models.allSatisfy(hidden.contains) { return L("未选择模型") }
        guard let day = days.first(where: { $0.key == selected }) else { return nil }
        if !filtered { return day.key + " · " + (cost ? String(format: "%.2f USD", day.cost) : Format.compact(day.total) + " Token") }
        var total = 0.0, amount = 0.0, read = 0.0, input = 0.0
        for row in data.grouped[day.key] ?? [] where !hidden.contains(row.model) {
            total += row.usage.total
            amount += row.usage.cost
            read += row.usage.tokens.cacheRead
            input += row.usage.tokens.allInput
        }
        return day.key + " · " + L("可见模型") + " · " + L("{0} Token · {1} USD · 读取命中率 {2}", Format.compact(total), String(format: "%.2f", amount), Format.percent(input > 0 ? 100 * read / input : nil))
    }
    private var selectedReading: some View {
        Group {
            if let readingText { Text(readingText).font(AppFont.secondary).monospacedDigit().textSelection(.enabled) }
        }.frame(height: DesignTokens.chartReadingHeight, alignment: .leading)
    }
    private var modelLegend: some View {
        let ranked = cost ? data.modelsByCost : data.modelsByTokens
        return VStack(alignment: .leading, spacing: 6) {
            FlowLayout { ForEach(Array(ranked.prefix(5)), id: \.self) { name in legendButton(name) } }
            if ranked.count > 5 {
                DisclosureGroup(L("其他模型（{0}）", ranked.count - 5), isExpanded: $legendExpanded) {
                    FlowLayout { ForEach(Array(ranked.dropFirst(5)), id: \.self) { name in legendButton(name) } }
                }
            }
        }.font(AppFont.secondary).accessibilityElement(children: .contain).accessibilityLabel(L("模型图例"))
    }
    private func legendButton(_ name: String) -> some View {
        UsageModelLegendButton(name: name, title: modelNames[name] ?? name,
                              color: Palette.model(name, preset: chartPalette, contrast: chartContrast), hidden: $hidden)
    }
    private func move(_ offset: Int) { guard !days.isEmpty else { return }; let index = selected.flatMap { key in days.firstIndex { $0.key == key } } ?? 0; selected = days[min(days.count - 1, max(0, index + offset))].key
        if let readingText { AccessibilityNotification.Announcement(readingText).post() }
    }
}

/// Each retained ForEach item observes the live selection instead of capturing a rendered value.
private struct UsageModelLegendButton: View {
    let name: String, title: String, color: Color
    @Binding var hidden: Set<String>
    var body: some View {
        let isHidden = hidden.contains(name)
        return Button {
            if hidden.contains(name) { hidden.remove(name) } else { hidden.insert(name) }
        } label: {
            HStack(spacing: 6) {
                Circle().fill(color)
                    .frame(width: DesignTokens.chartLegendDot, height: DesignTokens.chartLegendDot)
                Text(title)
            }.font(AppFont.secondary).opacity(isHidden ? 0.4 : 1).contentShape(Rectangle())
        }.buttonStyle(.plain).help(title).motion(.fast, value: isHidden)
            // Hidden models read as an unselected toggle; the action names what a press does.
            .accessibilityLabel((isHidden ? L("显示模型 ") : L("隐藏模型 ")) + title)
            .accessibilityAddTraits(isHidden ? [] : .isSelected)
    }
}

struct DailyUsage: View, Equatable {
    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.days == rhs.days && lhs.rows == rhs.rows && lhs.compact == rhs.compact && lhs.cost == rhs.cost && lhs.modelNames == rhs.modelNames
    }
    var days: [Aggregate], rows: [DayModel], compact: Bool
    var cost = false
    var modelNames: [String: String] = [:]
    private let data: UsageChartData
    init(days: [Aggregate], rows: [DayModel], compact: Bool, cost: Bool = false, modelNames: [String: String] = [:]) {
        self.days = days; self.rows = rows; self.compact = compact; self.cost = cost; self.modelNames = modelNames
        data = UsageChartData.get(days: days, rows: rows)
    }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        let grouped = data.grouped
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 10) {
                ForEach(days.reversed()) { day in DailyUsageDay(day: day, rows: grouped[day.key] ?? [], cost: cost, modelNames: modelNames) }
            }
        }.frame(height: min(400, CGFloat(days.count) * 38 + 10))
    }
}
private struct DailyUsageDay: View {
    let day: Aggregate, rows: [DayModel], cost: Bool
    let modelNames: [String: String]
    @State private var expanded = false
    private func exact(_ usage: Aggregate) -> String { String(format: "%.0f Token", usage.total) + " · " + (usage.costAvailable ? String(format: "%.6f USD", usage.cost) : L("API 等价成本 —")) + L(" · 读取命中率 ") + Format.percent(usage.tokens.cacheRate.map { $0 * 100 }) }
    private func display(_ usage: Aggregate) -> String { Format.compact(usage.total) + " Token · " + (usage.costAvailable ? String(format: "%.6f USD", usage.cost) : L("API 等价成本 —")) + L(" · 读取命中率 ") + Format.percent(usage.tokens.cacheRate.map { $0 * 100 }) }
    private func modelRow(_ row: DayModel, day: String) -> some View {
        let value = exact(row.usage)
        let label = day + " · " + (modelNames[row.model] ?? row.model) + " · " + value
        return VStack(alignment: .leading, spacing: 4) {
            Text(modelNames[row.model] ?? row.model).fontWeight(.medium).textSelection(.enabled)
            Text(display(row.usage)).help(value).monospacedDigit().textSelection(.enabled)
        }.font(AppFont.secondary).frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 5)
            .accessibilityElement(children: .combine).accessibilityLabel(label)
            .contextMenu { Button(L("复制模型与精确数值")) {
                Pasteboard.copy(day + "\t" + (modelNames[row.model] ?? row.model) + "\t" + value)
            } }
    }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        DisclosureGroup(isExpanded: $expanded) {
            if expanded {
                Text(display(day)).help(exact(day)).font(AppFont.secondary).monospacedDigit().textSelection(.enabled)
                ForEach(rows.filter { $0.usage.total > 0 }) { row in modelRow(row, day: day.key) }
                if day.total == 0 { Text(L("当日用量为零")).font(AppFont.secondary).foregroundStyle(.secondary) }
            }
        } label: { HStack { Text(day.key); Spacer(); Text(cost ? (day.costAvailable ? Format.money(day.cost) + " USD" : "—") : Format.compact(day.total) + " Token").monospacedDigit() }.font(AppFont.secondary) }
    }
}
private struct YearlyHeatmaps: View {
    let days: [Aggregate], cost: Bool
    var dayModels: [DayModel] = []
    var modelNames: [String: String] = [:]
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        let grouped = Dictionary(grouping: days) { String($0.key.prefix(4)) }
        let groupedModels = Dictionary(grouping: dayModels) { String($0.day.prefix(4)) }
        let years = grouped.keys.sorted(by: >)
        LazyVStack(alignment: .leading, spacing: 12) {
            ForEach(years, id: \.self) { year in YearHeatmap(year: year, days: grouped[year] ?? [], cost: cost, dayModels: groupedModels[year] ?? [], modelNames: modelNames, initiallyExpanded: year == years.first) }
        }
    }
}
private struct YearHeatmap: View {
    let year: String, days: [Aggregate], cost: Bool
    var dayModels: [DayModel] = []
    var modelNames: [String: String] = [:]
    @State private var expanded: Bool
    init(year: String, days: [Aggregate], cost: Bool, dayModels: [DayModel] = [], modelNames: [String: String] = [:], initiallyExpanded: Bool) { self.year = year; self.days = days; self.cost = cost; self.dayModels = dayModels; self.modelNames = modelNames; _expanded = State(initialValue: initiallyExpanded) }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage; DisclosureGroup(year, isExpanded: $expanded) { if expanded { Heatmap(days: days, cost: cost, dayModels: dayModels, modelNames: modelNames).equatable() } } }
}

struct ModelChart: View, Equatable {
    @State private var showRanks = false
    init(models: [Aggregate], cost: Bool, modelNames: [String: String] = [:], showRanks: Bool = false) {
        self.models = models
        self.cost = cost
        self.modelNames = modelNames
        _showRanks = State(initialValue: showRanks)
    }
    @AppStorage("appearance.chartPalette") private var chartPalette = "classic"
    @AppStorage("appearance.chartContrast") private var chartContrast = "high"
    var models: [Aggregate], cost: Bool
    var modelNames: [String: String] = [:]
    @State private var showAll = false
    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.models == rhs.models && lhs.cost == rhs.cost && lhs.modelNames == rhs.modelNames
    }
    private var ranked: [Aggregate] { models.filter { $0.total > 0 }.sorted { value($0) == value($1) ? $0.key < $1.key : value($0) > value($1) } }
    private func value(_ item: Aggregate) -> Double { cost ? item.cost : item.total }
    private var total: Double { models.reduce(0) { $0 + value($1) } }
    private var slices: [Aggregate] {
        let remainder = Array(ranked.dropFirst(5))
        guard !remainder.isEmpty else { return ranked }
        return Array(ranked.prefix(5)) + [Aggregate(key: L("其他"), total: remainder.reduce(0) { $0 + $1.total }, cost: remainder.reduce(0) { $0 + $1.cost })]
    }
    /// Ring models keep the trend chart's colors; the "其他" slice and the models folded into it share its neutral.
    private func color(_ key: String, ring: Set<String>) -> Color { ring.contains(key) ? Palette.model(key, preset: chartPalette, contrast: chartContrast) : Palette.otherModels }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        let ringKeys = Set(ranked.prefix(5).map(\.key))
        VStack(alignment: .leading, spacing: 10) {
          Picker(L("模型分布"), selection: $showRanks) {
              Text(L("构成")).tag(false)
              Text(L("排名条")).tag(true)
          }.pickerStyle(.segmented).labelsHidden().frame(maxWidth: 240).controlSize(.large)
          HStack(alignment: .top, spacing: 16) {
            if !showRanks {
            Chart(slices) { item in SectorMark(angle: .value(cost ? "USD" : "Token", value(item)), innerRadius: .ratio(DesignTokens.modelChartInnerRatio), angularInset: DesignTokens.modelChartAngularInset).foregroundStyle(color(item.key, ring: ringKeys)).cornerRadius(DesignTokens.modelChartCorner).accessibilityLabel(Text(modelNames[item.key] ?? item.key)) }.frame(width: DesignTokens.modelChartSize, height: DesignTokens.modelChartHeight)
                .motion(.slow, value: cost)
                .motion(.slow, value: models)
                .chartBackground { _ in VStack { Text("\(ranked.count)").font(.system(size: DesignTokens.fontPanelOverview, weight: DesignTokens.weightStrong)).monospacedDigit().numericTransition(value: ranked.count); Text(L("模型")).font(AppFont.secondary) } }.accessibilityLabel(L("前五模型与其他；完整数值见列表"))
            }
            VStack(alignment: .leading, spacing: showRanks ? 6 : 5) {
                let peak = ranked.first.map(value) ?? 0
                ForEach(showAll ? ranked : Array(ranked.prefix(5))) { item in
                    // Models past the top five appear in the ring as its "其他" slice.
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Circle().fill(color(item.key, ring: ringKeys)).frame(width: DesignTokens.chartLegendDot, height: DesignTokens.chartLegendDot)
                            .alignmentGuide(.firstTextBaseline) { d in d[VerticalAlignment.center] + DesignTokens.fontSecondary * 0.35 }
                        let label = Text(modelNames[item.key] ?? item.key).font(AppFont.secondary).textSelection(.enabled).help(modelNames[item.key] ?? item.key)
                        let amount = Text((cost ? Format.money(item.cost) + " USD" : Format.compact(item.total) + " Token") + " · " + Format.percent(total > 0 ? value(item) / total * 100 : 0)).font(AppFont.secondary.weight(.medium)).monospacedDigit().foregroundStyle(.primary)
                        ViewThatFits(in: .horizontal) {
                            HStack { label; Spacer(minLength: 8); amount }
                            VStack(alignment: .leading, spacing: 1) { label; amount }
                        }
                    }
                        .contextMenu { Button(L("复制模型与精确数值")) { Pasteboard.copy((modelNames[item.key] ?? item.key) + "\t" + String(item.total) + " Token\t" + String(item.cost) + " USD") } }
                    if showRanks {
                        ReadingBar(value: peak > 0 ? max(0, value(item) / peak) : 0, tint: color(item.key, ring: ringKeys)).padding(.bottom,3)
                    }
                }
                if ranked.count > 5 { Button(showAll ? L("收起其他模型") : L("展开其他 {0} 个模型" , ranked.count - 5)) { showAll.toggle() }.font(AppFont.secondary) }
            }.frame(maxWidth: .infinity, alignment: .leading)
          }
        }
    }
}

@MainActor final class HeatmapLayout {
    static let levelOpacities: [Double] = [0, 0.26, 0.48, 0.72, 0.95]
    let days: [Aggregate], cost: Bool, leading: Int, maximum: Double, labels: [String: String]
    let levels: [Int], activeCount: Int, longestStreak: Int, peakIndex: Int?, todayKey: String
    var monthStarts: [Int] {
        let starts = days.indices.filter { $0 == 0 || days[$0].key.hasSuffix("-01") }
        return starts.enumerated().compactMap { offset, index in
            offset + 1 == starts.count || (starts[offset + 1] + leading) / 7 - (index + leading) / 7 >= 3 ? index : nil
        }
    }
    static func level(for value: Double, maximum: Double) -> Int {
        guard value > 0, maximum > 0 else { return 0 }
        let ratio = sqrt(value / maximum)
        if ratio < 0.25 { return 1 }
        if ratio < 0.50 { return 2 }
        if ratio < 0.75 { return 3 }
        return 4
    }
    static func cellColor(level: Int) -> Color {
        level == 0 ? Color.primary.opacity(DesignTokens.heatEmptyOpacity) : Palette.accent.opacity(levelOpacities[min(4, max(1, level))])
    }
    private static let cache: NSCache<NSString, HeatmapLayout> = { let value = NSCache<NSString, HeatmapLayout>(); value.totalCostLimit = 4 * 1024 * 1024; value.countLimit = 12; return value }()
    static func get(days: [Aggregate], cost: Bool) -> HeatmapLayout {
        var hash = Hasher(); hash.combine(cost); hash.combine(TimeZone.current.identifier); hash.combine(Locale.current.identifier)
        for day in days { hash.combine(day.key); hash.combine(day.total); hash.combine(day.cost); hash.combine(day.tokens.input); hash.combine(day.tokens.output); hash.combine(day.tokens.cacheRead); hash.combine(day.tokens.cacheWrite) }
        let key = String(hash.finalize()) as NSString
        if let known = cache.object(forKey: key), known.days == days && known.cost == cost { return known }
        let value = HeatmapLayout(days: days, cost: cost)
        cache.setObject(value, forKey: key, cost: max(1, days.count * 256)); return value
    }
    private init(days: [Aggregate], cost: Bool) {
        self.days = days; self.cost = cost
        var calendar = Calendar(identifier: .gregorian); calendar.timeZone = TimeZone(secondsFromGMT: 0)!
        let parts = days.first?.key.split(separator: "-").compactMap { Int($0) } ?? []
        let date = parts.count == 3 ? calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2], hour: 12)) : nil
        leading = date.map { (calendar.component(.weekday, from: $0) + 5) % 7 } ?? 0
        let maxVal = max(1, days.map { cost ? $0.cost : $0.total }.max() ?? 1)
        maximum = maxVal
        labels = Dictionary(days.map { ($0.key, $0.key + " · " + (cost ? String(format: "%.6f USD", $0.cost) : Format.compact($0.total) + " Token")) }, uniquingKeysWith: { _, new in new })
        let localCal = Calendar(identifier: .gregorian)
        let nowParts = localCal.dateComponents([.year, .month, .day], from: Date())
        todayKey = String(format: "%04d-%02d-%02d", nowParts.year ?? 0, nowParts.month ?? 0, nowParts.day ?? 0)
        var computedLevels: [Int] = []
        computedLevels.reserveCapacity(days.count)
        var active = 0, streak = 0, longest = 0, bestIdx: Int? = nil, bestVal = 0.0
        for (i, day) in days.enumerated() {
            let val = cost ? day.cost : day.total
            computedLevels.append(Self.level(for: val, maximum: maxVal))
            if day.total > 0 { active += 1; streak += 1; if streak > longest { longest = streak } } else { streak = 0 }
            if val > bestVal { bestVal = val; bestIdx = i }
        }
        levels = computedLevels; activeCount = active; longestStreak = longest; peakIndex = bestIdx
    }
}
private struct HeatmapSheetItem: Identifiable {
    let id = UUID()
    let index: Int
}
struct Heatmap: View, Equatable {
    var days: [Aggregate], cost: Bool
    var dayModels: [DayModel] = []
    var modelNames: [String: String] = [:]
    static func == (lhs: Self, rhs: Self) -> Bool { lhs.days == rhs.days && lhs.cost == rhs.cost && lhs.dayModels == rhs.dayModels && lhs.modelNames == rhs.modelNames }
    @State private var selected = 0
    @Environment(\.selectedHeatDays) private var selectedDays
    @Environment(\.showHeatRange) private var showRange
    @GestureState private var draggingRange = false
    @State private var hoveredIndex: Int? = nil
    @State private var keyboardActive = false
    @State private var detailSheet: HeatmapSheetItem? = nil
    @Environment(\.colorScheme) private var colorScheme
    @AppStorage("appearance.chartPalette") private var chartPalette = "classic"
    @AppStorage("appearance.chartContrast") private var chartContrast = "high"
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    private var layout: HeatmapLayout { HeatmapLayout.get(days: days, cost: cost) }
    private var groupedModels: [String: [DayModel]] {
        Dictionary(grouping: dayModels.filter { $0.usage.total > 0 }, by: \.day)
    }
    private func label(_ day: Aggregate) -> String { layout.labels[day.key] ?? day.key }
    private func modelsForDay(_ key: String, byCost: Bool) -> [DayModel] {
        (groupedModels[key] ?? []).sorted {
            let lhs = byCost ? $0.usage.cost : $0.usage.total
            let rhs = byCost ? $1.usage.cost : $1.usage.total
            return lhs == rhs ? $0.model < $1.model : lhs > rhs
        }
    }
    private func hitTest(point: CGPoint, columns: Int, size: CGFloat, step: CGFloat, leading: Int) -> Int? {
        let gridX = point.x - 19
        let gridY = point.y - 21
        guard gridX >= 0, gridY >= 0 else { return nil }
        let col = Int(gridX / step), row = Int(gridY / step)
        guard col >= 0, col < columns, row >= 0, row < 7 else { return nil }
        let inCellX = gridX - CGFloat(col) * step
        let inCellY = gridY - CGFloat(row) * step
        guard inCellX <= size + DesignTokens.heatCellGap * 0.5, inCellY <= size + DesignTokens.heatCellGap * 0.5 else { return nil }
        let idx = col * 7 + row - leading
        return days.indices.contains(idx) ? idx : nil
    }
    private func cellCenter(index: Int, size: CGFloat, step: CGFloat, leading: Int) -> CGPoint {
        let col = (index + leading) / 7, row = (index + leading) % 7
        return CGPoint(x: 19 + CGFloat(col) * step + size / 2, y: 21 + CGFloat(row) * step + size / 2)
    }
    var body: some View {
        let _ = interfaceLanguage
        let cached = layout
        let leading = cached.leading
        let partColors = Palette.tokenPartColors(preset: chartPalette, contrast: chartContrast)
        let activeIdx = draggingRange ? nil : hoveredIndex ?? (keyboardActive && days.indices.contains(selected) ? selected : nil)
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 14) {
                HStack(spacing: 4) {
                    Text(L("活跃天数")).foregroundStyle(.secondary)
                    Text("\(cached.activeCount)").fontWeight(.semibold).monospacedDigit()
                    Text("/\(days.count)").font(.system(size: DesignTokens.fontCaption)).foregroundStyle(.tertiary).monospacedDigit()
                }
                if cached.longestStreak > 1 {
                    HStack(spacing: 4) {
                        Text(L("最长连续")).foregroundStyle(.secondary)
                        Text(L("{0} 天", cached.longestStreak)).fontWeight(.semibold).monospacedDigit()
                    }
                }
                if let peakIdx = cached.peakIndex, days.indices.contains(peakIdx) {
                    let peak = days[peakIdx]
                    let peakText = cost ? (peak.costAvailable ? Format.money(peak.cost) : "—") : Format.compact(peak.total) + " Token"
                    Button {
                        selected = peakIdx
                        detailSheet = HeatmapSheetItem(index: peakIdx)
                    } label: {
                        HStack(spacing: 5) {
                            RoundedRectangle(cornerRadius: DesignTokens.heatCellRadius)
                                .fill(HeatmapLayout.cellColor(level: cached.levels[peakIdx]))
                                .frame(width: 8, height: 8)
                            Text(L("单日峰值")).foregroundStyle(.secondary)
                            Text(peakText).fontWeight(.semibold).monospacedDigit()
                            Text(String(peak.key.dropFirst(5))).foregroundStyle(.tertiary).monospacedDigit()
                        }
                        .font(.system(size: DesignTokens.fontCaption))
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: DesignTokens.radiusControl))
                        .overlay(RoundedRectangle(cornerRadius: DesignTokens.radiusControl).strokeBorder(Color.primary.opacity(0.08), lineWidth: 1))
                    }
                    .buttonStyle(.plain)
                    .focusEffectDisabled()
                }
                Spacer(minLength: 0)
            }
            .font(AppFont.secondary)

            GeometryReader { proxy in
                let columns = max(1, (days.count + leading + 6) / 7)
                let size = max(DesignTokens.heatCellMin, min(DesignTokens.heatCellMax, (proxy.size.width - 22) / CGFloat(columns) - DesignTokens.heatCellGap))
                let step = size + DesignTokens.heatCellGap
                let gridHeight = CGFloat(7) * size + CGFloat(6) * DesignTokens.heatCellGap
                ZStack(alignment: .topLeading) {
                    VStack(alignment: .leading, spacing: 6) {
                        ZStack(alignment: .topLeading) {
                            ForEach(cached.monthStarts, id: \.self) { index in
                                Text(AieyesLocale.month(Int(days[index].key.dropFirst(5).prefix(2)) ?? 1))
                                    .font(.system(size: DesignTokens.fontHint))
                                    .foregroundStyle(.secondary)
                                    .offset(x: 19 + CGFloat((index + leading) / 7) * step)
                            }
                        }.frame(height: 15).accessibilityHidden(true)

                        HStack(alignment: .top, spacing: 3) {
                            VStack(spacing: DesignTokens.heatCellGap) {
                                ForEach(0..<7, id: \.self) { row in
                                    Text(row.isMultiple(of: 2) ? AieyesLocale.weekday(row) : "")
                                        .font(.system(size: DesignTokens.fontHint))
                                        .foregroundStyle(.secondary)
                                        .frame(width: 16, height: size)
                                }
                            }.accessibilityHidden(true)

                            Canvas { context, _ in
                                let radius = DesignTokens.heatCellRadius
                                let emptyBorder = Color.primary.opacity(0.08)
                                let todayBorder = Color.primary.opacity(0.55)
                                for index in days.indices {
                                    let col = (index + leading) / 7, row = (index + leading) % 7
                                    let rect = CGRect(x: CGFloat(col) * step, y: CGFloat(row) * step, width: size, height: size)
                                    let path = Path(roundedRect: rect, cornerRadius: radius)
                                    let level = cached.levels[index]
                                    context.fill(path, with: .color(HeatmapLayout.cellColor(level: level)))
                                    if level == 0 {
                                        context.stroke(path, with: .color(emptyBorder), lineWidth: 0.75)
                                    }
                                    if selectedDays.wrappedValue?.contains(days[index].key) == true {
                                        context.stroke(path, with: .color(Palette.accent), lineWidth: 2)
                                    }
                                    if days[index].key == cached.todayKey {
                                        context.stroke(Path(roundedRect: rect.insetBy(dx: 0.6, dy: 0.6), cornerRadius: radius), with: .color(todayBorder), lineWidth: 1.25)
                                    }
                                }
                            }
                            .frame(width: CGFloat(columns) * step - DesignTokens.heatCellGap, height: gridHeight)
                        }
                    }

                    // Magnified active cell overlay (never clipped by neighboring columns)
                    if let idx = activeIdx, days.indices.contains(idx) {
                        let center = cellCenter(index: idx, size: size, step: step, leading: leading)
                        let level = cached.levels[idx]
                        let isHover = hoveredIndex == idx
                        let enlarged = size * (isHover ? 1.44 : 1.36)
                        RoundedRectangle(cornerRadius: DesignTokens.heatCellRadius + 0.5)
                            .fill(level == 0 ? Color.primary.opacity(0.16) : HeatmapLayout.cellColor(level: level))
                            .frame(width: enlarged, height: enlarged)
                            .overlay(
                                RoundedRectangle(cornerRadius: DesignTokens.heatCellRadius + 0.5)
                                    .strokeBorder(isHover ? Palette.detailCard : Color.primary, lineWidth: isHover ? 1.5 : 1.75)
                            )
                            .shadow(color: (level == 0 ? Color.black.opacity(0.18) : Palette.accent.opacity(0.42)), radius: 5, y: 2)
                            .position(center)
                            .allowsHitTesting(false)
                            .animation(.snappy(duration: 0.14), value: idx)
                    }

                    // Floating hover detail card anchored above the hovered cell
                    if let idx = hoveredIndex, days.indices.contains(idx) {
                        let day = days[idx]
                        let center = cellCenter(index: idx, size: size, step: step, leading: leading)
                        let cardWidth: CGFloat = 248
                        let clampedX = min(max(cardWidth / 2, center.x), max(cardWidth / 2, proxy.size.width - cardWidth / 2))
                        Color.clear
                            .frame(width: 1, height: 1)
                            .overlay(alignment: .bottom) {
                                HeatmapHoverCard(
                                    day: day,
                                    level: cached.levels[idx],
                                    models: modelsForDay(day.key, byCost: cost),
                                    cost: cost,
                                    modelNames: modelNames,
                                    partColors: partColors,
                                    chartPalette: chartPalette,
                                    chartContrast: chartContrast
                                )
                                .frame(width: cardWidth)
                                .fixedSize(horizontal: false, vertical: true)
                            }
                            .position(x: clampedX, y: center.y - size * 0.72 - 10)
                            .allowsHitTesting(false)
                            .zIndex(100)
                    }
                }
                .contentShape(Rectangle())
                .onContinuousHover(coordinateSpace: .local) { phase in
                    switch phase {
                    case .active(let point):
                        keyboardActive = false
                        let hit = hitTest(point: point, columns: columns, size: size, step: step, leading: leading)
                        if hoveredIndex != hit {
                            hoveredIndex = hit
                            if let hit { selected = hit }
                        }
                    case .ended:
                        hoveredIndex = nil
                    }
                }
                .highPriorityGesture(DragGesture(minimumDistance: 4)
                    .updating($draggingRange) { _, active, _ in active = true }
                    .onChanged { value in
                    guard let a = hitTest(point: value.startLocation, columns: columns, size: size, step: step, leading: leading),
                          let b = hitTest(point: value.location, columns: columns, size: size, step: step, leading: leading) else { return }
                    selectedDays.wrappedValue = days[min(a,b)].key...days[max(a,b)].key
                    hoveredIndex = nil
                }.onEnded { value in
                    guard let a = hitTest(point: value.startLocation, columns: columns, size: size, step: step, leading: leading),
                          let range = selectedDays.wrappedValue, range.contains(days[a].key) else { return }
                    hoveredIndex = nil
                    showRange.wrappedValue = true
                })
                .gesture(SpatialTapGesture(coordinateSpace: .local).onEnded { value in
                    keyboardActive = false
                    if let hit = hitTest(point: value.location, columns: columns, size: size, step: step, leading: leading) {
                        selected = hit
                        hoveredIndex = nil
                        detailSheet = HeatmapSheetItem(index: hit)
                    }
                })
            }
            .frame(height: 134)
            .focusable()
            .focusEffectDisabled()
            .onKeyPress(.leftArrow) { move(-7); return .handled }
            .onKeyPress(.rightArrow) { move(7); return .handled }
            .onKeyPress(.upArrow) { move(-1); return .handled }
            .onKeyPress(.downArrow) { move(1); return .handled }
            .onKeyPress(.return) {
                if days.indices.contains(selected) { detailSheet = HeatmapSheetItem(index: selected) }
                return .handled
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(L("年度用量"))
            .accessibilityValue(days.indices.contains(selected) ? label(days[selected]) : "")
            .accessibilityHint(L("方向键选择日期，回车查看当天详情"))
            .accessibilityAction {
                if days.indices.contains(selected) { detailSheet = HeatmapSheetItem(index: selected) }
            }

            HStack {
                if let idx = activeIdx, days.indices.contains(idx) {
                    Text(label(days[idx])).font(.system(size: DesignTokens.fontCaption)).foregroundStyle(.secondary).monospacedDigit().textSelection(.enabled)
                } else {
                    Text(L("拖选查看区间明细，点击查看单日")).font(.system(size: DesignTokens.fontCaption)).foregroundStyle(.secondary)
                }
                Spacer()
                HStack(spacing: 5) {
                    Text(L("零"))
                    ForEach(0..<5, id: \.self) { n in
                        RoundedRectangle(cornerRadius: DesignTokens.heatCellRadius)
                            .fill(HeatmapLayout.cellColor(level: n))
                            .overlay {
                                if n == 0 {
                                    RoundedRectangle(cornerRadius: DesignTokens.heatCellRadius)
                                        .strokeBorder(Color.primary.opacity(0.1), lineWidth: 0.75)
                                }
                            }
                            .frame(width: 11, height: 11)
                    }
                    Text(L("多"))
                }
                .font(.system(size: DesignTokens.fontCaption))
                .foregroundStyle(.secondary)
            }

        }
        .sheet(item: $detailSheet) { item in
            HeatmapDayDetailSheet(
                days: days,
                initialIndex: item.index,
                groupedModels: groupedModels,
                initialCost: cost,
                modelNames: modelNames,
                onDismiss: { detailSheet = nil }
            )
        }
    }
    private func move(_ offset: Int) {
        guard !days.isEmpty else { return }
        keyboardActive = true
        hoveredIndex = nil
        selected = min(days.count - 1, max(0, selected + offset))
    }
}

private struct HeatmapHoverCard: View {
    let day: Aggregate, level: Int, models: [DayModel], cost: Bool
    let modelNames: [String: String], partColors: [Color]
    let chartPalette: String, chartContrast: String
    @Environment(\.colorScheme) private var scheme
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage
        let wd = AieyesLocale.shortWeekday(for: day.key)
        let parts = [day.tokens.input, day.tokens.output, day.tokens.cacheRead, day.tokens.cacheWrite]
        let tokenSum = parts.reduce(0, +)
        let metricSum = models.reduce(0.0) { $0 + (cost ? $1.usage.cost : $1.usage.total) }
        VStack(alignment: .leading, spacing: 7) {
            HStack(spacing: 6) {
                Text(day.key).font(.system(size: DesignTokens.fontEntry, weight: .semibold)).monospacedDigit()
                if !wd.isEmpty { Text(wd).font(.system(size: DesignTokens.fontCaption)).foregroundStyle(.secondary) }
                Spacer()
                RoundedRectangle(cornerRadius: DesignTokens.heatCellRadius)
                    .fill(HeatmapLayout.cellColor(level: level))
                    .overlay { if level == 0 { RoundedRectangle(cornerRadius: DesignTokens.heatCellRadius).strokeBorder(Color.primary.opacity(0.14), lineWidth: 0.75) } }
                    .frame(width: 10, height: 10)
            }
            if day.total <= 0 {
                Text(L("当日暂无用量记录")).font(.system(size: DesignTokens.fontCaption)).foregroundStyle(.secondary)
            } else {
                Divider().opacity(0.5)
                HStack(spacing: 8) {
                    VStack(alignment: .leading, spacing: 1) {
                        Text("Token").font(.system(size: 11)).foregroundStyle(.secondary)
                        Text(Format.compact(day.total)).font(.system(size: DesignTokens.fontCaption, weight: .semibold)).monospacedDigit()
                    }.frame(maxWidth: .infinity, alignment: .leading)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(L("API 等价成本")).font(.system(size: 11)).foregroundStyle(.secondary).lineLimit(1)
                        Text(day.costAvailable ? Format.money(day.cost) : "—").font(.system(size: DesignTokens.fontCaption, weight: .semibold)).monospacedDigit()
                    }.frame(maxWidth: .infinity, alignment: .leading)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(L("读取命中率")).font(.system(size: 11)).foregroundStyle(.secondary).lineLimit(1)
                        Text(Format.percent(day.tokens.cacheRate.map { $0 * 100 })).font(.system(size: DesignTokens.fontCaption, weight: .semibold)).monospacedDigit()
                    }.frame(maxWidth: .infinity, alignment: .leading)
                }
                if tokenSum > 0 {
                    let barSegments = [
                        StackedSegmentBar.Segment(id: "input", value: parts[0], color: partColors[0]),
                        StackedSegmentBar.Segment(id: "output", value: parts[1], color: partColors[1]),
                        StackedSegmentBar.Segment(id: "cacheRead", value: parts[2], color: partColors[2]),
                        StackedSegmentBar.Segment(id: "cacheWrite", value: parts[3], color: partColors[3]),
                    ]
                    StackedSegmentBar(segments: barSegments, height: 5, spacing: 1, cornerRadius: 2.5, minSegmentWidth: 2)
                }
                Text(day.tokens.cacheWrite > 0
                    ? L("输入 {0} · 输出 {1} · 缓读 {2} · 缓写 {3}", Format.compact(day.tokens.input), Format.compact(day.tokens.output), Format.compact(day.tokens.cacheRead), Format.compact(day.tokens.cacheWrite))
                    : L("输入 {0} · 输出 {1} · 缓读 {2}", Format.compact(day.tokens.input), Format.compact(day.tokens.output), Format.compact(day.tokens.cacheRead)))
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
                    .monospacedDigit()
                    .lineLimit(2)
                if !models.isEmpty {
                    Divider().opacity(0.5)
                    VStack(alignment: .leading, spacing: 4) {
                        ForEach(models.prefix(3)) { row in
                            let share = metricSum > 0 ? (cost ? row.usage.cost : row.usage.total) / metricSum * 100 : 0
                            HStack(spacing: 6) {
                                Circle().fill(Palette.model(row.model, preset: chartPalette, contrast: chartContrast)).frame(width: 7, height: 7)
                                Text(modelNames[row.model] ?? row.model).font(.system(size: DesignTokens.fontCaption)).lineLimit(1).truncationMode(.tail)
                                Spacer(minLength: 4)
                                Text(Format.percent(share)).font(.system(size: DesignTokens.fontCaption, weight: .medium)).foregroundStyle(.secondary).monospacedDigit()
                            }
                        }
                        if models.count > 3 {
                            Text(L("另有 {0} 个模型", models.count - 3)).font(.system(size: 11)).foregroundStyle(.tertiary)
                        }
                    }
                }
                Divider().opacity(0.5)
                Text(L("点击查看完整模型占比与明细")).font(.system(size: 11)).foregroundStyle(Palette.accent)
            }
        }
        .padding(11)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: DesignTokens.radiusOverlay))
        .overlay(RoundedRectangle(cornerRadius: DesignTokens.radiusOverlay).strokeBorder(Palette.cardBorder.opacity(scheme == .dark ? 0.45 : 0.35), lineWidth: 1))
        .shadow(color: .black.opacity(scheme == .dark ? 0.45 : 0.16), radius: 14, y: 6)
    }
}

private struct HeatmapDayDetailSheet: View {
    let days: [Aggregate]
    let groupedModels: [String: [DayModel]]
    let applyRange: (() -> Void)?
    let modelNames: [String: String]
    let onDismiss: () -> Void
    @State private var index: Int
    @State private var costMetric: Bool
    @State private var copied = false
    @AppStorage("appearance.chartPalette") private var chartPalette = "classic"
    @AppStorage("appearance.chartContrast") private var chartContrast = "high"
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    init(days: [Aggregate], initialIndex: Int, groupedModels: [String: [DayModel]], initialCost: Bool, modelNames: [String: String], applyRange: (() -> Void)? = nil, onDismiss: @escaping () -> Void) {
        self.applyRange = applyRange
        self.days = days
        self.groupedModels = groupedModels
        self.modelNames = modelNames
        self.onDismiss = onDismiss
        _index = State(initialValue: min(max(0, initialIndex), max(0, days.count - 1)))
        _costMetric = State(initialValue: initialCost)
    }
    var body: some View {
        let _ = interfaceLanguage
        let day = days.indices.contains(index) ? days[index] : Aggregate()
        let wd = applyRange == nil ? AieyesLocale.shortWeekday(for: day.key) : ""
        let models = (groupedModels[day.key] ?? []).sorted {
            let lhs = costMetric ? $0.usage.cost : $0.usage.total
            let rhs = costMetric ? $1.usage.cost : $1.usage.total
            return lhs == rhs ? $0.model < $1.model : lhs > rhs
        }
        let canToggleMetric = models.count > 1 && models.contains { $0.usage.costAvailable && $0.usage.cost > 0 }
        let metricSum = models.reduce(0.0) { $0 + (costMetric ? $1.usage.cost : $1.usage.total) }
        let partColors = Palette.tokenPartColors(preset: chartPalette, contrast: chartContrast)
        let tokenParts: [(String, Double)] = [
            (L("普通输入"), day.tokens.input),
            (L("输出"), day.tokens.output),
            (L("缓存读取"), day.tokens.cacheRead),
            (L("缓存写入"), day.tokens.cacheWrite),
        ]
        let tokenSum = tokenParts.reduce(0.0) { $0 + $1.1 }
        VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .center, spacing: 10) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(day.key).font(AppFont.title).monospacedDigit()
                    if !wd.isEmpty { Text(wd).font(AppFont.secondary).foregroundStyle(.secondary) }
                }
                Spacer()
                if applyRange == nil {
                    Button { index = max(0, index - 1); copied = false } label: {
                        Label(L("前一天"), systemImage: "chevron.left").labelStyle(.titleAndIcon)
                    }.disabled(index <= 0).controlSize(.small)
                    Button { index = min(days.count - 1, index + 1); copied = false } label: {
                        HStack(spacing: 3) { Text(L("后一天")); Image(systemName: "chevron.right") }
                    }.disabled(index >= days.count - 1).controlSize(.small)
                }
                Button(copied ? (applyRange == nil ? L("已复制当日明细") : L("已复制区间明细")) : L("复制明细")) {
                    var lines = ["\(day.key)\t\(Int64(day.total)) Token\t\(day.costAvailable ? String(format: "%.6f USD", day.cost) : "—")\t\(L("读取命中率")) \(Format.percent(day.tokens.cacheRate.map { $0 * 100 }))"]
                    for m in models {
                        lines.append("\(modelNames[m.model] ?? m.model)\t\(Int64(m.usage.total)) Token\t\(m.usage.costAvailable ? String(format: "%.6f USD", m.usage.cost) : "—")\t\(L("读取命中率")) \(Format.percent(m.usage.tokens.cacheRate.map { $0 * 100 }))")
                    }
                    Pasteboard.copy(lines.joined(separator: "\n"))
                    copied = true
                }.controlSize(.small)
            }

            HStack(spacing: 10) {
                detailTile(title: L("总 Token"), value: Format.compact(day.total), subtitle: String(format: "%.0f Token", day.total))
                detailTile(title: L("API 等价成本"), value: day.costAvailable ? Format.money(day.cost) : "—", subtitle: day.costAvailable ? String(format: "%.6f USD", day.cost) : L("暂无可用定价"))
                detailTile(title: L("读取命中率"), value: Format.percent(day.tokens.cacheRate.map { $0 * 100 }), subtitle: (day.events ?? 0) > 0 ? L("{0} 条记录", Int(day.events ?? 0)) : L("无用量记录"))
            }

            VStack(alignment: .leading, spacing: 8) {
                Text(L("Token 构成")).font(.system(size: DesignTokens.fontEntry, weight: .semibold))
                if tokenSum > 0 {
                    let barSegments = tokenParts.enumerated().map { idx, part in
                        StackedSegmentBar.Segment(
                            id: "part-\(idx)",
                            value: part.1,
                            color: partColors[idx % partColors.count],
                            help: "\(part.0) · \(Format.percent(part.1 / tokenSum * 100))"
                        )
                    }
                    StackedSegmentBar(segments: barSegments, height: 8, spacing: 1.5, cornerRadius: 4, minSegmentWidth: 2)
                }
                HStack(spacing: 8) {
                    ForEach(0..<4, id: \.self) { i in
                        let part = tokenParts[i]
                        VStack(alignment: .leading, spacing: 3) {
                            HStack(spacing: 5) {
                                Circle().fill(partColors[i % partColors.count]).frame(width: 7, height: 7)
                                Text(part.0).font(.system(size: DesignTokens.fontCaption)).foregroundStyle(.secondary).lineLimit(1)
                            }
                            Text(Format.compact(part.1)).font(.system(size: DesignTokens.fontSecondary, weight: .semibold)).monospacedDigit().textSelection(.enabled).help(String(format: "%.0f Token", part.1))
                            Text(tokenSum > 0 ? Format.percent(part.1 / tokenSum * 100) : "0%").font(AppFont.secondary).foregroundStyle(.secondary).monospacedDigit()
                        }
                        .padding(9)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Color.primary.opacity(0.035), in: RoundedRectangle(cornerRadius: DesignTokens.radiusControl))
                        .overlay(RoundedRectangle(cornerRadius: DesignTokens.radiusControl).strokeBorder(Color.primary.opacity(0.07), lineWidth: 1))
                    }
                }
            }

            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(L("模型占比")).font(.system(size: DesignTokens.fontEntry, weight: .semibold))
                        if !models.isEmpty {
                            Text(L("共 {0} 个模型", models.count)).font(.system(size: DesignTokens.fontCaption)).foregroundStyle(.secondary)
                        }
                    }
                    Spacer()
                    if canToggleMetric {
                        Picker(L("模型占比口径"), selection: $costMetric) {
                            Text("Token").tag(false)
                            Text(L("成本")).tag(true)
                        }.pickerStyle(.segmented).labelsHidden().frame(width: 130).controlSize(.small)
                    }
                }

                if !models.isEmpty && metricSum > 0 {
                    let modelSegments = models.map { row in
                        let val = costMetric ? row.usage.cost : row.usage.total
                        return StackedSegmentBar.Segment(
                            id: row.id,
                            value: val,
                            color: Palette.model(row.model, preset: chartPalette, contrast: chartContrast),
                            help: "\(modelNames[row.model] ?? row.model) · \(Format.percent(val / metricSum * 100))"
                        )
                    }
                    StackedSegmentBar(segments: modelSegments, height: 8, spacing: 1.5, cornerRadius: 4, minSegmentWidth: 2)
                }

                if models.isEmpty {
                    Text(applyRange != nil
                        ? (day.total > 0 ? L("所选区间暂无按模型拆分的明细") : L("所选区间暂无用量记录"))
                        : (day.total > 0 ? L("当日暂无按模型拆分的明细") : L("当日暂无用量记录")))
                        .font(AppFont.secondary).foregroundStyle(.secondary).padding(.vertical, 8)
                } else {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 8) {
                            ForEach(models) { row in
                                let val = costMetric ? row.usage.cost : row.usage.total
                                let share = metricSum > 0 ? val / metricSum * 100 : 0
                                let swatch = Palette.model(row.model, preset: chartPalette, contrast: chartContrast)
                                let name = modelNames[row.model] ?? row.model
                                let exactStr = String(format: "%.0f Token", row.usage.total) + " · " + (row.usage.costAvailable ? String(format: "%.6f USD", row.usage.cost) : L("API 等价成本 —")) + L(" · 读取命中率 ") + Format.percent(row.usage.tokens.cacheRate.map { $0 * 100 })
                                VStack(alignment: .leading, spacing: 5) {
                                    HStack(spacing: 7) {
                                        Circle().fill(swatch).frame(width: 9, height: 9)
                                        Text(name).font(.system(size: DesignTokens.fontSecondary, weight: .medium)).textSelection(.enabled).lineLimit(1).truncationMode(.middle)
                                        Spacer()
                                        Text(Format.percent(share)).font(.system(size: DesignTokens.fontSecondary, weight: .semibold)).monospacedDigit()
                                    }
                                    GeometryReader { g in
                                        ZStack(alignment: .leading) {
                                            RoundedRectangle(cornerRadius: 2.5).fill(Color.primary.opacity(DesignTokens.progressTrackOpacity))
                                            RoundedRectangle(cornerRadius: 2.5).fill(swatch).frame(width: max(share > 0 ? 3 : 0, g.size.width * CGFloat(share / 100)))
                                        }
                                    }.frame(height: 5)
                                    HStack(spacing: 12) {
                                        Text(Format.compact(row.usage.total) + " Token").help(String(format: "%.0f Token", row.usage.total))
                                        Text(row.usage.costAvailable ? Format.money(row.usage.cost) : "—").help(row.usage.costAvailable ? String(format: "%.6f USD", row.usage.cost) : L("API 等价成本 —"))
                                        Text(L("命中率 {0}", Format.percent(row.usage.tokens.cacheRate.map { $0 * 100 })))
                                    }.font(.system(size: DesignTokens.fontCaption)).monospacedDigit().textSelection(.enabled)
                                    Text(L("普通输入 {0} · 输出 {1} · 缓存读取 {2} · 缓存写入 {3}", Format.compact(row.usage.tokens.input), Format.compact(row.usage.tokens.output), Format.compact(row.usage.tokens.cacheRead), Format.compact(row.usage.tokens.cacheWrite)))
                                        .font(.system(size: DesignTokens.fontHint))
                                        .foregroundStyle(.secondary)
                                        .monospacedDigit()
                                }
                                .padding(10)
                                .background(Color.primary.opacity(0.035), in: RoundedRectangle(cornerRadius: DesignTokens.radiusControl))
                                .overlay(RoundedRectangle(cornerRadius: DesignTokens.radiusControl).strokeBorder(Color.primary.opacity(0.07), lineWidth: 1))
                                .contextMenu {
                                    Button(L("复制模型与精确数值")) {
                                        Pasteboard.copy(day.key + "\t" + name + "\t" + exactStr)
                                    }
                                }
                            }
                        }
                    }.frame(maxHeight: 240)
                }
            }

            HStack {
                Text(L("按当前已应用来源、账户和模型筛选。缺价时成本仅含已计价部分。"))
                    .font(.system(size: DesignTokens.fontHint))
                    .foregroundStyle(.secondary)
                Spacer()
                Button(L("关闭")) { onDismiss() }.keyboardShortcut(.cancelAction)
                if let applyRange {
                    Button(L("应用日期"), action: applyRange).buttonStyle(.aieyesPrimary)
                }
            }
        }
        .padding(DesignTokens.dialogPadding)
        .frame(width: 600)
    }
    private func detailTile(title: String, value: String, subtitle: String) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(title).font(.system(size: DesignTokens.fontCaption)).foregroundStyle(.secondary)
            Text(value).font(.system(size: DesignTokens.fontSection, weight: .semibold)).monospacedDigit().textSelection(.enabled)
            Text(subtitle).font(AppFont.secondary).foregroundStyle(.secondary).monospacedDigit().lineLimit(1).truncationMode(.tail).textSelection(.enabled)
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.primary.opacity(0.035), in: RoundedRectangle(cornerRadius: DesignTokens.radiusControl))
        .overlay(RoundedRectangle(cornerRadius: DesignTokens.radiusControl).strokeBorder(Color.primary.opacity(0.07), lineWidth: 1))
    }
}


private struct QuotaRefreshButton: View {
    @SurfaceModel var model: AppModel
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    /// A refresh that just succeeded shows "已更新" for a moment before the action returns.
    @State private var confirmed: Date?
    private enum Phase: Equatable { case idle, busy, done }
    var body: some View {
        let _ = interfaceLanguage
        let phase: Phase = model.quotaBusy ? .busy : confirmed != nil ? .done : .idle
        Button { Task { await model.refreshQuotas() } } label: {
            // Every label is laid out, so the button keeps one width through the swap.
            ZStack {
                Text(L("刷新额度")).hidden(); Text(L("读取中…")).hidden(); done.hidden()
                switch phase {
                case .busy: Text(L("读取中…")).transition(.opacity)
                case .done: done.transition(.opacity)
                case .idle: Text(L("刷新额度")).transition(.opacity)
                }
            }.motion(.fast, value: phase)
        }.font(AppFont.caption).fixedSize().disabled(model.quotaBusy)
            .onChange(of: model.refreshStates["quotas"]?.succeededAt) { _, time in
                guard let time else { return }
                confirmed = time
                Task { try? await Task.sleep(for: .seconds(AccountFocusStore.hold)); if confirmed == time { confirmed = nil } }
            }
    }
    private var done: some View {
        HStack(spacing: 3) { Image(systemName: "checkmark").foregroundStyle(Palette.ok).accessibilityHidden(true); Text(L("已更新")) }
    }
}
private struct QuotaErrorNotice: View {
    @SurfaceModel var model: AppModel
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage; if let error = model.quotaError { Label(L(error), systemImage: "exclamationmark.triangle").font(AppFont.caption).foregroundStyle(Palette.warn).textSelection(.enabled) } }
}
private struct QuotaAwaitingCard: View {
    @SurfaceModel var model: AppModel
    let account: AgentAccount, provider: String
    @Environment(\.collapsedQuotaHeight) private var collapsedHeight
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    private func labels(measuring: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: DesignTokens.spaceCardContent) {
            Text(account.name).font(AppFont.section)
            Text(model.quotaBusy ? L("正在读取账户额度…") : L("等待首次额度查询")).font(AppFont.secondary).foregroundStyle(.secondary)
            // Same shape as a window row, so the first reading replaces it without the card jumping.
            VStack(alignment: .leading, spacing: 4) {
                HStack { Text("5h"); Spacer(); Text(L("剩余 ") + Format.percent(100)) }.font(AppFont.secondary)
                ResourceBar(percent: 60)
            }.modifier(LoadingPlaceholder(active: model.quotaBusy && !measuring))
        }
    }
    var body: some View {
        let _ = interfaceLanguage
        Surface(tint: Palette.category(provider), minimumHeight: collapsedHeight) { labels() }
            .background { GeometryReader { proxy in
                Surface(tint: Palette.category(provider)) { labels(measuring: true) }.frame(width: proxy.size.width)
                    .fixedSize(horizontal: false, vertical: true)
                    .background(GeometryReader { measured in Color.clear.preference(key: CollapsedQuotaMeasurements.self, value: [provider + ":" + account.id: ceil(measured.size.height)]) })
                    .hidden().accessibilityHidden(true).allowsHitTesting(false)
            } }
    }
}

struct CollapsedQuotaHeight: EnvironmentKey { static let defaultValue: CGFloat = 0 }
struct CollapsedQuotaMeasurements: PreferenceKey {
    static let defaultValue: [String: CGFloat] = [:]
    static func reduce(value: inout [String: CGFloat], nextValue: () -> [String: CGFloat]) { value.merge(nextValue(), uniquingKeysWith: max) }
}
extension EnvironmentValues {
    var collapsedQuotaHeight: CGFloat {
        get { self[CollapsedQuotaHeight.self] }
        set { self[CollapsedQuotaHeight.self] = newValue }
    }
}

private struct QuotaGroupSection<Content: View>: View {
    let model: AppModel
    let provider: String
    let accountCount: Int
    let quotas: [Quota]
    let content: Content
    @AppStorage private var expanded: Bool
    @State private var showingFailures = false
    @State private var openingSettings = false
    @FocusState private var headerFocused: Bool
    @FocusState private var failureButtonFocused: Bool
    private var failures: [Quota] { quotas.filter { $0.queryFailure != nil } }

    init(key: String, model: AppModel, provider: String, accountCount: Int, quotas: [Quota], @ViewBuilder content: () -> Content) {
        self.model = model; self.provider = provider; self.accountCount = accountCount; self.quotas = quotas; self.content = content()
        _expanded = AppStorage(wrappedValue: true, key)
    }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        // Header and cards are separate subviews of the enclosing QuotaMasonryLayout, so a group
        // spans only its own columns and later groups fill the shorter ones beneath it.
        header
        if expanded { content }
    }
    private var header: some View {
            HStack(spacing: 7) {
                Button { withMotion(.expand) { expanded.toggle() } } label: {
                    HStack(spacing: 7) {
                        Image(systemName: "chevron.right").font(AppFont.caption).rotationEffect(.degrees(expanded ? 90 : 0))
                        Circle().fill(Palette.category(provider)).frame(width: 7, height: 7)
                        Text(CoreContract.quotaProviderName(provider)).font(AppFont.secondary.weight(.medium)).lineLimit(1)
                        Spacer(minLength: 0)
                        Text(L("{0} 个账户" , accountCount)).font(AppFont.caption).foregroundStyle(.secondary).fixedSize()
                    }.contentShape(Rectangle())
                }.buttonStyle(.plain).focused($headerFocused)
                    .accessibilityLabel(CoreContract.quotaProviderName(provider) + L("，{0} 个账户，" , accountCount) + (expanded ? L("折叠") : L("展开")))
                if !failures.isEmpty || showingFailures {
                    Button { openingSettings = false; showingFailures.toggle() } label: {
                        Label(String(failures.count), systemImage: "exclamationmark.triangle")
                            .font(AppFont.caption).foregroundStyle(Palette.warn).fixedSize()
                            .accessibilityLabel(L("{0} 个账户查询失败", failures.count))
                    }.buttonStyle(.plain).focused($failureButtonFocused)
                        .help(L("{0} 个账户查询失败", failures.count) + " · " + L("查看失败原因与重试"))
                        .opacity(failures.isEmpty ? 0 : 1).disabled(failures.isEmpty).accessibilityHidden(failures.isEmpty)
                        .popover(isPresented: $showingFailures) { failureList }
                }
            }
        .frame(maxWidth: .infinity, alignment: .leading)
        .layoutValue(key: QuotaMasonryItem.self, value: QuotaMasonryRole(group: provider, span: accountCount, header: true))
        .onChange(of: showingFailures) { _, showing in
            if !showing && !openingSettings {
                if failures.isEmpty { headerFocused = true } else { failureButtonFocused = true }
            }
        }
    }
    private var failureList: some View {
        QuotaFailureList(model: model, provider: provider, failures: failures, close: { showingFailures = false }, openSettings: { quota in
            openingSettings = true; showingFailures = false
            model.openSettings(.init(provider: provider, accountKey: quota.id, section: "accounts"))
        })
    }
}
private struct QuotaFailureList: View {
    @SurfaceModel var model: AppModel
    let provider: String
    let failures: [Quota]
    let close: () -> Void
    let openSettings: (Quota) -> Void
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text(provider.isEmpty ? L("额度查询失败") : Format.provider(provider) + L(" · 额度查询失败")).font(AppFont.section)
                Spacer()
                Button(L("关闭"), action: close).keyboardShortcut(.cancelAction)
            }
            if failures.isEmpty { Text(L("当前没有查询失败的账户")).font(AppFont.secondary) }
            else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        ForEach(failures) { quota in
                            VStack(alignment: .leading, spacing: 8) {
                                let reason = UserFacingError(quota.queryFailure ?? "", context: L("额度查询失败"))
                                Text(quota.name).font(AppFont.section).textSelection(.enabled)
                                Text(L(reason.details ?? reason.summary)).font(AppFont.secondary).textSelection(.enabled)
                                    .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                                HStack {
                                    Button(model.quotaBusy ? L("查询中…") : L("重试查询")) { Task { await model.refreshQuotas(accountID: quota.accountId) } }.disabled(model.quotaBusy)
                                    Button(L("账户设置")) {
                                        openSettings(quota)
                                    }
                                }
                            }.id(quota.id)
                        }
                    }.frame(maxWidth: .infinity, alignment: .leading)
                }.frame(maxHeight: 300)
            }
        }.padding(16).frame(width: 350)
    }
}

struct QuotaFailureNotice: View {
    let quota: Quota
    let model: AppModel?
    let retry: (() -> Void)?
    var body: some View {
        if let error = quota.queryFailure {
            VStack(alignment: .leading, spacing: 6) {
                ErrorNotice(message: error, context: L("额度查询失败"))
                if quota.hasQuotaContent, let stamp = quota.snapshotAge {
                    Text(L("下方保留 {0} 的上次读数", Format.date(stamp))).font(AppFont.caption).foregroundStyle(.secondary)
                }
                HStack {
                    if needsCredentialRepair(error), let model, let account = model.settings.accounts.first(where: { $0.key == quota.id }) {
                        Button(L("重新登录")) { model.signInAgain(account, sourceID: quota.sourceId) }
                    }
                    if let retry { Button(L("重试"), action: retry).disabled(model?.quotaBusy == true) }
                }
            }.padding(8).background(Palette.warn.opacity(0.09), in: RoundedRectangle(cornerRadius: DesignTokens.radiusControl))
        }
    }
}

struct AccountObservedQuota: View {
    @SurfaceModel var model: AppModel
    @ObservedObject var status: AccountStatusProjection
    let quota: Quota
    var compact = false
    var defaultExpanded = false
    var collapsible = true
    init(model: AppModel, quota: Quota, compact: Bool = false, defaultExpanded: Bool = false, collapsible: Bool = true) {
        _model = SurfaceModel(wrappedValue: model); self.quota = quota; self.compact = compact; self.defaultExpanded = defaultExpanded; self.collapsible = collapsible
        status = model.accountStatusStore.projection(quota.id)
    }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        QuotaCard(quota: quota, compact: compact, collapsible: collapsible, defaultExpanded: defaultExpanded,
            estimate: model.dashboard.quotaEstimates?.first { $0.accountKey == quota.id },
            deviceCounts: model.accountDeviceCounts(quota.id),
            onSwitch: model.canSwitchAccount(quota.id) ? { model.showAccountSwitch?(AccountSwitchRequest(accountKey: quota.id)) } : nil,
            onEstimate: { group in model.showEstimate?(quota, false, group) },
            onCredits: { model.showEstimate?(quota, true, nil) },
            creditEstimate: model.dashboard.creditEstimates?.first { $0.accountKey == quota.id },
            quotaHistory: model.dashboard.presentationEstimates(account: quota.id),
            creditHistory: model.dashboard.presentationEstimates(account: quota.id, credits: true),
            onAnalysis: { model.openAnalysis(from: compact ? "panel" : "overview", account: quota.id, provider: quota.provider) },
            onRetry: { Task { await model.refreshQuotas(accountID: quota.accountId) } },
            onHideQuotaType: { type in Task { _ = await model.setQuotaTypeVisible(type, visible: false) } },
            actionOwner: ObjectIdentifier(model), actionModel: model,
            tags: model.accountMachineIDs(quota.provider).map { machine in
                AccountDeviceTags.Tag(id: machine, name: model.machineName(machine), state: AccountDeviceTags.state(status.rows.filter { $0.machineId == machine }))
            }).equatable()
    }
}

struct QuotaCard: View, Equatable {
    var quota: Quota
    var compact = false
    var collapsible = false
    var sourceName = ""
    var estimate: QuotaEstimate?
    var deviceCounts: AccountDeviceCounts?
    var onSwitch: (() -> Void)?
    var onEstimate: ((String?) -> Void)?
    var onCredits: (() -> Void)?
    var creditEstimate: QuotaEstimate?
    var quotaHistory: [QuotaEstimate] = []
    var creditHistory: [QuotaEstimate] = []
    var onAnalysis: (() -> Void)?
    var onRetry: (() -> Void)?
    var onHideQuotaType: ((QuotaType) -> Void)?
    private var actionModel: AppModel?
    private var tags: [AccountDeviceTags.Tag]
    private var actionOwner: ObjectIdentifier?
    static func == (lhs: Self, rhs: Self) -> Bool {
        // Opt in only where actions capture the same retained model and quota.
        guard let owner = lhs.actionOwner, owner == rhs.actionOwner else { return false }
        return lhs.quota == rhs.quota && lhs.compact == rhs.compact && lhs.collapsible == rhs.collapsible
            && lhs.defaultExpanded == rhs.defaultExpanded && lhs.sourceName == rhs.sourceName
            && lhs.estimate == rhs.estimate && lhs.creditEstimate == rhs.creditEstimate
            && lhs.quotaHistory == rhs.quotaHistory && lhs.creditHistory == rhs.creditHistory
            && lhs.tags == rhs.tags && lhs.deviceCounts == rhs.deviceCounts && (lhs.onSwitch == nil) == (rhs.onSwitch == nil)
            && (lhs.onEstimate == nil) == (rhs.onEstimate == nil) && (lhs.onCredits == nil) == (rhs.onCredits == nil)
            && (lhs.onAnalysis == nil) == (rhs.onAnalysis == nil) && (lhs.onRetry == nil) == (rhs.onRetry == nil)
    }
    private var bestCredit: QuotaEstimate? { EstimatePresentation.credit(creditHistory) ?? EstimatePresentation.canonical([creditEstimate].compactMap { $0 }).first }
    private var defaultExpanded: Bool
    @AppStorage private var storedExpanded: Bool?
    private var isMeasurement = false
    @Environment(\.collapsedQuotaHeight) private var collapsedHeight
    private var measuring: QuotaCard { var copy = self; copy.isMeasurement = true; return copy }
    private var expanded: Bool { !isMeasurement && (!collapsible || (storedExpanded ?? defaultExpanded)) }
    init(quota: Quota, compact: Bool = false, collapsible: Bool = false, defaultExpanded: Bool = false, sourceName: String = "", estimate: QuotaEstimate? = nil, deviceCounts: AccountDeviceCounts? = nil, onSwitch: (() -> Void)? = nil, onEstimate: ((String?) -> Void)? = nil, onCredits: (() -> Void)? = nil, creditEstimate: QuotaEstimate? = nil, quotaHistory: [QuotaEstimate] = [], creditHistory: [QuotaEstimate] = [], onAnalysis: (() -> Void)? = nil, onRetry: (() -> Void)? = nil, onHideQuotaType: ((QuotaType) -> Void)? = nil, actionOwner: ObjectIdentifier? = nil, actionModel: AppModel? = nil, tags: [AccountDeviceTags.Tag] = []) {
        self.actionModel = actionModel; self.tags = tags
        self.actionOwner = actionOwner
        self.onHideQuotaType = onHideQuotaType
        self.defaultExpanded = defaultExpanded; self.onAnalysis = onAnalysis; self.onRetry = onRetry
        self.deviceCounts = deviceCounts; self.onSwitch = onSwitch
        self.quotaHistory = quotaHistory; self.creditHistory = creditHistory
        self.collapsible = collapsible; self.quota = quota; self.compact = compact; self.sourceName = sourceName; self.estimate = estimate; self.onEstimate = onEstimate; self.onCredits = onCredits; self.creditEstimate = creditEstimate
        _storedExpanded = AppStorage(NativePanelKey.expansion(.quota, id: quota.id, compact: compact))
    }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        if isMeasurement {
            fullCard.fixedSize(horizontal: false, vertical: true)
                .background(GeometryReader { proxy in Color.clear.preference(key: CollapsedQuotaMeasurements.self, value: [quota.id: ceil(proxy.size.height)]) })
        } else {
            fullCard
                .background(alignment: .topLeading) {
                    if collapsible { GeometryReader { proxy in
                        AnyView(measuring).frame(width: proxy.size.width).fixedSize(horizontal: false, vertical: true)
                            .hidden().accessibilityHidden(true).allowsHitTesting(false)
                    } }
                }
        }
    }
    @ViewBuilder private var balanceContent: some View {
        if let wallet = quota.extraUsage {
            VStack(alignment: .leading, spacing: 8) {
                // Left-aligned like the other balance lines, with the same coin.
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 5) { CoinMark().foregroundStyle(.secondary); Text(L("额外用量余额")).font(AppFont.secondary).foregroundStyle(.secondary).fixedSize(); Text(wallet.amount(wallet.balance)).font(AppFont.section).monospacedDigit().fixedSize().numericTransition(value: wallet.balance) }
                    VStack(alignment: .leading, spacing: 4) { HStack(spacing: 5) { CoinMark().foregroundStyle(.secondary); Text(L("额外用量余额")).font(AppFont.secondary).foregroundStyle(.secondary) }; Text(wallet.amount(wallet.balance)).font(AppFont.section).monospacedDigit().fixedSize(horizontal: false, vertical: true).numericTransition(value: wallet.balance) }
                }.frame(maxWidth: .infinity, alignment: .leading)
                if expanded {
                    Text(L("钱包总额 ") + wallet.amount(wallet.total)).font(AppFont.secondary).foregroundStyle(.secondary)
                    Text(L("本月扣费 ") + wallet.amount(wallet.monthlyUsed)).font(AppFont.secondary).foregroundStyle(.secondary)
                    Text(wallet.monthlyLimitLabel).font(AppFont.secondary).foregroundStyle(.secondary)
                    HelpNote(title: L("额外用量"), text: L("钱包与订阅额度分别计算"))
                }
            }.modifier(QuotaTypeMenu(type: quota.quotaType("extraUsage", "额外用量余额"), hide: onHideQuotaType))
        }
        if let balances = quota.balances { ForEach(balances) { balance in
            // Same shape as the credits line: the coin, the label and the amount on the left; the parts below.
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 5) {
                    CoinMark().foregroundStyle(.secondary)
                    Text(L("余额")).font(AppFont.secondary).foregroundStyle(.secondary)
                    Text(Format.currencyAmount(balance.currency, balance.total)).font(AppFont.section).monospacedDigit().numericTransition(value: balance.total)
                }
                if balance.hasComposition {
                    Text(L("其中赠送 {0} · 充值 {1}", Format.currencyAmount(balance.currency, balance.granted), Format.currencyAmount(balance.currency, balance.toppedUp)))
                        .font(AppFont.caption).foregroundStyle(.secondary).monospacedDigit()
                }
            }.frame(maxWidth: .infinity, alignment: .leading).modifier(QuotaTypeMenu(type: quota.quotaType("balance", "可用余额"), hide: onHideQuotaType))
        } }
        if quota.isAvailable == false { Text(L("余额不足")).font(AppFont.secondary).foregroundStyle(Palette.warn) }
        if ["qoder", "qoder-cn"].contains(quota.provider), displayedMeters.count > 1 {
            LazyVGrid(columns: [GridItem(.flexible(), alignment: .leading), GridItem(.flexible(), alignment: .leading)], alignment: .leading, spacing: 10) {
                ForEach(displayedMeters) { meter in meterContent(meter, stacked: true) }
            }
        } else {
            ForEach(displayedMeters) { meter in meterContent(meter) }
        }
        if let notice = quota.visibleNotice { Label(L(notice), systemImage: "info.circle").font(AppFont.secondary).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) }
    }
    /// Healthy bars take the provider's color (or a neutral), never the link-blue accent.
    private var barTint: Color { Palette.knownCategory(quota.provider) ?? Palette.neutralTint }
    private var displayedMeters: [QuotaMeter] { expanded ? quota.visibleMeters : Array(quota.visibleMeters.prefix(2)) }
    private func meterContent(_ meter: QuotaMeter, stacked: Bool = false) -> some View {
        let title = isQoderCredits(quota) ? qoderCreditLabel(meter) : L(meter.label)
        return VStack(alignment: .leading, spacing: 5) {
            if stacked {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).foregroundStyle(.secondary)
                    Text(quota.meterSummary(meter)).monospacedDigit().lineLimit(1).minimumScaleFactor(0.75).numericTransition(value: quota.meterSummary(meter))
                }.font(AppFont.secondary).frame(maxWidth: .infinity, alignment: .leading)
            } else {
                ViewThatFits(in: .horizontal) {
                    HStack { Text(title).foregroundStyle(.secondary).fixedSize(); Spacer(minLength: 6); Text(quota.meterSummary(meter)).monospacedDigit().fixedSize() }
                    VStack(alignment: .leading, spacing: 3) { Text(title).foregroundStyle(.secondary); Text(quota.meterSummary(meter)).monospacedDigit().fixedSize(horizontal: false, vertical: true) }
                }.font(AppFont.secondary)
            }
            if let fraction = meter.fraction { ResourceBar(percent: 100 - fraction * 100, tint: Palette.quotaBar(fraction * 100, healthy: barTint)) }
            if expanded, let reset = meter.resetsAt, reset > 0 { Text(L("重置 ") + Format.date(reset)).font(AppFont.caption).foregroundStyle(.secondary) }
        }.accessibilityElement(children: .combine).accessibilityLabel(title + "，" + quota.meterSummary(meter))
            .modifier(QuotaTypeMenu(type: quota.quotaType(meter), hide: onHideQuotaType))
    }
    private var agyGroups: [String] {
        QuotaRingModel.windowGroups(quota)
    }
    private var agyWindows: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(L("剩余额度")).font(AppFont.caption).foregroundStyle(.secondary)
            ForEach(agyGroups, id: \.self) { group in
                VStack(alignment: .leading, spacing: 7) {
                    HStack(spacing: 5) {
                        AntigravityGroupIcon(group: group, size: 13)
                        Text(group).font(.system(size: DesignTokens.fontSecondary, weight: DesignTokens.weightMedium)).fixedSize(horizontal: false, vertical: true)
                    }
                    HStack(alignment: .top, spacing: 14) {
                        ForEach(quota.windows.filter { $0.groupLabel == group }.sorted { ($0.windowMinutes ?? 0) < ($1.windowMinutes ?? 0) }) { window in
                            VStack(alignment: .leading, spacing: 5) {
                                HStack { Text(window.windowMinutes == CoreContract.weekMinutes ? "7d" : window.windowMinutes == CoreContract.fiveHourMinutes ? "5h" : L(window.name)); Spacer(minLength: 2); QuotaRemainingText(used: window.usedPercent, prefix: false) }.font(AppFont.secondary)
                                ResourceBar(percent: 100-window.usedPercent, tint: Palette.quotaBar(window.usedPercent, healthy: barTint))
                                QuotaResetLabel(window: window)
                            }.frame(maxWidth: .infinity).accessibilityElement(children: .combine).accessibilityLabel(L(window.name) + L("，剩余 ") + Format.percent(max(0, 100-window.usedPercent)))
                        }
                    }
                    if expanded, let onEstimate {
                        let groupId = quota.windows.first { $0.groupLabel == group }?.groupId ?? group
                        EstimateEntry(records: quotaHistory.filter { $0.groupId == groupId }, quota: quota, group: groupId) { onEstimate(groupId) }
                    }
                }.modifier(QuotaTypeMenu(type: quota.windows.first { $0.groupLabel == group }.map(quota.quotaType), hide: onHideQuotaType))
            }
        }
    }
    private var headerAccessibility: String {
        var text = Format.provider(quota.provider) + "，" + quota.name
        if let email = quota.identity?.email, email != quota.name { text += "，" + email }
        if let plan = quota.plan { text += L("，订阅 ") + Format.subscription(plan) }
        if !expanded, let meter = quota.visibleMeters.first { text += "，" + L(meter.label) + " " + quota.meterSummary(meter) }
        if let age = quota.snapshotAge { text += "，" + staleLabel(age) }
        if !expanded && quota.provider == "codex" {
            if quota.presentationHiddenTypes?.contains("credits") != true { text += "，" + Format.creditBalance(quota.credits, estimate: bestCredit) }
            if let bank = quota.bankReset { text += "，" + L("重置卡（Bank Reset） · {0} 次可用", bank.availableCount) }
        }
        text += expanded ? L("，折叠额度") : L("，展开额度")
        return text
    }
    @ViewBuilder private var cardHeader: some View {
            Button { withMotion(.expand) { if collapsible { storedExpanded = !expanded } } } label: {
            HStack(spacing: 8) {
                ProviderMark(provider: quota.provider)
                VStack(alignment: .leading, spacing: 2) {
                    // The plan badge follows the name; a long name truncates (at two lines) instead of pushing the badge away.
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(quota.name).font(AppFont.body.weight(.semibold)).lineLimit(1).truncationMode(.middle).textSelection(.enabled).help(quota.name)
                        if let plan = quota.plan, !Format.subscription(plan).isEmpty { SubscriptionBadge(plan: plan).frame(maxWidth: DesignTokens.quotaBadgeWidth).fixedSize(); SubscriptionRemaining(expiresAt: quota.subscriptionExpiresAt) }
                    }
                    if let email = quota.cardIdentity, email != quota.name {
                        Text(email).font(AppFont.secondary).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle).textSelection(.enabled).help(email)
                    }
                }.layoutPriority(1)
                Spacer(minLength: 0)
                if collapsible { Image(systemName: "chevron.down").rotationEffect(.degrees(expanded ? 180 : 0)).font(.system(size: DesignTokens.fontSecondary, weight: DesignTokens.weightStrong)).foregroundStyle(.secondary) }
            }.contentShape(Rectangle())
            }.buttonStyle(.plain).help(collapsible ? (expanded ? L("折叠额度") : L("展开额度")) : quota.name)
                .accessibilityLabel(headerAccessibility)
            if expanded, onSwitch != nil {
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .center, spacing: 8) {
                        switchAccountButton
                        deviceSummary.fixedSize(horizontal: true, vertical: false)
                    }
                    VStack(alignment: .leading, spacing: 6) {
                        switchAccountButton
                        deviceSummary.fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
            if expanded {
                if let note = quota.metadataError { Text(L(note) + (quota.identity?.stale == true && quota.plan != nil ? L(" · 显示上次订阅") : "")).font(AppFont.secondary).foregroundStyle(.secondary).textSelection(.enabled) }
            }
    }
    private var switchAccountButton: some View {
        Button { onSwitch?() } label: {
            Label(L("切换账户"), systemImage: "arrow.left.arrow.right")
                .font(AppFont.secondary.weight(.medium)).foregroundStyle(Color.primary)
                .lineLimit(1).fixedSize(horizontal: true, vertical: false)
                .frame(minWidth: 124)
                .padding(.horizontal, 10).padding(.vertical, 6)
                .background(Color.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: DesignTokens.radiusAccountSwitch))
                .overlay { RoundedRectangle(cornerRadius: DesignTokens.radiusAccountSwitch).strokeBorder(Palette.cardBorder, lineWidth: 1) }
                .contentShape(RoundedRectangle(cornerRadius: DesignTokens.radiusAccountSwitch))
        }.buttonStyle(.plain)
    }
    @ViewBuilder private var deviceSummary: some View {
        let limit = compact ? 1 : 2
        if !tags.isEmpty {
            HStack(spacing: 4) {
                AccountDeviceTags(tags: Array(tags.prefix(limit)))
                if tags.count > limit {
                    Text("+\(tags.count - limit)").font(AppFont.caption).help(tags.dropFirst(limit).map { $0.name + " · " + AccountDeviceTags.label($0.state) }.joined(separator: "\n"))
                }
            }
        }
    }
    private func staleLabel(_ stamp: Double, now: Date = Date()) -> String { L("上次 {0}", Format.relative(Date(timeIntervalSince1970: stamp), now: now)) }
    @ViewBuilder private var quotaTimestamp: some View {
        if quota.updatedAt > 0 { Text("\(quota.origin == "log" ? L("记录") : L("更新")) \(Format.date(quota.updatedAt))").font(AppFont.caption).foregroundStyle(.secondary) }
        // The relative age keeps ticking while the surface is visible.
        if let age = quota.snapshotAge { SurfaceTimeline(interval: 60) { context in Text(staleLabel(age, now: context.date)).font(AppFont.caption).foregroundStyle(quota.isStale ? Palette.warn : .secondary).help(Format.date(age)) } }
    }
    @ViewBuilder private var analysisButton: some View {
        if let model = actionModel, let account = model.settings.accounts.first(where: { $0.key == quota.id }) {
            Image(systemName: "ellipsis").accessibilityLabel(L("账户操作"))
                .modifier(AccountCardActions(model: model, account: account, opensMainWindow: compact, quotaTypes: quota.quotaTypes, explicitMenu: true))
        }
        if let onAnalysis { Button(L("查看分析"), systemImage: "arrow.up.right", action: onAnalysis).font(AppFont.caption).tint(.primary).fixedSize() }
    }
    private var fullCard: some View {
        Surface(spacing: compact ? 9 : 14, padding: compact ? 12 : 16, tint: Palette.category(quota.provider), minimumHeight: !isMeasurement && collapsible && !expanded ? collapsedHeight : nil) {
            cardHeader
            QuotaFailureNotice(quota: quota, model: actionModel, retry: onRetry)
            Group {
            if !expanded {
                if quota.provider == "codex" {
                    FlowLayout(spacing: 12) {
                        if quota.presentationHiddenTypes?.contains("credits") != true {
                            CreditBalanceLabel(balance: quota.credits, estimate: bestCredit, compact: true).fixedSize(horizontal: true, vertical: false)
                                .modifier(QuotaTypeMenu(type: quota.quotaTypes.first { $0.id == "credits" }, hide: onHideQuotaType))
                        }
                        // No Bank Reset object from the provider: say nothing rather than "— available".
                        if let bank = quota.bankReset { Text(L("重置卡（Bank Reset） · {0} 次可用" , bank.availableCount)).font(AppFont.secondary).foregroundStyle(.secondary).monospacedDigit() }
                    }
                }
                balanceContent
                if quota.groupsWindows { agyWindows }
                else { BalancedGridLayout(minimumWidth: 150, spacing: 12, maximumColumns: 2) {
                    ForEach(Array(quota.windows.prefix(2))) { window in
                        VStack(alignment: .leading, spacing: 4) {
                            HStack(alignment: .firstTextBaseline, spacing: 6) {
                                Text(window.windowMinutes == CoreContract.fiveHourMinutes ? "5h" : window.windowMinutes == CoreContract.weekMinutes ? "7d" : L(window.name)).lineLimit(2)
                                Spacer(minLength: 0)
                                QuotaRemainingText(used: window.usedPercent).fixedSize()
                            }.font(AppFont.secondary)
                            ResourceBar(percent: 100 - window.usedPercent, tint: Palette.quotaBar(window.usedPercent, healthy: barTint))
                            QuotaResetLabel(window: window)
                        }.frame(maxWidth: .infinity, alignment: .leading)
                            .modifier(QuotaTypeMenu(type: quota.quotaType(window), hide: onHideQuotaType))
                    }
                }
                }
                if !quota.groupsWindows && quota.windows.count > 2 {
                    let low = quota.windows.dropFirst(2).contains { $0.usedPercent >= 70 }
                    Text(L("+{0} 个窗口", quota.windows.count - 2)).font(AppFont.caption)
                        .foregroundStyle(low ? Palette.warn : Color.secondary).padding(.horizontal, 7).padding(.vertical, 3)
                        .background(Color.primary.opacity(0.06), in: Capsule())
                }
            }
            if expanded {
            balanceContent
            if quota.groupsWindows { agyWindows }
            else if !quota.windows.isEmpty { BalancedGridLayout(minimumWidth: 155, spacing: 12, maximumColumns: 2) {
            ForEach(quota.windows) { window in
                VStack(spacing: 6) {
                    ViewThatFits(in: .horizontal) {
                        HStack { Text(L(window.name)); Spacer(minLength: 6); QuotaRemainingText(used: window.usedPercent) }
                        VStack(alignment: .leading, spacing: 3) { Text(L(window.name)); QuotaRemainingText(used: window.usedPercent) }.frame(maxWidth: .infinity, alignment: .leading)
                    }.font(AppFont.secondary)
                    ResourceBar(percent: 100 - window.usedPercent, tint: Palette.quotaBar(window.usedPercent, healthy: barTint))
                    QuotaResetLabel(window: window).frame(maxWidth: .infinity, alignment: .leading)
                }.modifier(QuotaTypeMenu(type: quota.quotaType(window), hide: onHideQuotaType))
            }
            }
            }
            VStack(alignment: .leading, spacing: 6) {
            if let onEstimate, !quota.groupsWindows, quota.presentationHiddenTypes?.contains("windows") != true, quota.windows.contains(where: { $0.windowMinutes == CoreContract.fiveHourMinutes || $0.windowMinutes == CoreContract.weekMinutes }) || estimate != nil {
                EstimateEntry(records: quotaHistory.isEmpty ? [estimate].compactMap { $0 } : quotaHistory, quota: quota) { onEstimate(nil) }
            }
            if expanded && !sourceName.isEmpty { Text(sourceName).font(AppFont.secondary).foregroundStyle(.secondary).lineLimit(1) }
            if quota.provider == "codex", quota.presentationHiddenTypes?.contains("credits") != true {
                CreditBalanceLabel(balance: quota.credits, estimate: bestCredit).fixedSize(horizontal: false, vertical: true)
                    .help(quota.creditsUpdatedAt.map { L("更新于 ") + Format.date($0) } ?? L("尚未取得 credits 信息"))
                    .modifier(QuotaTypeMenu(type: quota.quotaTypes.first { $0.id == "credits" }, hide: onHideQuotaType))
                if let onCredits { EstimateEntry(records: creditHistory.isEmpty ? [creditEstimate].compactMap { $0 } : creditHistory, credits: true, action: onCredits) }
            }
            }
            if expanded, let bank = quota.bankReset {
                Divider().opacity(0.5)
                DisclosureGroup {
                    if let credits = bank.credits { ForEach(credits) { credit in
                        HStack { VStack(alignment: .leading, spacing: 3) { Text(credit.title ?? L("重置卡")).font(AppFont.secondary); Text(["available":L("可用"), "redeeming":L("处理中"), "redeemed":L("已使用"), "unknown":L("未知状态")][credit.status] ?? credit.status).font(AppFont.secondary).foregroundStyle(.secondary) }; Spacer(); Text(credit.expiresAt.map { L("到期 {0}" , Format.date($0)) } ?? L("无到期时间")).font(AppFont.secondary).foregroundStyle(.secondary) }
                    } }
                } label: {
                    HStack { Image(systemName: "rectangle.stack").foregroundStyle(.secondary); Text(L("重置卡（Bank Reset）")).help(L("可在服务商处使用重置卡，提前恢复符合条件的额度。")); Spacer(); Text(L("{0} 次可用" , bank.availableCount)).foregroundStyle(Color.primary) }.font(.system(size: DesignTokens.fontSecondary, weight: DesignTokens.weightMedium))
                }.tint(.primary)
            }
            }
            }.opacity(quota.queryFailure == nil ? 1 : 0.55)
            if expanded {
            if quota.updatedAt > 0 || onAnalysis != nil {
                ViewThatFits(in: .horizontal) {
                    HStack { quotaTimestamp; Spacer(minLength: 8); analysisButton }
                    VStack(alignment: .leading, spacing: 4) { quotaTimestamp; HStack(spacing: 8) { analysisButton } }
                }
            }
            if !quota.hasQuotaContent && quota.error == nil { Text(L("暂无额度数据")).font(AppFont.secondary).foregroundStyle(.secondary) }
            }
        }
    }
}

struct ServerCard: View, Equatable {
    static func == (lhs: Self, rhs: Self) -> Bool { lhs.host == rhs.host && lhs.result == rhs.result && lhs.compact == rhs.compact && lhs.trend == rhs.trend && lhs.staleAfter == rhs.staleAfter }
    var host: Host, result: HostResult?, compact: Bool
    /// Minute history behind the sparklines; empty until the first read.
    var trend = HostTrend()
    var staleAfter: Double
    var onRefresh: () -> Void = {}
    var onSettings: () -> Void = {}
    @AppStorage private var expanded: Bool
    init(host: Host, result: HostResult?, trend: HostTrend = HostTrend(), compact: Bool, staleAfter: Double = 10, onRefresh: @escaping () -> Void = {}, onSettings: @escaping () -> Void = {}) {
        self.host = host; self.result = result; self.trend = trend; self.compact = compact; self.staleAfter = staleAfter; self.onRefresh = onRefresh; self.onSettings = onSettings
        _expanded = AppStorage(wrappedValue: false, NativePanelKey.expansion(.server, id: host.id, compact: compact))
    }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    /// The connection error is open below the header ("See why").
    @State private var showingReason = false
    private var title: String { host.name.isEmpty ? host.target : host.name }
    var body: some View {
        let _ = interfaceLanguage;
        if result?.sample == nil { compactCard } else { fullCard }
    }
    private func statusColor(_ label: String) -> Color {
        label == L("正常") ? Palette.ok : label == L("已暂停") || label == L("等待采样") ? Color.secondary : label == L("连接失败") ? Palette.danger : Palette.warn
    }
    /// Status as text under the name: "● Healthy · Sampled 12s ago". A failure names the last
    /// success and the reason ("Connection failed · Last success 11:02 · Authentication refused").
    private func statusText(at date: Date) -> String {
        let label = status(at: date), sample = result?.sample
        var parts = [label]
        if let error = result?.error, host.enabled {
            if let sample { parts.append(L("上次成功 {0}", Calendar.current.isDate(Date(timeIntervalSince1970: sample.timestamp), inSameDayAs: date) ? Format.time(sample.timestamp) : Format.date(sample.timestamp))) }
            // "Connection failed: authentication refused" under "Connection failed" keeps only the reason.
            var reason = UserFacingError(error, context: label).summary
            for prefix in [label, "连接失败", L("连接失败")] {
                for separator in ["：", ": ", ":"] where reason.hasPrefix(prefix + separator) { reason = String(reason.dropFirst((prefix + separator).count)).trimmingCharacters(in: .whitespaces) }
            }
            if !reason.isEmpty && reason != label { parts.append(reason) }
        } else if let sample, host.enabled {
            parts.append(Format.sampleAge(sample.timestamp, now: date))
        }
        return parts.joined(separator: " · ")
    }
    private var statusLine: some View {
        SurfaceTimeline(interval: 1) { context in
            let text = statusText(at: context.date)
            HStack(spacing: 6) {
                if !compact && host.id != "local" && title != host.target && !host.target.isEmpty {
                    Text(host.target).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle).help(host.target).layoutPriority(-1)
                }
                Circle().fill(statusColor(status(at: context.date))).frame(width: 6, height: 6).accessibilityHidden(true)
                Text(text).foregroundStyle(.secondary).lineLimit(1).truncationMode(.tail).help(text)
            }.font(AppFont.secondary)
        }
    }
    @ViewBuilder private var addressChips: some View {
        if let addresses = result?.sample?.addresses, !addresses.isEmpty { HostAddressChips(addresses: addresses) }
    }
    /// One refresh per card, as an icon; the card's status is text, never a button.
    @ViewBuilder private var cardActions: some View {
        if host.enabled, result?.error != nil {
            Button(L("查看原因")) { withMotion(.expand) { showingReason.toggle() } }.buttonStyle(.aieyesTinted).font(AppFont.secondary)
                .accessibilityLabel(L("查看原因") + " · " + title)
        }
        Button(L("监控设置"), action: onSettings).font(AppFont.secondary).accessibilityLabel(title + L("的监控设置"))
        if host.enabled {
            Button(action: onRefresh) {
                if compact { Image(systemName: "arrow.clockwise") }
                else { Label(L("刷新此机"), systemImage:"arrow.clockwise") }
            }.font(AppFont.secondary)
                .help(L("立即采样这台主机")).accessibilityLabel(L("立即采样这台主机") + " · " + title)
        }
    }
    @ViewBuilder private var reason: some View {
        if showingReason, let error = result?.error { ErrorNotice(message: error).font(AppFont.secondary).foregroundStyle(Palette.warn).transition(.opacity) }
    }
    /// No reading yet (awaiting, failed or paused): one row of name, status and actions; errors expand below.
    private var compactCard: some View {
        Surface(spacing: 6, padding: 12) {
            HStack(spacing: 10) {
                Image(systemName: "server.rack").font(.system(size: DesignTokens.fontPanelTitle)).foregroundStyle(Palette.accent)
                VStack(alignment: .leading, spacing: 3) {
                    Text(title).font(AppFont.section).lineLimit(1).help(title)
                    if !compact { statusLine }
                }.layoutPriority(1)
                Spacer(minLength: 8)
                cardActions
            }
            // The panel is too narrow to share the row with the actions.
            if compact { statusLine }
            reason
        }.accessibilityElement(children: .contain).accessibilityIdentifier("server.compact." + host.id)
    }
    private var fullCard: some View {
        Surface(spacing: 8, padding: 12) {
            HStack(spacing: 8) {
                HStack(spacing: 10) {
                    Image(systemName: "server.rack").font(.system(size: DesignTokens.fontPanelTitle)).foregroundStyle(Palette.accent)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(title).font(AppFont.section).lineLimit(1).help(title)
                        if !compact { statusLine; addressChips }
                    }
                    Spacer(minLength: 0)
                }
                cardActions
            }
            // The panel is too narrow to share the row with the actions.
            if compact { VStack(alignment: .leading, spacing: 4) { statusLine; addressChips } }
            if !expanded { reason }
            ServerResourceSummary(host: host, sample: result?.sample, trend: trend, expanded: expanded)
                .opacity(host.enabled ? 1 : 0.65)
            Button { withMotion(.expand) { expanded.toggle() } } label: {
                HStack {
                    Label(L("设备明细"), systemImage: expanded ? "chevron.down" : "chevron.right").fixedSize()
                    Spacer(minLength: 4)
                    if let sample = result?.sample { foldedFacts(sample) }
                }.font(AppFont.secondary).contentShape(Rectangle())
            }.buttonStyle(.plain)
            if expanded {
                if let sample = result?.sample {
                    VStack(alignment: .leading, spacing: 16) {
                        if host.metrics.contains("cpu"), let rows = sample.cpu {
                            let cpus = host.selectedDevices("cpu", rows)
                            LazyMetricDisclosure(key: metricKey("cpu")) {
                                ForEach(cpus.filter { $0.id != "cpu" }) { cpu in
                                    VStack(spacing: 4) {
                                        metricRow(cpu.id, Format.percent(cpu.utilization))
                                        ResourceBar(percent: cpu.utilization)
                                    }.padding(.vertical, 3)
                                }
                                if host.shows("cpuTimes"), let cpu = cpus.first(where: { $0.id == "cpu" }) { metricRow("user / system", "\(Format.percent(cpu.userPercent)) / \(Format.percent(cpu.systemPercent))"); metricRow("iowait / steal", "\(Format.percent(cpu.iowaitPercent)) / \(Format.percent(cpu.stealPercent))") }
                            } label: { MetricHeading(icon: "cpu", title: L("CPU 明细"), value: "") }
                        }
                        if host.metrics.contains("memory"), let m = sample.memory {
                            LazyMetricDisclosure(key: metricKey("memory")) {
                                metricRow(L("可用"), Format.bytes(m.available)); if host.shows("memoryCache") { metricRow(L("缓存 / Buffer"), "\(Format.bytes(m.cached)) / \(Format.bytes(m.buffers))") }
                                if host.shows("swap") { metricRow("Swap", "\(Format.bytes(m.swapUsed)) / \(Format.bytes(m.swapTotal))"); ResourceBar(percent: Format.capacityPercent(m.swapUsed, m.swapTotal)) }
                            } label: { MetricHeading(icon: "memorychip", title: L("内存明细"), value: "") }
                        }
                        if host.metrics.contains("filesystems"), let rows = sample.filesystems {
                            let filesystems = host.selectedDevices("filesystems", rows)
                            LazyMetricDisclosure(key: metricKey("filesystems")) {
                                ForEach(filesystems) { fs in VStack(alignment: .leading, spacing: 4) {
                                    Text(fs.id).font(AppFont.secondary).lineLimit(1).truncationMode(.middle).help(fs.id)
                                    if host.shows("fsAvailable") { metricRow(L("可用"), Format.bytes(fs.available)) }
                                    if host.shows("fsType") { metricRow(fs.device ?? "", fs.type ?? "") }
                                    if host.shows("inodes"), let total = fs.inodes, let free = fs.inodesFree, total > 0 { metricRow("inode", Format.percent((total - free) / total * 100)) }
                                }.padding(.vertical, 4) }
                            } label: { MetricHeading(icon: "internaldrive", title: L("文件系统"), value: L("{0} 个挂载点" , filesystems.count)) }
                        }
                        if host.metrics.contains("disk"), let rows = sample.disk {
                            let disks = host.selectedDevices("disk", rows)
                            LazyMetricDisclosure(key: metricKey("disk")) {
                                ForEach(disks) { disk in VStack(spacing: 4) { metricRow(disk.id, L("读 {0}" , Format.speed(disk.readBytesPerSecond))); metricRow("", L("写 {0}" , Format.speed(disk.writeBytesPerSecond))); if host.shows("diskIops") { metricRow(L("IOPS 读 / 写"), "\(disk.readIops.map(Format.compact) ?? "—") / \(disk.writeIops.map(Format.compact) ?? "—")") }; if host.shows("diskBusy") { metricRow(L("忙碌率"), Format.percent(disk.busyMsPerSecond.map { min(100, max(0, $0 / 10)) })); ResourceBar(percent: disk.busyMsPerSecond.map { $0 / 10 }) } }.padding(.vertical, 3) }
                            } label: { MetricHeading(icon: "arrow.left.arrow.right", title: L("磁盘 I/O"), value: L("{0} 个设备" , disks.count)) }
                        }
                        if host.metrics.contains("network"), let rows = sample.network {
                            let networks = host.selectedDevices("network", rows)
                            LazyMetricDisclosure(key: metricKey("network")) {
                                ForEach(networks) { net in VStack(spacing: 4) {
                                    metricRow(net.id, "↓ \(Format.speed(net.rxBytesPerSecond))")
                                    metricRow("", "↑ \(Format.speed(net.txBytesPerSecond))")
                                    if host.shows("networkTotals") { metricRow(L("累计流量"), "↓ \(Format.bytes(net.rxBytes)) · ↑ \(Format.bytes(net.txBytes))") }
                                    if host.shows("networkErrors") { metricRow(L("错误 / 丢包"), "\(Format.counterTotal(net.rxErrors, net.txErrors)) / \(Format.counterTotal(net.rxDrops, net.txDrops))") }
                                }.padding(.vertical, 3) }
                            } label: { MetricHeading(icon: "network", title: L("网络"), value: L("{0} 个网卡" , networks.count)) }
                        }
                        ForEach(sample.errors.keys.filter { host.metrics.contains($0) }.sorted(), id: \.self) { key in metricRow(["gpu":"GPU", "cpu":"CPU", "memory":L("内存"), "filesystems":L("文件系统"), "disk":L("磁盘 I/O"), "network":L("网络")][key] ?? key, L("采集失败")) }
                        Text(L("负载 ") + (sample.load.isEmpty ? "—" : sample.load.map { String(format: "%.2f", $0) }.joined(separator: " / "))).font(AppFont.secondary).foregroundStyle(.secondary)
                    }.padding(.top, 14)
                } else if host.enabled { Text(L(result?.error == nil ? L("等待首次采样") : L("连接失败"))).font(AppFont.secondary).foregroundStyle(.secondary).padding(.top, 10) }
                if let error = result?.error { ErrorNotice(message: error).font(AppFont.secondary).foregroundStyle(Palette.warn).padding(.top, 6) }
            }
            if !host.enabled, let sample = result?.sample {
                Text(L("采样 ") + Format.date(sample.timestamp) + L(" · 已暂停，保留旧读数")).font(AppFont.secondary).foregroundStyle(.secondary)
            }
        }
    }
    private func foldedFacts(_ sample: MetricSample) -> some View {
        var alerts: [String] = []
        if host.metrics.contains("gpu"), host.shows("gpuThermals"), let peak = host.selectedDevices("gpu", sample.gpu).compactMap(\.temperature).max(), peak >= 85 { alerts.append(String(format: "GPU %.0f°C", peak)) }
        if host.metrics.contains("memory"), host.shows("swap"), let m = sample.memory, let percent = Format.capacityPercent(m.swapUsed,m.swapTotal), percent >= 80 { alerts.append(String(format: "Swap %.0f%%", percent)) }
        if host.metrics.contains("filesystems"), host.shows("inodes"), host.selectedDevices("filesystems", sample.filesystems).contains(where: { fs in
            guard let total = fs.inodes, total > 0, let free = fs.inodesFree else { return false }
            return free <= total * 0.1
        }) { alerts.append("inode ≥ 90%") }
        if host.metrics.contains("network"), host.shows("networkErrors"), host.selectedDevices("network", sample.network).contains(where: { ($0.rxDrops ?? 0) > 0 || ($0.txDrops ?? 0) > 0 }) { alerts.append(L("丢包")) }
        return FlowLayout(spacing: 5) {
            if let load = sample.load.first { Text(L("负载 {0}", String(format: "%.2f", load))).foregroundStyle(.secondary) }
            if host.shows("uptime"), let uptime = sample.uptime { Text(L("连续运行 ") + Format.uptime(uptime)).foregroundStyle(.secondary) }
            ForEach(alerts, id: \.self) { alert in
                Text(alert).foregroundStyle(Palette.warn).padding(.horizontal, 6).padding(.vertical, 2).background(Palette.warn.opacity(0.1), in: Capsule())
            }
        }
    }
    private func status(at date: Date) -> String {
        if !host.enabled { return L("已暂停") }
        if result?.error != nil { return L("连接失败") }
        guard let sample = result?.sample else { return L("等待采样") }
        if date.timeIntervalSince1970 - sample.timestamp > staleAfter { return L("数据已延迟") }
        return sample.errors.isEmpty ? L("正常") : L("部分采集失败")
    }
    private func metricKey(_ group: String) -> String { (compact ? "panel." : "detail.") + host.id + ":" + group }
    private func metricRow(_ key: String, _ value: String) -> some View { HStack { Text(key).lineLimit(1).truncationMode(.middle); Spacer(minLength: 8); Text(value).monospacedDigit() }.font(AppFont.secondary).foregroundStyle(.secondary).padding(.vertical, 2) }
}
struct LazyMetricDisclosure<Content: View, Label: View>: View {
    @AppStorage private var expanded: Bool
    @ViewBuilder var content: () -> Content
    @ViewBuilder var label: () -> Label
    init(key: String, @ViewBuilder content: @escaping () -> Content, @ViewBuilder label: @escaping () -> Label) {
        _expanded = AppStorage(wrappedValue: false, NativePanelKey.Prefix.metric.rawValue + key)
        self.content = content; self.label = label
    }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        VStack(alignment: .leading) {
            DisclosureGroup(isExpanded: $expanded) { EmptyView() } label: { label() }
            if expanded { LazyVStack(alignment: .leading, spacing: 4) { content() } }
        }
    }
}
struct MetricHeading: View {
    var icon: String, title: String, value: String
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        HStack(spacing: 8) { Image(systemName: icon).frame(width: 15).foregroundStyle(.secondary); Text(title); Spacer(); Text(value).monospacedDigit().foregroundStyle(.secondary).numericTransition(value: value) }.font(.system(size: DesignTokens.fontSecondary, weight: DesignTokens.weightMedium))
    }
}

private struct HoveredVRAM: Hashable {
    let userID: String, gpuID: String
}
private struct VRAMSegmentAnchorsKey: PreferenceKey {
    static var defaultValue: [HoveredVRAM: Anchor<CGRect>] { [:] }
    static func reduce(value: inout [HoveredVRAM: Anchor<CGRect>], nextValue: () -> [HoveredVRAM: Anchor<CGRect>]) {
        value.merge(nextValue(), uniquingKeysWith: { _, new in new })
    }
}
private struct VRAMUserHoverCard: View {
    let detail: GPUVRAMUserDetail, gpuID: String, tint: Color
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 6) {
                Circle().fill(tint).frame(width: DesignTokens.chartLegendDot, height: DesignTokens.chartLegendDot)
                Text(verbatim: detail.label).font(AppFont.secondary).fontWeight(.semibold).lineLimit(2)
                Spacer(minLength: 4)
                Text(detail.amount).foregroundStyle(.secondary).fixedSize()
            }
            Divider()
            ForEach(detail.gpus) { row in
                let current = row.id == gpuID
                HStack(spacing: 8) {
                    Text(verbatim: "GPU " + row.id).lineLimit(1)
                    Spacer(minLength: 0)
                    Text(row.amount).fixedSize()
                    Text(row.percentText).frame(minWidth: 44, alignment: .trailing).foregroundStyle(current ? Color.primary : .secondary)
                }.fontWeight(current ? .medium : .regular).padding(.horizontal, 5).padding(.vertical, 2)
                    .background(tint.opacity(current ? 0.14 : 0), in: RoundedRectangle(cornerRadius: DesignTokens.radiusControl))
            }
        }.font(AppFont.caption).monospacedDigit().padding(11)
            .background(.regularMaterial, in: RoundedRectangle(cornerRadius: DesignTokens.radiusOverlay))
            .overlay(RoundedRectangle(cornerRadius: DesignTokens.radiusOverlay).strokeBorder(Palette.cardBorder.opacity(scheme == .dark ? 0.45 : 0.35)))
            .shadow(color: .black.opacity(scheme == .dark ? 0.45 : 0.16), radius: 14, y: 6)
    }
}

struct ServerResourceSummary: View {
    var host: Host, sample: MetricSample?
    /// Minute history behind the sparklines.
    var trend = HostTrend()
    var expanded = false
    @AppStorage("appearance.chartPalette") private var chartPalette = "classic"
    @AppStorage("appearance.chartContrast") private var chartContrast = "high"
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    @State private var hoveredBar: HoveredVRAM?
    @State private var hoveredLabel: HoveredVRAM?
    private var activeVRAMHover: HoveredVRAM? { hoveredBar ?? hoveredLabel }
    var body: some View {
        let _ = interfaceLanguage
        let gpus = host.selectedDevices("gpu", sample?.gpu)
        let reported = sample?.gpu ?? []
        let breakdown = GPUVRAMBreakdown.build(reported: reported, visible: gpus, showMemory: host.shows("gpuMemory"), highVramHost: sample?.highVramHost)
        let _ = Palette.registerGPUUsers(breakdown?.users.compactMap(\.user) ?? [])
        VStack(alignment: .leading, spacing: 10) {
            Grid(alignment: .topLeading, horizontalSpacing: 10) {
                GridRow {
                    if host.metrics.contains("cpu") {
                        ResourceBlock(title: "CPU", percent: sample?.cpu?.first { $0.id == "cpu" }?.utilization, category: "cpu", trend: trend.series(.cpu))
                    }
                    if host.metrics.contains("memory") {
                        ResourceBlock(title: L("内存"), percent: Format.capacityPercent(sample?.memory?.used, sample?.memory?.total), category: "memory", detail: sample?.memory == nil ? "" : Format.capacityPair(sample?.memory?.used, sample?.memory?.total), trend: trend.series(.memory))
                    }
                }
            }.fixedSize(horizontal: false, vertical: true)
            if host.metrics.contains("gpu") {
                let gpuTrend = trend.series(.gpu)
                if reported.count > 1, !gpus.isEmpty, reported.contains(where: { $0.utilization != nil }) { busiestGPUTrend(gpuTrend) }
                gpuGrid(gpus, single: reported.count == 1, gpuTrend: gpuTrend, breakdown: breakdown)
            }
            if host.metrics.contains("filesystems") {
                let filesystems = host.selectedDevices("filesystems", sample?.filesystems)
                if !filesystems.isEmpty { VStack(alignment: .leading, spacing: 6) {
                    Text(L("文件系统")).font(AppFont.secondary).foregroundStyle(.secondary)
                    BalancedGridLayout(minimumWidth: 290, spacing: 9) {
                        ForEach(filesystems) { fs in ResourceStrip(title: fs.id, percent: Format.capacityPercent(fs.used, fs.total), detail: Format.capacityPair(fs.used, fs.total), tint: Palette.category("storage")) }
                    }
                }.padding(10).background(Palette.category("storage").opacity(Palette.tintSurfaceOpacity), in: RoundedRectangle(cornerRadius: DesignTokens.radiusOverlay)) }
            }
            if host.metrics.contains("network") {
                let networks = host.selectedDevices("network", sample?.network)
                if let net = networks.first(where: { $0.id.range(of: #"^(?:vEthernet|Hyper-V|Loopback|Virtual|VMware|utun|awdl|llw|bridge|docker|veth|tun|tap)"#, options: [.regularExpression, .caseInsensitive]) == nil }) ?? networks.first {
                    HStack {
                        Text(net.id).lineLimit(1)
                        Spacer()
                        let speed = "↓ " + Format.speed(net.rxBytesPerSecond) + " · ↑ " + Format.speed(net.txBytesPerSecond)
                        Text(speed).monospacedDigit().numericTransition(value: speed)
                    }.font(AppFont.caption).padding(10)
                        .background(Palette.category("network").opacity(Palette.tintSurfaceOpacity), in: RoundedRectangle(cornerRadius: DesignTokens.radiusOverlay))
                }
            }
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 14) { missingResources }
                VStack(alignment: .leading, spacing: 4) { missingResources }
            }.font(AppFont.caption).foregroundStyle(.secondary)
        }.frame(maxWidth: .infinity, alignment: .leading)
        .overlayPreferenceValue(VRAMSegmentAnchorsKey.self) { anchors in
            if let active = activeVRAMHover, let anchor = anchors[active], let detail = breakdown?.byUser[active.userID] {
                GeometryReader { proxy in
                    let rect = proxy[anchor]
                    let width = min(240, proxy.size.width)
                    let x = min(max(width / 2, rect.midX), proxy.size.width - width / 2)
                    let above = rect.minY >= 72 + CGFloat(detail.gpus.count) * 24
                    Color.clear.frame(width: 1, height: 1)
                        .overlay(alignment: above ? .bottom : .top) {
                            VRAMUserHoverCard(detail: detail, gpuID: active.gpuID, tint: userColor(detail.user))
                                .frame(width: width).fixedSize(horizontal: false, vertical: true)
                        }
                        .position(x: x, y: above ? rect.minY - 10 : rect.maxY + 28)
                }.allowsHitTesting(false).zIndex(100)
            }
        }
        .onChange(of: breakdown?.byGPU.mapValues { $0.map(\.id) }) { _, ids in
            if let hit = hoveredBar, ids?[hit.gpuID]?.contains(hit.userID) != true { hoveredBar = nil }
            if let hit = hoveredLabel, ids?[hit.gpuID]?.contains(hit.userID) != true { hoveredLabel = nil }
        }
        .onDisappear { hoveredBar = nil; hoveredLabel = nil }
    }
    private func userColor(_ user: String?) -> Color {
        user.map { Palette.gpuUser($0, preset: chartPalette, contrast: chartContrast) } ?? Palette.otherModels
    }
    private func gpuGrid(_ gpus: [DeviceMetric], single: Bool, gpuTrend: TrendSeries, breakdown: GPUVRAMBreakdown?) -> some View {
        BalancedGridLayout(minimumWidth: 290, spacing: 10) {
            ForEach(gpus) { gpu in
                let parts = breakdown?.byGPU[gpu.id]
                VStack(alignment: .leading, spacing: 6) {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text("GPU " + gpu.id).fontWeight(.medium).fixedSize()
                        Text(gpu.name ?? "—").foregroundStyle(.secondary).lineLimit(1).help(gpu.name ?? "—")
                        if host.shows("gpuThermals") {
                            let temp = gpu.temperature.map { String(format: "%.0f°C", $0) }
                            let power = gpu.powerWatts.map { String(format: "%.0f W", $0) }
                            Text([temp,power].compactMap { $0 }.joined(separator: " · ")).font(AppFont.caption).fixedSize()
                                .foregroundStyle((gpu.temperature ?? 0) >= 85 ? Color.red : Color.secondary)
                        }
                        if single, gpuTrend.hasLine {
                            Spacer(minLength: 0)
                            // The line sits on the text line, so the header keeps its height; the end labels hang below it.
                            TrendLine(series: gpuTrend, tint: Palette.category("gpu"), axis: true).frame(width: 96).alignmentGuide(.firstTextBaseline) { _ in TrendLine.compactHeight - 3 }
                        }
                    }.font(AppFont.secondary)
                    // The full label first, then the short one; narrow cards stack the strips instead of truncating.
                    ViewThatFits(in: .horizontal) {
                        gpuMetrics(gpu, parts: parts, title: L("利用率"))
                        gpuMetrics(gpu, parts: parts, title: L("利用"))
                        VStack(alignment: .leading, spacing: 6) { gpuUtilization(gpu, title: L("利用率")); gpuMemory(gpu, parts: parts) }
                    }

                }.frame(maxWidth: .infinity, alignment: .leading).padding(10).background(Palette.category("gpu").opacity(Palette.tintSurfaceOpacity), in: RoundedRectangle(cornerRadius: DesignTokens.radiusOverlay))
            }
        }
    }
    /// The row keeps its place from the first sample on; a dash stands in until two minutes join.
    private func busiestGPUTrend(_ series: TrendSeries) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Text(L("GPU 最高利用率 · 近 60 分钟")).font(AppFont.caption).foregroundStyle(.secondary).fixedSize()
            Spacer(minLength: 4)
            if series.hasLine { TrendLine(series: series, tint: Palette.category("gpu"), axis: true).frame(minWidth: TrendLine.axisMinimumWidth, maxWidth: 180).layoutPriority(1) }
            else { Text("—").font(AppFont.caption).foregroundStyle(.tertiary) }
        }.frame(minHeight: TrendLine.compactHeight)
    }
    private func gpuUtilization(_ gpu: DeviceMetric, title: String) -> some View {
        ResourceStrip(title: title, percent: gpu.utilization, tint: Palette.category("gpu"), warnHigh: false, accessibilityTitle: L("利用率"))
    }
    @ViewBuilder private func gpuMemory(_ gpu: DeviceMetric, parts: [GPUVRAMSegment]?) -> some View {
        if host.shows("gpuMemory") {
            ResourceStrip(title: L("显存"), percent: Format.capacityPercent(gpu.memoryUsedMiB, gpu.memoryTotalMiB),
                          detail: gpu.memoryUsedMiB == nil && (gpu.memoryTotalMiB ?? 0) <= 0 ? L("暂无读数") : Format.capacityPair(gpu.memoryUsedMiB.map { $0 * 1048576 }, gpu.memoryTotalMiB.map { $0 * 1048576 }), tint: Palette.category("gpu"),
                          segments: parts?.map { barSegment($0, gpuID: gpu.id) },
                          tooltipDetail: parts?.map(\.title).joined(separator: "\n"))
        }
    }
    private func barSegment(_ part: GPUVRAMSegment, gpuID: String) -> ResourceBarSegment {
        let hit = HoveredVRAM(userID: part.id, gpuID: gpuID)
        return ResourceBarSegment(id: part.id, user: part.user, label: part.label, start: part.start, fraction: part.fraction,
                                  color: userColor(part.user), gpuID: gpuID, activeID: activeVRAMHover?.userID,
                                  hoverBar: { inside in
            if inside { hoveredBar = hit } else if hoveredBar == hit { hoveredBar = nil }
        }, hoverLabel: { inside in
            if inside { hoveredLabel = hit } else if hoveredLabel == hit { hoveredLabel = nil }
        })
    }
    /// Utilization sized to its own label so it never truncates; the memory strip takes the rest.
    private func gpuMetrics(_ gpu: DeviceMetric, parts: [GPUVRAMSegment]?, title: String) -> some View {
        HStack(alignment: .top, spacing: 12) {
            gpuUtilization(gpu, title: title).frame(minWidth: 86).fixedSize(horizontal: true, vertical: false)
            gpuMemory(gpu, parts: parts)
        }
    }
    @ViewBuilder private var missingResources: some View {
        if host.metrics.contains("gpu"), host.selectedDevices("gpu", sample?.gpu).isEmpty { Text(sample?.gpu == nil ? "GPU —" : L("GPU 无已选设备")) }
        if host.metrics.contains("filesystems"), host.selectedDevices("filesystems", sample?.filesystems).isEmpty { Text(sample?.filesystems == nil ? L("存储 —") : L("无已选挂载点")) }
        if host.metrics.contains("network"), host.selectedDevices("network", sample?.network).isEmpty { Text(sample?.network == nil ? L("网络 —") : L("无已选网卡")) }
    }
}

struct ResourceBlock: View {
    var title: String, percent: Double?, category: String
    var detail = ""
    /// The last hour of this reading, drawn between the title and the value.
    var trend: TrendSeries? = nil
    private var value: Double? { percent.flatMap { $0.isFinite ? min(100, max(0, $0)) : nil } }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        VStack(alignment: .leading, spacing: 4) {
            if let trend, trend.hasLine {
                // The widest sparkline that leaves the title and the value whole; none on a tile too narrow for one.
                ViewThatFits(in: .horizontal) { header(trend, width: 120); header(trend, width: 76); header(trend, width: 44); header(nil, width: 0) }
            } else { header(nil, width: 0) }
            ResourceBar(percent: value, tint: Palette.category(category))
            if !detail.isEmpty { Text(detail).font(AppFont.caption).foregroundStyle(.secondary).monospacedDigit().numericTransition(value: detail) }
        }.padding(.horizontal, 10).padding(.vertical, 8).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .background(Palette.category(category).opacity(Palette.tintSurfaceOpacity), in: RoundedRectangle(cornerRadius: DesignTokens.radiusOverlay))
            .overlay(RoundedRectangle(cornerRadius: DesignTokens.radiusOverlay).strokeBorder(Palette.category(category).opacity(DesignTokens.controlBorderOpacity)))
            .accessibilityElement(children: .combine)
    }
    private func header(_ trend: TrendSeries?, width: CGFloat) -> some View {
        // Title and value share the line's row; the window's end labels sit under the line.
        HStack(alignment: .top, spacing: 6) {
            Text(title).font(AppFont.caption).lineLimit(1).fixedSize().frame(height: 24)
            if let value, value >= 90 { Image(systemName: "exclamationmark.triangle").font(AppFont.caption).foregroundStyle(Palette.danger).help(L("高负载")).accessibilityLabel(L("高负载")).frame(height: 24) }
            Spacer(minLength: 4)
            if let trend { TrendLine(series: trend, tint: Palette.category(category), height: TrendLine.tileHeight, axis: width >= TrendLine.axisMinimumWidth).frame(width: width).padding(.top, 2) }
            valueText.frame(height: 24)
        }
    }
    /// A missing sample is a placeholder dash in a quiet tone, not a reading in the category color.
    @ViewBuilder private var valueText: some View {
        let font = Font.system(size: DesignTokens.fontPanelTitle, weight: DesignTokens.weightStrong)
        if let value {
            let label = String(format: "%.0f%%", value)
            Text(label).font(font).monospacedDigit().foregroundStyle(value >= 90 ? Palette.danger : Palette.category(category)).numericTransition(value: label)
        } else { Text("—").font(font).foregroundStyle(.tertiary) }
    }
}

/// Only the strip heading determines the ideal width for ViewThatFits. Once the
/// card has a width, wrap whole labels independently of the colored segments.
private struct VRAMUserLabelFlow: Layout {
    var horizontalSpacing: CGFloat = 10, verticalSpacing: CGFloat = 3

    private func frames(_ subviews: Subviews, width: CGFloat) -> [CGRect] {
        var x: CGFloat = 0, y: CGFloat = 0, rowHeight: CGFloat = 0
        return subviews.map { view in
            let ideal = view.sizeThatFits(.unspecified)
            let itemWidth = min(ideal.width, width)
            if x > 0 && x + itemWidth > width {
                x = 0
                y += rowHeight + verticalSpacing
                rowHeight = 0
            }
            let frame = CGRect(x: x, y: y, width: itemWidth, height: ideal.height)
            x = frame.maxX + horizontalSpacing
            rowHeight = max(rowHeight, ideal.height)
            return frame
        }
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard let width = proposal.width, width.isFinite, width > 0 else { return .zero }
        let height = frames(subviews, width: width).map(\.maxY).max() ?? 0
        return CGSize(width: width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (view, frame) in zip(subviews, frames(subviews, width: bounds.width)) {
            view.place(at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY),
                       anchor: .topLeading, proposal: ProposedViewSize(frame.size))
        }
    }
}

struct ResourceStrip: View {
    var title: String, percent: Double?
    var detail = ""
    var tint: Color = Palette.accent
    var warnHigh = true
    /// Spoken and tooltip title when the visible one is abbreviated.
    var accessibilityTitle: String? = nil
    var segments: [ResourceBarSegment]? = nil
    var tooltipDetail: String? = nil
    private var fullTitle: String { accessibilityTitle ?? title }
    private var tooltip: String { fullTitle + " " + label + (tooltipDetail.map { "\n" + $0 } ?? "") }
    private var highLoad: Bool { warnHigh && (value ?? 0) >= 90 }
    private var value: Double? { percent.flatMap { $0.isFinite ? min(100, max(0, $0)) : nil } }
    private var label: String {
        guard let value else { return detail.isEmpty ? "—" : detail }
        return (detail.isEmpty ? "" : detail + " · ") + String(format: "%.0f%%", value)
    }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        let strip = VStack(spacing: 3) {
            HStack(spacing: 5) {
                Text(title).font(AppFont.secondary).lineLimit(1).truncationMode(.middle)
                Spacer(minLength: 0)
                if highLoad { Image(systemName: "exclamationmark.triangle").font(.system(size: DesignTokens.fontCaption)).foregroundStyle(Palette.danger) }
                Text(label).font(.system(size: DesignTokens.fontCaption)).monospacedDigit().lineLimit(1).fixedSize().foregroundStyle(highLoad ? Palette.danger : Color.primary).numericTransition(value: label)
            }.frame(height: 17)
            if let segments, !segments.isEmpty {
                ResourceBar(percent: value, tint: tint, segments: segments)
                let named = segments.filter { $0.user != nil }
                if !named.isEmpty { userLabels(named) }
            } else {
                ResourceBar(percent: value, tint: tint)
            }
        }.frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .ignore).accessibilityLabel(tooltip + (highLoad ? L("，高负载") : ""))
        if segments?.isEmpty == false { strip } else { strip.help(tooltip) }
    }
    private func userLabels(_ named: [ResourceBarSegment]) -> some View {
        VRAMUserLabelFlow {
            ForEach(named) { part in
                HStack(spacing: 4) {
                    Circle().fill(part.color).frame(width: 6, height: 6).scaleEffect(part.matched ? 1.25 : 1)
                    Text(verbatim: part.label).font(AppFont.caption).lineLimit(1).truncationMode(.tail)
                        .fontWeight(part.matched ? .medium : .regular)
                        .foregroundStyle(part.matched ? Color.primary : .secondary)
                }
                .opacity(part.dimmed ? 0.28 : 1)
                .contentShape(Rectangle())
                .onHover(perform: part.hoverLabel)
            }
        }.padding(.top, 2)
    }
}

struct ResourceBarSegment: Identifiable {
    let id: String, user: String?, label: String, start: Double, fraction: Double, color: Color
    let gpuID: String, activeID: String?
    let hoverBar: (Bool) -> Void, hoverLabel: (Bool) -> Void
    var matched: Bool { id == activeID }
    var dimmed: Bool { activeID != nil && !matched }
}
struct ResourceBar: View {
    var percent: Double?
    var tint: Color? = nil
    var segments: [ResourceBarSegment]? = nil
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        GeometryReader { proxy in
            ZStack(alignment: .leading) {
                Capsule().fill(.primary.opacity(DesignTokens.progressTrackOpacity))
                if let percent, percent.isFinite {
                    let width = proxy.size.width * min(1, max(0, percent / 100))
                    if let segments, !segments.isEmpty {
                        ForEach(segments) { part in
                            let x = proxy.size.width * part.start
                            let gap: CGFloat = part.id == segments.last?.id ? 0 : 1
                            let w = max(0, min(proxy.size.width - x, max(2, proxy.size.width * part.fraction - gap)))
                            RoundedRectangle(cornerRadius: 2).fill(part.color)
                                .frame(width: w, height: 6)
                                .scaleEffect(x: 1, y: part.matched ? 1.55 : 1)
                                .shadow(color: part.color.opacity(part.matched ? 0.65 : 0), radius: 3)
                                .opacity(part.dimmed ? 0.22 : 1)
                                .anchorPreference(key: VRAMSegmentAnchorsKey.self, value: .bounds) {
                                    [HoveredVRAM(userID: part.id, gpuID: part.gpuID): $0]
                                }
                                .frame(height: 14).contentShape(Rectangle()).onHover(perform: part.hoverBar)
                                .offset(x: x).zIndex(part.matched ? 2 : 0)
                        }
                    } else {
                        Capsule().fill(tint ?? Palette.accent).frame(width: width)
                    }
                }
            }
            .frame(width: proxy.size.width, height: proxy.size.height, alignment: .leading)
        }.frame(height: segments?.isEmpty == false ? 6 : DesignTokens.progressHeight)
            .motion(.slow, value: percent)
            .accessibilityLabel(percent.map { Format.percent($0) } ?? L("暂无数据"))
    }
}

/// Remaining share of a quota window: neutral while healthy, warn or danger as it runs low, and a
/// warning symbol under 10% so the state never depends on color alone.
struct QuotaRemainingText: View {
    var used: Double
    var prefix = true
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage
        let remaining = Format.percent(max(0, 100 - used))
        HStack(spacing: 3) {
            if Palette.quotaCritical(used) { Image(systemName: "exclamationmark.triangle").accessibilityHidden(true) }
            Text((prefix ? L("剩余 ") : "") + remaining).monospacedDigit().numericTransition(value: remaining)
        }.foregroundStyle(Palette.quota(used))
    }
}

/// Skeleton rows for cards that are still waiting for their first reading.
struct LoadingPlaceholder: ViewModifier {
    var active: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.surfaceActive) private var surfaceActive
    func body(content: Content) -> some View {
        let placeholder = content.redacted(reason: .placeholder).accessibilityHidden(true).allowsHitTesting(false)
        // A slow, shallow pulse while a request is in flight; Reduce Motion keeps the static skeleton.
        if active && surfaceActive && !reduceMotion {
            placeholder.phaseAnimator([1.0, 0.5]) { view, opacity in view.opacity(opacity) } animation: { _ in .easeInOut(duration: 0.9) }
        } else { placeholder }
    }
}

// Apply native overlay scrollers only to the enclosing scroll view, without changing system preferences.
struct OverlayScrollStyle: NSViewRepresentable {
    final class Anchor: NSView {
        override func viewDidMoveToWindow() { super.viewDidMoveToWindow(); configure() }
        private var configurationPending = false
        func configure() {
            guard !configurationPending else { return }
            configurationPending = true
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                self.configurationPending = false
                func findScroll(_ view: NSView) -> NSScrollView? {
                    if let scroll = view as? NSScrollView { return scroll }
                    return view.subviews.lazy.compactMap(findScroll).first
                }
                guard let scroll = self.enclosingScrollView ?? self.superview.flatMap(findScroll) ?? self.superview?.superview.flatMap(findScroll) else { return }
                // Scroller style and visibility follow System Settings ("Show scroll bars").
                if scroll.drawsBackground { scroll.drawsBackground = false }
            }
        }
    }
    func makeNSView(context: Context) -> Anchor { Anchor() }
    func updateNSView(_ view: Anchor, context: Context) { view.configure() }
}

private struct AnalysisQueryNotice: View {
    @SurfaceModel var model: AppModel
    var body: some View {
        if model.dashboardPending {
            if let applied = model.appliedAnalysisFilters, applied != model.analysisFilters {
                Text(L("正在更新，仍显示上一结果：") + model.appliedScope).font(AppFont.secondary)
            }
        } else if let error = model.analysisError {
            VStack(alignment: .leading, spacing: 6) {
                if model.appliedAnalysisFilters != nil {
                    Text(L("更新失败，仍显示上一结果：") + model.appliedScope)
                        .foregroundStyle(Palette.warn).fixedSize(horizontal: false, vertical: true)
                }
                ErrorNotice(message: error)
                HStack {
                    Button(L("重试")) { Task { await model.reload() } }
                    if let applied = model.appliedAnalysisFilters, applied != model.analysisFilters {
                        Button(L("恢复已应用筛选")) { model.updateFilters(applied, scope: "analysis", resetDependents: false) }
                    }
                }
            }.font(AppFont.secondary)
        }
    }
}

struct RefreshIndicator: View {
    @SurfaceModel var model: AppModel
    let key: String
    @State private var showing = false
    @State private var completions = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private var failures: [ActionFailure] { model.actionFailures.filter { !$0.dismissed && ($0.action == key || (key == "scan" && $0.action == "prices")) } }
    private var hasError: Bool { model.actionFailures.contains { $0.action == key || (key == "scan" && $0.action == "prices") } || (key == "scan" && model.dashboardError != nil) }
    private var statusLabel: String {
        L("{0}状态 · {1}；点击查看详情", model.refreshLabel(key), model.refreshStates[key]?.busy == true ? L("进行中") : hasError ? L("部分失败") : model.refreshStates[key]?.succeededAt != nil ? L("已更新") : L("尚未刷新"))
    }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    private var busy: Bool { model.refreshStates[key]?.busy == true || (key == "scan" && model.dashboardPending) }
    /// A status dot and the age of the last success, or what is happening instead. The text keeps
    /// the popover behind it, so the age is never mistaken for a refresh button. Every state is laid
    /// out underneath, so the title row keeps one width while the age ticks and refreshes come and go.
    @ViewBuilder private func statusText(now: Date) -> some View {
        ZStack(alignment: .leading) {
            // Readings older than a day show a date instead; that rare case may widen the row.
            ForEach([L("正在刷新…"), L("部分失败"), L("尚未刷新"), L("{0} 秒前", 59), L("{0} 分钟前", 59), L("{0} 小时前", 23)], id: \.self) { text in
                HStack(spacing: 5) { Image(systemName: "exclamationmark.triangle"); Text(text).monospacedDigit() }.hidden()
            }
            currentStatus(now: now)
        }.font(AppFont.caption).foregroundStyle(.secondary).lineLimit(1).fixedSize().accessibilityHidden(true)
    }
    @ViewBuilder private func currentStatus(now: Date) -> some View {
        HStack(spacing: 5) {
            if busy {
                ProgressView().controlSize(.mini)
                Text(L("正在刷新…"))
            } else if hasError {
                Image(systemName: "exclamationmark.triangle").foregroundStyle(Palette.warn)
                Text(L("部分失败"))
            } else if let time = model.refreshStates[key]?.succeededAt {
                // One bounce when a refresh finishes, so a completed refresh is visible without reading the time.
                Image(systemName: "circle.fill").font(.system(size: 6)).foregroundStyle(Palette.ok).symbolEffect(.bounce, value: completions)
                Text(Format.statusAge(time, now: now)).monospacedDigit()
            } else {
                Image(systemName: "circle").font(.system(size: 6)).foregroundStyle(.secondary)
                Text(L("尚未刷新"))
            }
        }
    }
    var body: some View {
        let _ = interfaceLanguage;
        let age = model.refreshStates[key]?.succeededAt.map { Date().timeIntervalSince($0) } ?? .infinity
        Button { showing.toggle() } label: {
            SurfaceTimeline(interval: age < 60 ? 5 : 30) { context in statusText(now: context.date) }
                .frame(minHeight: 22).contentShape(Rectangle()).motion(.standard, value: hasError)
        }.buttonStyle(.plain).help(statusLabel).accessibilityLabel(statusLabel)
        .onChange(of: model.refreshStates[key]?.succeededAt) { old, new in if old != nil, new != nil, !reduceMotion { completions += 1 } }
        .popover(isPresented: $showing) {
            VStack(alignment: .leading, spacing: 12) {
                Text(model.refreshLabel(key) + L("状态")).font(AppFont.section)
                if let time = model.refreshStates[key]?.succeededAt { Text(L("上次成功：") + time.formatted(Date.FormatStyle(date: .abbreviated, time: .shortened).locale(AieyesLocale.locale))).font(AppFont.secondary) }
                else if failures.isEmpty && hasError { Text(L("本次错误提示已关闭")).font(AppFont.secondary) }
                else { Text(model.refreshStates[key]?.busy == true ? L("正在刷新…") : L("尚未刷新")).font(AppFont.secondary) }
                ForEach(failures) { failure in
                    HStack { VStack(alignment: .leading) { Text(failure.name); ErrorNotice(message: failure.reason).font(AppFont.secondary).textSelection(.enabled) }; Spacer(); Button(L("重试")) { Task { await model.retry(failure) } }; Button(L("关闭")) { model.dismissFailure(failure) } }
                }
                if key == "scan", model.dashboardPending || model.dashboardError != nil {
                    Text((model.dashboardPending ? L("正在更新，仍显示上一结果：") : L("更新失败，仍显示上一结果：")) + model.appliedScope).font(AppFont.secondary)
                    if let error = model.dashboardError { ErrorNotice(message: error).font(AppFont.secondary).textSelection(.enabled); Button(L("重试查询")) { Task { await model.reload() } } }
                }
                if key == "scan", let message = model.message, !model.actionFailures.contains(where: { $0.dismissed && $0.reason == message }) { Text(L(message)).font(AppFont.secondary).textSelection(.enabled) }
            }.padding(16).frame(width: 360)
        }
    }
}

/// "Project · Turn 3m12s", or the last update time when no turn timing is known.
struct SessionDetailLine: View {
    var session: LiveSession, now: Date
    var body: some View {
        let updated = L("最后更新 ") + session.updatedAt.formatted(Date.FormatStyle(date: .omitted, time: .shortened).locale(AieyesLocale.locale))
        let timing = session.waitingText(at: now) ?? session.turnElapsed(at: now).map { L("本轮 {0}", LiveSession.elapsedText($0)) }
        let parts: [String] = if session.title != nil {
            [Format.provider(session.provider), session.displayMachine, session.project, session.shortIdentity.map { "#" + $0 }, timing ?? updated].compactMap { $0 }
        } else {
            [session.project, session.shortIdentity.map { "#" + $0 }, timing ?? updated].compactMap { $0 }
        }
        Text(parts.joined(separator: " · "))
            .font(AppFont.secondary).foregroundStyle(.secondary).monospacedDigit().lineLimit(1).truncationMode(.middle)
            .help([session.title, session.workspace, session.nativeSession, updated].compactMap { $0 }.joined(separator: "\n"))
    }
}
private struct SessionStrip: View {
    @SurfaceModel var model: AppModel
    @SurfaceObserved var status: SessionStripStore
    @Binding var expanded: Bool
    var compact: Bool
    var provider = "all"
    private var sessions: [LiveSession] { status.snapshot.sessions.filter { (provider == "all" || CoreContract.sameAgent($0.provider, provider)) && $0.phase != .idle }.sorted { rank($0.phase) < rank($1.phase) } }
    private var failures: [SessionSourceHealth] { status.snapshot.sources.filter { $0.state != "healthy" && (provider == "all" || CoreContract.sameAgent($0.provider, provider)) } }
    private var processSources: [SessionSourceHealth] {
        var seen = Set<String>()
        return status.snapshot.sources.filter { $0.processRunning != nil && (provider == "all" || CoreContract.sameAgent($0.provider, provider)) && seen.insert($0.machineId + ":" + $0.provider).inserted }
    }
    private func sessionRow(_ session: LiveSession) -> some View {
        HStack(spacing: 10) {
            ActivityIndicator(phase: session.phase)
            VStack(alignment: .leading, spacing: 3) {
                Text(session.title ?? (Format.provider(session.provider) + " · " + session.displayMachine))
                    .lineLimit(1)
                    .truncationMode(session.title == nil ? .middle : .tail)
                    .help(session.displayHelp)
                SurfaceTimeline(interval: session.phase == .needsInput || session.turnEndedAt == nil && session.phase.active ? 1 : 60) { context in
                    SessionDetailLine(session: session, now: context.date)
                }
                SessionUsageLine(session: session)
            }
            Spacer()
            Text(session.phase.label).foregroundStyle(.primary)
            if session.focusable { Image(systemName: "arrow.up.forward.app").font(AppFont.caption).foregroundStyle(.secondary) }
        }
        .contentShape(Rectangle())
    }
    @State private var focusMessage: String?
    @State private var focusGeneration = 0
    @State private var focusingID: String?
    private func focus(_ session: LiveSession) {
        guard focusingID == nil else { return }
        focusingID = session.id
        focusGeneration += 1
        let generation = focusGeneration
        Task { @MainActor in
            let outcome = await SessionFocus.focus(session, engine: SessionFocus.engine)
            focusingID = nil
            guard generation == focusGeneration else { return }
            withMotion(.expand) { focusMessage = SessionFocus.message(outcome) }
            try? await Task.sleep(for: .seconds(5))
            if generation == focusGeneration { withMotion(.expand) { focusMessage = nil } }
        }
    }
    private func rank(_ phase: SessionPhase) -> Int { phase == .needsInput ? 0 : phase == .failed ? 1 : phase == .unknown ? 2 : 3 }
    private var counts: String {
        let phases: [SessionPhase] = [.needsInput, .failed, .working, .thinking, .tool, .unknown, .complete, .interrupted]
        return phases.compactMap { phase in let count = sessions.filter { $0.phase == phase }.count; return count > 0 ? "\(phase.label) \(count)" : nil }.joined(separator: " · ")
    }
    private var summary: String {
        if status.snapshot.unavailable { return L("会话读取失败") }
        if !failures.isEmpty { return L("{0} 个来源异常" , failures.count) }
        if sessions.isEmpty && !processSources.isEmpty { return L("IDE 运行状态") }
        return L("{0} 个会话" , sessions.count)
    }
    private var phase: SessionPhase { status.snapshot.unavailable || !failures.isEmpty ? .unknown : sessions.first?.phase ?? .idle }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        if !sessions.isEmpty || !processSources.isEmpty || !failures.isEmpty || status.snapshot.unavailable {
        DisclosureGroup(isExpanded: $expanded) {
            VStack(spacing: 12) {
                ForEach(sessions) { session in
                    // SSH sessions are information only: no local window owns them.
                    if session.focusable {
                        Button { focus(session) } label: { sessionRow(session) }.buttonStyle(.plain)
                            .help(session.focusHelp).accessibilityHint(session.focusHelp).disabled(focusingID == session.id)
                    } else { sessionRow(session) }
                }
                if let focusMessage { Text(focusMessage).font(AppFont.secondary).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading).transition(.opacity) }
                ForEach(processSources) { source in
                    let machine = source.machineId == "local" ? L("本机") : model.settings.hosts.first(where: { $0.id == source.machineId })?.name ?? source.machineId
                    HStack(spacing: 10) {
                        Image(systemName: "desktopcomputer").foregroundStyle(.secondary)
                        VStack(alignment: .leading, spacing: 3) {
                            Text(Format.provider(source.provider) + " · " + machine)
                            Text(L("对话存储已加密，会话数量未知")).font(AppFont.secondary).foregroundStyle(.secondary)
                        }
                        Spacer()
                        Text(source.processRunning == true ? L("IDE 正在运行") : L("IDE 未运行")).foregroundStyle(.secondary)
                    }
                }
                if sessions.isEmpty && processSources.isEmpty { Text(status.snapshot.unavailable ? L("读取失败") : L("暂无会话动态")).foregroundStyle(.secondary) }
                ForEach(failures) { source in
                    let machine = source.machineId == "local" ? L("本机") : model.settings.hosts.first(where: { $0.id == source.machineId })?.name ?? source.machineId
                    Text(Format.provider(source.provider) + " · " + machine + ": " + L(source.message))
                        .font(AppFont.secondary).foregroundStyle(Palette.warn).frame(maxWidth: .infinity, alignment: .leading)
                }
            }.padding(.top, 12)
        } label: {
            if let waiting = waitingSession { waitingLabel(waiting) } else {
            HStack(spacing: 9) {
                ActivityIndicator(phase: phase)
                Text(summary).font(.system(size: DesignTokens.fontBody, weight: DesignTokens.weightMedium)).help(L("已启用的本机和 SSH 会话"))
                Spacer()
                Text(counts).font(AppFont.caption).foregroundStyle(sessions.contains { $0.phase == .needsInput || $0.phase == .failed } ? Palette.warn : Color.secondary).lineLimit(2)
            }
            }
        }
        .padding(compact ? 8 : 14).modifier(NeutralCard())
        }
    }
    /// The session waiting longest for a reply leads the strip whenever one exists.
    private var waitingSession: LiveSession? {
        guard !status.snapshot.unavailable else { return nil }
        return sessions.filter { $0.phase == .needsInput }.min { $0.updatedAt < $1.updatedAt }
    }
    /// "billing-api is waiting for you" with Agent, machine and wait time below; the other phases count
    /// on the right. A local session switches to its terminal from here without opening the list.
    private func waitingLabel(_ waiting: LiveSession) -> some View {
        let others = sessions.filter { $0.id != waiting.id }
        let phases: [SessionPhase] = [.needsInput, .failed, .working, .thinking, .tool, .unknown, .complete, .interrupted]
        let rest = phases.compactMap { phase in let count = others.filter { $0.phase == phase }.count; return count > 0 ? "\(phase.label) \(count)" : nil }.joined(separator: " · ")
        let subject = waiting.project ?? Format.provider(waiting.provider)
        return HStack(spacing: 9) {
            ActivityIndicator(phase: .needsInput)
            VStack(alignment: .leading, spacing: 2) {
                Text(L("{0} 正在等你回复", subject)).font(.system(size: DesignTokens.fontBody, weight: DesignTokens.weightMedium)).lineLimit(1).truncationMode(.middle)
                SurfaceTimeline(interval: 30) { context in
                    Text([Format.provider(waiting.provider), waiting.displayMachine, waiting.waitingText(at: context.date)].compactMap { $0 }.joined(separator: " · "))
                        .font(AppFont.secondary).foregroundStyle(.secondary).monospacedDigit().lineLimit(1)
                }
                if !expanded, let focusMessage { Text(focusMessage).font(AppFont.caption).foregroundStyle(.secondary).lineLimit(2).transition(.opacity) }
            }.layoutPriority(1)
            Spacer(minLength: 6)
            if !rest.isEmpty { Text(rest).font(AppFont.caption).foregroundStyle(.secondary).lineLimit(2).multilineTextAlignment(.trailing) }
            if waiting.focusable {
                Button(L("切换到终端")) { focus(waiting) }.buttonStyle(.aieyesPrimary).font(AppFont.secondary).fixedSize()
                    .disabled(focusingID == waiting.id).help(waiting.focusHelp)
            }
        }
    }
}


struct QuotaTypeMenu: ViewModifier {
    var type: QuotaType?
    var hide: ((QuotaType) -> Void)?
    func body(content: Content) -> some View {
        content.contextMenu {
            if let type, let hide { Button(L("不再显示")) { hide(type) } }
        }
    }
}

struct AccountCardActions: ViewModifier {
    @SurfaceModel var model: AppModel
    let account: AgentAccount
    /// Panel cards also offer the jump to the same account in the main window.
    var opensMainWindow = false
    var quotaTypes: [QuotaType] = []
    var explicitMenu = false
    @State private var deleting = false
    @State private var failure: String?
    func body(content: Content) -> some View {
        Group {
            if explicitMenu { Menu { actions } label: { content }.menuStyle(.borderlessButton).fixedSize().help(L("账户操作")) }
            else { content.contextMenu { actions } }
        }.sheet(isPresented: $deleting) { DeleteArchivedAccountView(model: model, account: account) }
        .alert(L("保存失败"), isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })) {
            Button(L("关闭")) { failure = nil }
        } message: { Text(failure ?? "") }
    }
    @ViewBuilder private var actions: some View {
            Button(L("账户设置")) { model.openSettings(.init(provider: account.provider, accountKey: account.key, section: "accounts")) }
            if opensMainWindow {
                Button(L("在主窗口中查看")) { model.showAccount(account.key) }
                Divider()
            }
            if quotaTypes.count == 1, let type = quotaTypes.first {
                Button(L("不再显示")) { hide(type) }
            } else if quotaTypes.count > 1 {
                Menu(L("不再显示")) {
                    ForEach(quotaTypes) { type in Button(L(type.label)) { hide(type) } }
                }
            }
            Button(L("归档账户")) { archive() }
            Button(L("删除账户"), role: .destructive) { deleting = true }
    }
    private func hide(_ type: QuotaType) {
        Task { if !(await model.setQuotaTypeVisible(type, visible: false)) { failure = model.message ?? L("保存失败") } }
    }
    private func archive() {
        Task { do {
            let base = model.settings
            var next = base
            guard let i = next.accounts.firstIndex(where: { $0.key == account.key }) else { return }
            next.accounts[i].archived = true
            try await model.persistConfiguration(next, base: base)
        } catch { failure = error.localizedDescription } }
    }
}

struct AccountFlowNotice: View {
    @ObservedObject var model: AppModel
    var body: some View {
        if let notice = model.accountNotice {
            HStack {
                Label(notice, systemImage: "checkmark.circle").font(AppFont.secondary).textSelection(.enabled)
                Spacer()
                Button { model.accountNotice = nil } label: { Image(systemName: "xmark") }
                    .buttonStyle(.plain).accessibilityLabel(L("关闭提示"))
            }.padding(12).background(.regularMaterial, in: RoundedRectangle(cornerRadius: 10)).padding(10)
                .accessibilityAddTraits(.updatesFrequently)
        }
    }
}

private struct QueryProgressView: View {
    @ObservedObject var activity: QueryActivity
    var cancel: () -> Void
    var body: some View {
        if let progress = activity.progress {
            HStack {
                Text(L("正在计算用量"))
                ProgressView(value: progress).frame(maxWidth: 160)
                Text(progress, format: .percent.precision(.fractionLength(0))).monospacedDigit()
                Button(L("取消"), action: cancel)
            }.font(AppFont.secondary).padding(8)
        }
    }
}

private extension EnvironmentValues {
    @Entry var showHeatRange: Binding<Bool> = .constant(false)
    @Entry var selectedHeatDays: Binding<ClosedRange<String>?> = .constant(nil)
}
private struct HeatRangeSummary {
    let day: Aggregate
    let models: [String: [DayModel]]
    init(days: [Aggregate], rows: [DayModel], range: ClosedRange<String>) {
        let key = range.lowerBound + " – " + range.upperBound
        day = Self.sum(days.filter { range.contains($0.key) }, key: key)
        let grouped = Dictionary(grouping: rows.filter { range.contains($0.day) && $0.usage.total > 0 }, by: \.model)
        models = [key: grouped.map { model, rows in
            DayModel(day: key, model: model, usage: Self.sum(rows.map(\.usage), key: model))
        }]
    }
    // Recompute the cache hit rate from the combined counters.
    static func sum(_ rows: [Aggregate], key: String) -> Aggregate {
        rows.reduce(into: Aggregate(key: key)) { sum, row in
            sum.total += row.total
            sum.cost += row.cost
            sum.pricedTokens += row.pricedTokens
            sum.events = (sum.events ?? 0) + (row.events ?? 0)
            sum.tokens.input += row.tokens.input
            sum.tokens.output += row.tokens.output
            sum.tokens.cacheRead += row.tokens.cacheRead
            sum.tokens.cacheWrite += row.tokens.cacheWrite
            if !sum.hasNativeCredits && row.hasNativeCredits { sum.nativeCredits = row.nativeCredits }
        }
    }
}

private struct HeatRangeTools: View {
    let days: [Aggregate], dayModels: [DayModel], names: [String: String], cost: Bool
    @Binding var range: ClosedRange<String>?
    @Binding var showDetail: Bool
    let apply: (ClosedRange<String>) -> Void
    var body: some View {
        if let start = days.first?.key, let end = days.last?.key, start <= end {
            if let range, range.lowerBound >= start, range.upperBound <= end {
                let chosen = days.filter { range.contains($0.key) }
                let a = DashboardDateRange.date(range.lowerBound), b = DashboardDateRange.date(range.upperBound)
                VStack(alignment:.leading,spacing:12) {
                    FlowLayout(spacing:12) {
                    DatePicker(L("开始日期"), selection: Binding(get: { a }, set: { self.range = min(DashboardDateRange.day($0),range.upperBound)...range.upperBound }), in: DashboardDateRange.date(start)...b, displayedComponents: .date)
                    DatePicker(L("结束日期"), selection: Binding(get: { b }, set: { self.range = range.lowerBound...max(range.lowerBound,DashboardDateRange.day($0)) }), in: a...DashboardDateRange.date(end), displayedComponents: .date)
                    HStack(spacing:8) {
                        Button(L("查看区间明细")) { showDetail = true }
                        Button(L("取消")) { self.range = nil }
                        Button(L("应用日期")) { apply(range) }.buttonStyle(.aieyesPrimary)
                    }
                    }
                    FlowLayout(spacing:14) {
                    Text(Format.compact(chosen.reduce(0) { $0 + $1.total }) + " Token").font(AppFont.section).monospacedDigit()
                    Text(L("{0} 天 · {1} 天无记录 · {2} 天零用量", chosen.count, chosen.filter { $0.events == 0 }.count, chosen.filter { ($0.events ?? 0) > 0 && $0.total == 0 }.count)).font(AppFont.secondary)
                    }
                }.font(AppFont.body).readingBlock()
                .sheet(isPresented: $showDetail) {
                    let summary = HeatRangeSummary(days: chosen, rows: dayModels, range: range)
                    HeatmapDayDetailSheet(days: [summary.day], initialIndex: 0, groupedModels: summary.models,
                        initialCost: cost, modelNames: names, applyRange: {
                            showDetail = false
                            apply(range)
                        }, onDismiss: { showDetail = false })
                }
            } else {
                Button(L("选择日期范围"), systemImage:"calendar") { range = days[max(0,days.count-7)].key...end }
            }
        }
    }
}
