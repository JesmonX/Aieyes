import SwiftUI

private struct HostEditorRequest: Identifiable {
    let id = UUID()
    var host: Host
    var baseline: Settings
}

struct SettingsView: View {
    @SurfaceModel var model: AppModel
    @Environment(\.surfaceActive) private var parentActive
    @SurfaceObserved private var catalog: PriceCatalog
    private var draft: Settings {
        get { model.settingsDraft }
        nonmutating set { model.settingsDraft = newValue }
    }
    @State private var autoSaveTask: Task<Void, Never>?
    @State private var accountEditor: AgentAccount?
    @State private var accountMachineID: String?
    @State private var accountSection: String?
    @State private var hostEditor: HostEditorRequest?
    @State private var priceEditor: ModelPrice?
    /// The staging key of the price in the editor; nil for a new price.
    @State private var priceEditorKey: String?
    /// Mappings as of the last recalculation; mappings saved since (added, edited or auto-matched)
    /// still need one, so the save bar counts them.
    @State private var repricedMappings: [String: String]?
    @AppStorage("aieyes.pet.enabled") private var petEnabled = true
    @AppStorage("aieyes.pet.hideInFullscreen") private var hidePetInFullscreen = true
    @AppStorage(NativePanelKey.panelQuotaStyle.rawValue) private var panelQuotaStyle = QuotaCardStyle.card.rawValue
    @AppStorage(NativePanelKey.detailQuotaStyle.rawValue) private var detailQuotaStyle = QuotaCardStyle.card.rawValue
    @AppStorage(NativePanelKey.panelWidth.rawValue) private var panelWidth = PanelWidth.standard.rawValue
    private func menuRingBinding(_ key: WritableKeyPath<MenuQuotaRing, Bool>) -> Binding<Bool> {
        Binding(get: { (model.settingsDraft.menuQuotaRing ?? MenuQuotaRing())[keyPath: key] },
                set: { var ring = model.settingsDraft.menuQuotaRing ?? MenuQuotaRing(); ring[keyPath: key] = $0; model.settingsDraft.menuQuotaRing = ring })
    }
    /// Two slots for the labels beside the menu ring; clearing the first moves the second up.
    private func menuRingValue(_ slot: Int) -> Binding<String> {
        Binding(get: { let values = (model.settingsDraft.menuQuotaRing ?? MenuQuotaRing()).values; return slot < values.count ? values[slot] : "" },
                set: { value in
                    var ring = model.settingsDraft.menuQuotaRing ?? MenuQuotaRing()
                    var values = ring.values + Array(repeating: "", count: max(0, 2 - ring.values.count))
                    values[slot] = value
                    if !value.isEmpty, let other = values.indices.first(where: { $0 != slot && values[$0] == value }) { values[other] = "" }
                    ring.values = values.filter { !$0.isEmpty }
                    model.settingsDraft.menuQuotaRing = ring
                })
    }
    @State private var removal: RemovalRequest?
    @State private var confirmRescan = false
    @State private var importSSH = false
    @State private var mappingsExpanded = false
    @State private var mappingSectionExpanded = false
    @State private var savingServerSwitches: Set<String> = []
    private var mappingModel: String { get { model.mappingModel } nonmutating set { model.mappingModel = newValue } }
    private var mappingID: String { get { model.mappingID } nonmutating set { model.mappingID = newValue } }
    @FocusState private var mappingFocused: Bool
    @FocusState private var generalField: String?
    @MainActor init(model: AppModel) {
        _model = SurfaceModel(wrappedValue: model)
        _catalog = SurfaceObserved(wrappedValue: model.priceCatalog)
    }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        VStack(spacing: 0) {
            AccountFlowNotice(model: model)
            if model.settingsSaving || model.settingsMessage != nil || !model.settingsLoaded {
            HStack {
                ErrorNotice(message: model.settingsSaving ? L("正在保存…") : model.settingsMessage ?? L("正在读取配置…"), context: L("设置操作未完成"), tint: .secondary)
                Spacer()
                if model.settingsSaving { ProgressView().controlSize(.small) }
                if !model.settingsLoaded { Button(L("重试读取")) { Task { await model.bootstrap() } } }
                if let field = model.settingsValidationField, model.settingsTab != "general" || model.generalPage != "refresh" {
                    Button(L("返回草稿")) { model.settingsTab = "general"; model.generalPage = "refresh"; generalField = field }
                } else if model.settingsTab == "general" && model.settingsDraft != model.settings && model.settingsMessage != nil && !model.settingsSaving {
                    Button(L("重试保存")) { Task { await model.saveGeneralConfiguration() } }
                    Button(L("恢复已保存配置")) { model.discardSettingsDraft() }
                }
            }.padding(.horizontal, 22).padding(.vertical, 12)
            }
            if let message = model.message, model.settingsMessage == nil, !message.hasPrefix(L("已保存")) { HStack { Text(L(message)).font(AppFont.secondary).textSelection(.enabled); Spacer(); Button { model.message = nil } label: { Image(systemName: "xmark") }.buttonStyle(.plain).accessibilityLabel(L("关闭提示")) }.padding(.horizontal, 22).padding(.bottom, 10) }
            ForEach(model.settings.configurationIssues ?? [], id: \.self) { Text(L($0)).font(AppFont.secondary).foregroundStyle(Palette.warn).textSelection(.enabled).padding(.horizontal, 22) }
            Divider().opacity(0.5)
            RetainedPageHost(selection: model.settingsTab == "general" ? "general." + model.generalPage : model.settingsTab, active: parentActive || CommandLine.arguments.contains("--render")) { key in
                switch key.hasPrefix("general.") ? "general" : key {
                case "pets": petSelection
                case "prices": prices
                case "integrations", "accounts", "codexAuth", "agyAuth": AgentsSettingsView(model: model)
                case "wakeups": WakeupsView(model: model)
                case "sources": AgentsSettingsView(model: model)
                case "servers": servers
                case "general", "connection": general(page: key.hasPrefix("general.") ? String(key.dropFirst(8)) : model.generalPage)
                default: AgentsSettingsView(model: model)
                }
            }.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top).padding(.horizontal, 16).padding(.bottom, 16).disabled(model.repricing || !model.settingsLoaded)
        }
        .font(AppFont.body).disabled(model.installingUpdate)
        .environment(\.surfaceActive, parentActive || CommandLine.arguments.contains("--render"))
        .alert(L("全量重扫历史记录"), isPresented: $confirmRescan) {
            Button(L("取消"), role: .cancel) { }
            Button(L("开始重扫")) { Task { await model.rescan() } }
        } message: {
            Text(L("将从头读取所有已启用本机及服务器数据源的完整日志，修复可确认的历史重复。已有历史和价格快照会保留；日志较多时可能需要较长时间。"))
        }
        .frame(minWidth: 0, maxWidth: .infinity, maxHeight: .infinity).aieyesAccent()
        .onAppear { normalizeCategory(); consumeEditorRequest() }
        .onChange(of: model.settingsTab, initial: true) { _, _ in normalizeCategory() }
        .onChange(of: model.settingsDraft) { _, _ in
            guard model.settingsTab == "general", model.settingsDraft != model.settings else { return }
            autoSaveTask?.cancel()
            autoSaveTask = Task { do { try await Task.sleep(for: .milliseconds(600)) } catch { return }; await model.saveGeneralConfiguration() }
        }
        .onChange(of: model.settingsValidationField) { _, field in
            if let field, model.settingsTab == "general", model.generalPage == "refresh" { generalField = field }
        }
        .task(id: model.settingsTab) { if model.settingsTab == "prices" { await catalog.load() } }
        .onChange(of: model.requestedSourceProvider) { _, _ in consumeEditorRequest() }
        .onChange(of: model.requestedAccountKey) { _, _ in consumeEditorRequest() }
        .onChange(of: model.requestedHostID) { _, _ in consumeEditorRequest() }
        .onChange(of: model.requestHostEditor) { _, _ in consumeEditorRequest() }
        .sheet(item: $removal) { request in
            DangerConfirmation(title: request.title, explanation: request.explanation, affected: request.affected, confirmLabel: request.kind == "account" ? L("归档并保留历史") : request.kind == "host" ? L("移除服务器") : L("确认移除"), cancel: { removal = nil }, confirm: { removal = nil; Task { await model.removeConfiguration(request) } })
        }
        .sheet(item: $accountEditor) { account in AccountDevicesView(model: model, account: account, initialMachineID: accountMachineID, initialSection: accountSection) }
        .sheet(item: $hostEditor) { request in HostEditor(host: request.host, model: model) { item, password in
            try await model.saveHostConfiguration(item, password: password, base: request.baseline)
            hostEditor = nil
        } }
        .sheet(isPresented: $importSSH) { SSHConfigImportView(model: model) }
        // The editor stages its change; the save bar saves all of them and recalculates once.
        .sheet(item: $priceEditor) { price in PriceEditor(price: price, fixedID: catalog.prices.contains { $0.id == priceEditorKey }) { item in
            catalog.stage(item, key: priceEditorKey ?? "new:" + item.id)
            priceEditor = nil
        } }
    }
    private func normalizeCategory() {
        if model.settingsTab == "connection" { model.generalPage = "network" }
        model.settingsTab = SettingsDestination(category: model.settingsTab).normalizedCategory
    }
    private func consumeEditorRequest() {
        if let key = model.requestedAccountKey {
            accountMachineID = model.requestedAccountMachineID
            accountSection = model.settingsSection
            model.requestedAccountMachineID = nil
            accountEditor = draft.accounts.first { $0.key == key }
            if let accountEditor { model.settingsAgent = accountEditor.provider; model.settingsTab = "integrations" }
            model.requestedAccountKey = nil
        }
        if let provider = model.requestedSourceProvider {
            model.settingsTab = "integrations"; model.settingsAgent = provider; model.requestedSourceProvider = nil
        }
        if let id = model.requestedHostID {
            if id == "local" { editHost((model.settings.localMonitor ?? LocalMonitor()).host) }
            else if let host = model.settings.hosts.first(where: { $0.id == id }) { editHost(host) }
            else { model.settingsMessage = L("此服务器已移除，请重新选择。") }
            model.requestedHostID = nil
        }
        if model.requestHostEditor { editHost(Host()); model.requestHostEditor = false }
    }
    private func editHost(_ host: Host) { hostEditor = HostEditorRequest(host: host, baseline: model.settings) }
    private func serverBinding<Value>(_ key: String, get: @escaping () -> Value,
                                      update: @escaping (inout Settings, Value) -> Void) -> Binding<Value> {
        Binding(get: get, set: { value in
            guard savingServerSwitches.insert(key).inserted else { return }
            Task {
                defer { savingServerSwitches.remove(key) }
                var next = model.settings
                update(&next, value)
                do { try await model.persistConfiguration(next) }
                catch { model.settingsMessage = error.localizedDescription }
            }
        })
    }
    private func resourceSwitch(_ host: Host, labeled: Bool = true) -> some View {
        let key = host.id + ":resources"
        let binding = serverBinding(key, get: {
            host.id == "local" ? model.settings.localMonitor?.enabled ?? true : host.monitoringEnabled != false
        }) { next, value in
            if host.id == "local" {
                var local = next.localMonitor ?? LocalMonitor()
                local.enabled = value
                next.localMonitor = local
            } else if let index = next.hosts.firstIndex(where: { $0.id == host.id }) {
                next.hosts[index].monitoringEnabled = value
            }
        }
        return HStack(spacing: 8) {
            if labeled { Text(L("资源监控")).fixedSize() }
            Toggle(L("资源监控"), isOn: binding).labelsHidden().toggleStyle(.switch).controlSize(.small).fixedSize()
        }.disabled(savingServerSwitches.contains(key))
    }
    private func quotaSwitch(_ id: String, labeled: Bool = true) -> some View {
        let key = id + ":quota"
        let binding = serverBinding(key, get: { model.settings.monitorsQuota(id) }) { next, value in
            if id == "local" { next.localQuotaMonitoringEnabled = value }
            else if let index = next.hosts.firstIndex(where: { $0.id == id }) {
                next.hosts[index].quotaMonitoringEnabled = value
            }
        }
        return HStack(spacing: 8) {
            if labeled { Text(L("额度监测")).fixedSize() }
            Toggle(L("额度监测"), isOn: binding).labelsHidden().toggleStyle(.switch).controlSize(.small).fixedSize()
        }.disabled(savingServerSwitches.contains(key))
    }
    private func collectionPicker(_ id: String, compactMenu: Bool = false) -> some View {
        let key = id + ":agents"
        let binding: Binding<CollectionMode> = serverBinding(key, get: { model.settings.collectionMode(id) }) { next, mode in
            switch mode {
            case .history: next.setCollection(id, enabled: false)
            case .records: next.setCollection(id, enabled: true, live: false)
            case .live: next.setCollection(id, enabled: true, live: true)
            }
        }
        return Group {
        if compactMenu {
            Picker(L("Agent 采集"), selection: binding) {
                ForEach(CollectionMode.allCases,id: \.self) { mode in Text(mode.title).tag(mode) }
            }.labelsHidden().frame(width:192)
        } else {
        ViewThatFits(in: .horizontal) {
            HStack {
                Text(L("Agent 采集")).font(AppFont.secondary)
                Picker(L("Agent 采集"), selection: binding) {
                    ForEach(CollectionMode.allCases, id: \.self) { mode in Text(mode.title).tag(mode) }
                }.labelsHidden().pickerStyle(.segmented).fixedSize()
            }.fixedSize()
            VStack(alignment: .leading, spacing: 5) {
                Text(L("Agent 采集")).font(AppFont.secondary)
                ForEach(CollectionMode.allCases, id: \.self) { mode in
                    Button { binding.wrappedValue = mode } label: {
                        Label(mode.title, systemImage: binding.wrappedValue == mode ? "largecircle.fill.circle" : "circle")
                    }.buttonStyle(.plain).accessibilityAddTraits(binding.wrappedValue == mode ? .isSelected : [])
                }
            }
        } } }.disabled(savingServerSwitches.contains(key))
    }
    private var servers: some View {
        GeometryReader { geometry in VStack(spacing: 12) {
            HStack { Button(L("添加 SSH 主机"), systemImage: "plus") { editHost(Host()) }.buttonStyle(.aieyesTinted); Button(L("从 SSH 配置导入")) { importSSH = true }; Spacer(); Button(L("测试采样")) { Task { await model.sampleHosts() } }.disabled(model.hostRefreshBusy()) }.padding(.horizontal, 8)
            Form {
                Text(L("仅采集记录时同步日志，不监控会话。额度监测、资源监控和定时唤醒独立运行。")).font(AppFont.secondary).foregroundStyle(.secondary)
                if geometry.size.width >= 700 {
                    HStack(spacing:12) {
                        Text(L("机器")).frame(maxWidth:.infinity,alignment:.leading)
                        Text(L("资源监控")).frame(width:80)
                        Text(L("额度监测")).frame(width:80)
                        Text(L("Agent 采集")).frame(width:192)
                        Color.clear.frame(width:112,height:1)
                    }.font(AppFont.secondary.weight(.semibold)).padding(.vertical,5)
                }
                serverRow((model.settings.localMonitor ?? LocalMonitor()).host, narrow: geometry.size.width < 700)
                ForEach(model.settings.hosts) { host in
                    serverRow(host, narrow: geometry.size.width < 700)
                }
            }.formStyle(AdaptiveGroupedFormStyle()).background(OverlayScrollStyle())

        }.padding(.vertical, 12) }
    }
    private func serverRow(_ host: Host, narrow: Bool) -> some View {
        let local = host.id == "local", name = host.id == "local" ? L("本机") : host.name.isEmpty ? host.target : host.name
        let information = VStack(alignment: .leading, spacing: 5) {
            Label(name, systemImage:local ? "desktopcomputer" : "server.rack").font(AppFont.section).lineLimit(2).help(name)
            if !local && name != host.target { Text(host.target).font(AppFont.secondary).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle).help(host.target) }
        }.frame(maxWidth: .infinity, alignment: .leading)
        // Switches take their labels' width and wrap below each other before they
        // could overlap the buttons (English labels are wider than Chinese ones).
        let switches = ViewThatFits(in: .horizontal) {
            HStack(spacing: 16) { resourceSwitch(host); quotaSwitch(host.id) }.fixedSize()
            VStack(alignment: .leading, spacing: 8) { resourceSwitch(host); quotaSwitch(host.id) }
        }
        let controls = HStack(spacing: 12) {
            if narrow { switches; Spacer(minLength: 0) }
            else {
                resourceSwitch(host,labeled:false).frame(width:80)
                quotaSwitch(host.id,labeled:false).frame(width:80)
                collectionPicker(host.id, compactMenu:true)
            }
            HStack(spacing: 8) {
                // Every row reserves the wider label so the switch columns line up.
                Button { editHost(host) } label: { ZStack { Text(L("监控设置")).hidden(); Text(L("编辑")).hidden(); Text(local ? L("监控设置") : L("编辑")) } }.accessibilityLabel(L("编辑") + name)
                if local { Color.clear.frame(width: 20, height: 20).accessibilityHidden(true) }
                else {
                    Menu {
                        Button(L("复制 SSH 命令")) { Pasteboard.copy(host.sshCommand) }
                        Button(L("移除主机"), role: .destructive) { removal = model.removalRequest("host", id: host.id) }
                    } label: { Image(systemName: "ellipsis").frame(width: 20, height: 20) }
                    .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
                    .help(L("更多操作")).accessibilityLabel(L("更多操作") + " · " + name)
                }
            }.fixedSize()
        }.layoutPriority(1)
        return VStack(alignment: .leading, spacing: 9) {
            if narrow { information; controls; collectionPicker(host.id) }
            else {
                ViewThatFits(in:.horizontal) {
                    HStack(spacing:12) { information.frame(minWidth:112); controls }
                    VStack(alignment:.leading) { information;controls }
                }
            }
        }.padding(.vertical, 7)
    }
    private func applyMappingDraft() -> Bool {
        let from = mappingModel.trimmingCharacters(in: .whitespacesAndNewlines), to = mappingID.trimmingCharacters(in: .whitespacesAndNewlines)
        if from.isEmpty && to.isEmpty { return true }
        guard !from.isEmpty && !to.isEmpty else { model.settingsMessage = L("请补全模型映射两端，输入已保留"); mappingSectionExpanded = true; mappingFocused = true; return false }
        guard draft.modelMappings[from] == nil || draft.modelMappings[from] == to else { model.settingsMessage = L("该模型已有映射，请在已有映射中编辑"); return false }
        draft.modelMappings[from] = to
        return true
    }
    private func openGapPrice(_ gap: PricingGap) {
        let id = model.settings.modelMappings[gap.model] ?? gap.priceId ?? gap.model
        if let saved = model.prices.first(where: { $0.id == id }) { editPrice(saved, key: id) }
        else { editPrice(catalog.staged["new:" + id] ?? ModelPrice(id: id, name: gap.model), key: "new:" + id) }
    }
    /// Opens the editor on a price, showing an unsaved edit of it when there is one.
    private func editPrice(_ price: ModelPrice, key: String?) {
        priceEditorKey = key
        priceEditor = key.flatMap { catalog.staged[$0] } ?? price
    }
    /// Unsaved price edits plus mappings that changed since the last recalculation.
    private var pendingPriceChanges: Int {
        let base = repricedMappings ?? model.settings.modelMappings
        return catalog.staged.count + Set(draft.modelMappings.keys).union(base.keys).filter { draft.modelMappings[$0] != base[$0] }.count
    }
    private var discardablePriceChanges: Bool { !catalog.staged.isEmpty || draft.modelMappings != model.settings.modelMappings }
    private func discardPriceChanges() {
        catalog.discardStaged()
        draft.modelMappings = model.settings.modelMappings
    }
    private func saveAndReprice() async -> Bool {
        let saved = await model.saveAndReprice()
        if saved { repricedMappings = model.settings.modelMappings }
        return saved
    }
    private var showPriceBar: Bool { pendingPriceChanges > 0 || model.repricePending }
    private var priceSaveBar: some View {
        HStack(spacing: 12) {
            Circle().fill(Palette.accent).frame(width: 7, height: 7).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(discardablePriceChanges ? L("{0} 项价格已修改", pendingPriceChanges) : L("价格或映射已更新")).font(.system(size: DesignTokens.fontSecondary, weight: DesignTokens.weightStrong))
                Text(discardablePriceChanges ? L("保存后按新价格重算历史 API 等价成本") : L("历史 API 等价成本仍按旧价格计算，重算后更新")).font(AppFont.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 8)
            if discardablePriceChanges { Button(L("放弃修改")) { discardPriceChanges() }.disabled(model.repricing || model.settingsSaving) }
            Button(model.repricing ? L("重算中…") : discardablePriceChanges ? L("保存并重算") : L("重算历史成本")) { Task { _ = await saveAndReprice() } }
                .buttonStyle(.aieyesPrimary).disabled(model.busy || model.settingsSaving || model.repricing).accessibilityIdentifier("save-and-reprice")
        }
        .padding(.horizontal, 14).padding(.vertical, 10)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: DesignTokens.radiusOverlay))
        .overlay(RoundedRectangle(cornerRadius: DesignTokens.radiusOverlay).strokeBorder(Palette.cardBorder))
        .padding(.horizontal, 16).padding(.bottom, 12)
        .transition(.move(edge: .bottom).combined(with: .opacity))
    }
    private var unresolvedPricingGaps: [PricingGap] {
        model.dashboard.pricingGaps.filter { !$0.resolved(prices: model.prices, mappings: model.settings.modelMappings) }
    }
    private var prices: some View {
        ScrollViewReader { reader in ScrollView { LazyVStack(alignment: .leading, spacing: 14) {
            HStack {
                SearchField(prompt: L("搜索模型"), text: $catalog.query).frame(minWidth: 160, maxWidth: .infinity)
                Button(L("自动匹配价格")) { Task { await referencePrices() } }.disabled(model.busy || model.settingsSaving || model.quotaBusy)
                Button(L("同步 OpenRouter")) { Task { await model.syncPrices() } }.disabled(model.busy || model.quotaBusy)
                Button(L("添加价格")) { editPrice(ModelPrice(), key: nil) }
            }
            HStack {
                Text(L("USD / 百万 Token")).font(AppFont.secondary).foregroundStyle(.secondary)
                Spacer()
                HelpNote(title: L("自动匹配价格与重算"), text: L("自动匹配价格按 ID、名称和版本匹配，未知供应商优先官方价格；无版本可匹配 latest，未标注 batch 不引用 batch。修改过的价格先标为“已修改”，在底部保存栏选“保存并重算”后才更新历史成本。"))
            }
            if !unresolvedPricingGaps.isEmpty {
                Section(L("待计价模型")) {
                    VStack(alignment: .leading, spacing: 10) {
                        ForEach(unresolvedPricingGaps) { gap in
                            HStack {
                                VStack(alignment: .leading, spacing: 4) { Text(gap.model).font(.system(size: DesignTokens.fontSecondary, weight: DesignTokens.weightMedium)); Text(L("缺少{0} · {1} Token" , gap.missing, Format.compact(gap.unpricedTokens))).font(AppFont.secondary).foregroundStyle(.secondary) }
                                Spacer()
                                Button(L("自动匹配价格")) { Task { await referencePrices(model: gap.model) } }.disabled(model.busy || model.settingsSaving)
                                Button(L("映射")) { mappingSectionExpanded = true; mappingModel = gap.model; mappingID = model.settings.modelMappings[gap.model] ?? gap.priceId ?? ""; reader.scrollTo("model-mapping", anchor: .top); mappingFocused = true }
                                Button(L("补充价格")) { openGapPrice(gap) }
                            }
                        }
                    }.padding(6)
                }
            }
            // The page is the only scroll area: fixed-height inner lists trapped the wheel and left blank space.
            // The collapsed mapping editor sits above the long catalog so it stays reachable.
            DisclosureGroup(L("模型映射"), isExpanded: $mappingSectionExpanded) {
                VStack(spacing: 8) {
                    HStack { TextField(L("日志中的模型名称"), text: $model.mappingModel); Image(systemName: "arrow.right"); TextField(L("OpenRouter 模型 ID"), text: $model.mappingID).focused($mappingFocused); Button(L("添加映射")) { if applyMappingDraft() { Task { _ = await model.saveSettingsDraft() } } }.disabled(mappingModel.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || mappingID.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty) }
                    DisclosureGroup(L("已有映射（{0}）" , draft.modelMappings.count), isExpanded: $mappingsExpanded) {
                        if mappingsExpanded {
                            LazyVStack(spacing: 8) { ForEach(draft.modelMappings.keys.sorted(), id: \.self) { key in ExistingMappingRow(model: model, name: key) } }.padding(.vertical, 4)
                        }
                    }
                }.padding(6)
            }.id("model-mapping")
            HStack {
                Text(L("模型价格 · {0} 项" , catalog.filtered.count)).font(AppFont.section)
                Spacer()
                if catalog.loading { ProgressView().controlSize(.small); Text(L("读取本地价格…")).font(AppFont.secondary) }
            }
            if let error = catalog.error {
                HStack { ErrorNotice(message: error).foregroundStyle(Palette.warn); Spacer(); Button(L("重试读取")) { Task { await catalog.load(force: true) } } }.font(AppFont.secondary)
            }
            let references = Dictionary(draft.modelMappings.values.map { ($0, 1) }, uniquingKeysWith: +)
            LazyVStack(spacing: 8) {
                // Added prices that are not saved yet lead the list; edited rows show the new values.
                ForEach(catalog.staged.keys.filter { $0.hasPrefix("new:") }.sorted(), id: \.self) { key in
                    if let price = catalog.staged[key] {
                        PriceCatalogRow(price: price, edited: true, references: references[price.id] ?? 0, map: { mapPrice(price.id, reader: reader) }, edit: { editPrice(price, key: key) }).equatable()
                    }
                }
                ForEach(catalog.filtered) { saved in
                    let price = catalog.staged[saved.id] ?? saved
                    PriceCatalogRow(price: price, original: catalog.staged[saved.id] == nil ? nil : saved, edited: catalog.staged[saved.id] != nil, references: references[price.id] ?? 0, map: { mapPrice(price.id, reader: reader) }, edit: { editPrice(saved, key: saved.id) }).equatable()
                }
            }
            if !catalog.loading && catalog.error == nil && catalog.filtered.isEmpty {
                Text(catalog.query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? L("同步模型价格") : L("无匹配模型")).foregroundStyle(.secondary).frame(maxWidth: .infinity).padding()
            }
        }.padding(16).padding(.bottom, showPriceBar ? 72 : 0) }.textFieldStyle(.aieyes) }
        .overlay(alignment: .bottom) { if showPriceBar { priceSaveBar } }
        .motion(.expand, value: showPriceBar)
        .updateDraftGuard(L("模型价格"), snapshot: draftSnapshot(Array(catalog.staged.values)), dirty: !catalog.staged.isEmpty, saving: model.repricing, save: { await saveAndReprice() }, discard: { catalog.discardStaged() })
        .onAppear { if repricedMappings == nil && model.settingsLoaded { repricedMappings = model.settings.modelMappings } }
        .onChange(of: model.settingsLoaded) { _, loaded in if loaded && repricedMappings == nil { repricedMappings = model.settings.modelMappings } }
    }
    private func mapPrice(_ id: String, reader: ScrollViewProxy) {
        mappingSectionExpanded = true; mappingID = id; reader.scrollTo("model-mapping", anchor: .top); mappingFocused = true
    }
    /// Auto-matching saves its mappings at once; the save bar then offers the recalculation they need.
    private func referencePrices(model name: String? = nil) async { await model.referencePrices(model: name) }
    private func refreshInterval(_ label: String, value: Binding<Int>, field: String) -> some View {
        LabeledContent(label) {
            HStack(spacing: 8) {
                TextField(label, value: value, format: .number).labelsHidden().frame(width: DesignTokens.fieldShortWidth).focused($generalField, equals: field)
                Text(L("秒")).foregroundStyle(.secondary)
            }
        }
    }
    @State private var browsingLibrary = false
    @FocusState private var petModeFocused: Bool
    private var petSelection: some View {
        let enabled = model.digimonStatus?.enabled == true
        let showingDigimon = enabled && !browsingLibrary
        return GeometryReader { viewport in
            ScrollViewReader { reader in
                Form {
                    Section {
                        Picker(L("桌宠配置"), selection: Binding(
                            get: { showingDigimon },
                            set: { next in
                                browsingLibrary = false
                                if next != enabled { Task { await model.configureDigimon(enabled: next) } }
                            }
                        )) {
                            Text(L("数码兽桌宠")).tag(true)
                            Text(L("通用桌宠")).tag(false)
                        }
                        .labelsHidden().pickerStyle(.segmented).focused($petModeFocused)
                        .disabled(model.digimonStatus == nil || model.digimonBusy || model.petImportBusy || model.petSelectionBusy != nil || model.live.digimonEvolutionSequence != nil)
                        .id("digimon")
                        if let error = model.digimonError { ErrorNotice(message: error) }
                    }
                    if showingDigimon {
                        Section { DigimonSettingsSection(model: model) }
                    } else if model.digimonStatus != nil || model.digimonError != nil || browsingLibrary {
                        Section { PetLibraryView(model: model).id("pet-library") }
                    } else {
                        ProgressView()
                    }
                    Section(L("桌面显示")) {
                        HStack { Toggle(L("显示桌宠"), isOn: $petEnabled); HelpNote(title: L("桌面显示"), text: L("桌宠展示本机和 SSH 会话，悬浮球额度跟随各 Agent 当前登录账户。单击打开面板，拖动移动。")) }
                        Toggle(L("全屏时隐藏"), isOn: $hidePetInFullscreen)
                        PetScaleControl()
                        PetTimingControl(digimon: model.digimonStatus?.enabled == true)
                    }.id("pet-display")
                }
                .formStyle(AdaptiveGroupedFormStyle())
                .background(OverlayScrollStyle())
                .environment(\.petPreviewViewport, viewport.frame(in: .global))
                .task { await model.loadDigimonStatus() }
                .onChange(of: model.petSettingsTarget, initial: true) { _, target in
                    guard let target else { return }
                    if target == "pet-display" {
                        reader.scrollTo(target, anchor: .top)
                        model.petSettingsTarget = nil
                        return
                    }
                    browsingLibrary = target == "pet-import" || target == "pet-library"
                    if target == "digimon" {
                        reader.scrollTo(target, anchor: .top)
                        petModeFocused = true
                        model.petSettingsTarget = nil
                    }
                }
                .onDisappear { browsingLibrary = false }
            }
        }.padding(.top, 12)
    }

    private func general(page: String) -> some View {
        // Pages sit in a grouped list beside the form; a narrow window falls back to one menu above it.
        GeometryReader { outer in
        let narrow = outer.size.width < 640
        HStack(alignment: .top, spacing: 12) {
            if !narrow { GeneralPageSidebar(selection: $model.generalPage).frame(width: 164) }
            VStack(alignment: .leading, spacing: 8) {
            if narrow {
                Picker(L("页面"), selection: $model.generalPage) {
                    ForEach(SettingsIndex.generalPageGroups, id: \.title) { group in
                        Section(L(group.title)) { ForEach(group.pages, id: \.self) { Text(SettingsIndex.generalPageTitle($0)).tag($0) } }
                    }
                }.labelsHidden().fixedSize().padding(.leading, 8)
            }
            GeometryReader { viewport in ScrollViewReader { reader in Form {
            if page == "appearance" {
            Section(L("界面")) {
                Picker(L("语言"), selection: Binding(get: { model.settingsDraft.appearance?.language ?? AieyesLocale.language }, set: { value in var appearance = model.settingsDraft.appearance ?? AppearanceSettings(); appearance.language = value; model.settingsDraft.appearance = appearance })) {
                    Text(verbatim: "简体中文").tag("zh-CN"); Text(verbatim: "English").tag("en")
                }.settingsSearchTarget("语言")
                LabeledContent(L("主题")) {
                    SymbolSegmentedControl(segments: ThemeChoice.all, selection: Binding(get: { model.settingsDraft.appearance?.theme ?? "system" }, set: { value in var appearance = model.settingsDraft.appearance ?? AppearanceSettings(); appearance.theme = value; model.settingsDraft.appearance = appearance }), accessibilityLabel: L("主题")).settingsSearchTarget("主题")
                }
                LabeledContent(L("强调色")) {
                    AccentSwatches(selection: Binding(get: { model.settingsDraft.appearance?.accent ?? "system" }, set: { value in var appearance = model.settingsDraft.appearance ?? AppearanceSettings(); appearance.accent = value; model.settingsDraft.appearance = appearance })).settingsSearchTarget("强调色")
                }
            }
            Section(L("账户额度")) {
                LabeledContent(L("面板额度样式")) { QuotaStyleThumbnails(selection: $panelQuotaStyle).settingsSearchTarget("面板额度样式") }
                LabeledContent(L("主窗口额度样式")) { QuotaStyleThumbnails(selection: $detailQuotaStyle).settingsSearchTarget("主窗口额度样式") }
            }
            Section(L("图表")) {
                Picker(L("图表配色"), selection: Binding(get: { model.settingsDraft.appearance?.chartPalette ?? "classic" }, set: { value in var appearance = model.settingsDraft.appearance ?? AppearanceSettings(); appearance.chartPalette = value; model.settingsDraft.appearance = appearance })) {
                    ForEach(Palette.chartPresets, id: \.id) { Text(L($0.name)).tag($0.id) }
                }.settingsSearchTarget("图表配色")
                Picker(L("图表对比度"), selection: Binding(get: { model.settingsDraft.appearance?.chartContrast ?? "high" }, set: { value in var appearance = model.settingsDraft.appearance ?? AppearanceSettings(); appearance.chartContrast = value; model.settingsDraft.appearance = appearance })) {
                    Text(L("高对比度")).tag("high"); Text(L("柔和")).tag("low")
                }.settingsSearchTarget("图表对比度")
                ChartPalettePreview(preset: model.settingsDraft.appearance?.chartPalette ?? "classic", contrast: model.settingsDraft.appearance?.chartContrast ?? "high")
            }
            Section(L("菜单栏")) {
                HelpNote(title: L("菜单栏"), text: L("菜单栏显示今日全部数据，独立于页面筛选。"))
                Picker(L("显示内容"), selection: $model.settingsDraft.menuMetric) { Text(L("图标")).tag("icon"); Text(L("今日全部 Token")).tag("tokens"); Text(L("首个账户剩余额度")).tag("quota"); Text(L("首台服务器 CPU")).tag("cpu") }.settingsSearchTarget("菜单栏")
                Toggle(L("菜单栏图标显示额度圆环"), isOn: menuRingBinding(\.enabled))
                Group {
                    if model.settingsDraft.menuQuotaRing?.enabled == false {
                        Label(L("开启上方开关后可使用以下选项"), systemImage: "info.circle")
                            .font(AppFont.secondary).foregroundStyle(.secondary)
                    }
                    MenuRingPreview(model: model, slotValue: menuRingValue)
                    Text(L("圆环取首个账户：上半圈 5h，下半圈 7d。可在「面板 → 账户顺序」调整首个账户。")).font(AppFont.secondary).foregroundStyle(.secondary)
                }.disabled(model.settingsDraft.menuQuotaRing?.enabled == false)
            }
            }
            if page == "panel" {
            Section(L("面板")) {
                Picker(L("面板宽度"), selection: $panelWidth) { ForEach(PanelWidth.allCases) { Text($0.title).tag($0.rawValue) } }.settingsSearchTarget("面板宽度")
                Text(L("紧凑宽度为 360，标准宽度为 450；屏幕放不下时面板自动收窄。")).font(AppFont.secondary).foregroundStyle(.secondary)
            }
            Section(L("面板显示账户")) { PanelAccountsView(model: model).settingsSearchTarget("面板显示账户") }
            Section(L("账户顺序")) { QuotaOrderView(model: model).settingsSearchTarget("账户顺序") }
            }
            if page == "system" { SystemIntegrationSettings() }
            if page == "webhooks" { WebhookSettingsView(model: model, service: model.outbound) }
            if page == "channels" { ChatChannelSettingsView(service: model.channels, engine: model.engine) }
            if page == "desktop" {
            Section(L("等待输入快捷交互")) {
                PetInteractionSettingsView(store: model.interaction, live: model.live)
            }
            Section {
                Toggle(L("额度恢复后自动继续会话（Beta）"), isOn: Binding(
                    get: { model.settingsDraft.quotaAutoResume ?? false },
                    set: { model.settingsDraft.quotaAutoResume = $0 }
                )).settingsSearchTarget("额度恢复后自动继续会话（Beta）")
                if model.settingsDraft.quotaAutoResume == true, !SessionChannelAutomation.installed.isEmpty {
                    Button(L("授权终端自动化")) { Task { await SessionChannelAutomation.authorize() } }
                }
                Text(L("支持本机 Codex、Claude Code、Antigravity、Kimi Code 和 ZCode 的 CLI 会话。原订阅额度恢复后，仍开着的中断会话会收到一次「继续」。"))
                    .font(AppFont.secondary).foregroundStyle(.secondary)
            }
            Section {
                Toggle(L("Codex / Antigravity 失败后自动继续（实验性）"), isOn: Binding(
                    get: { model.settingsDraft.codexFailureAutoResume ?? false },
                    set: { model.settingsDraft.codexFailureAutoResume = $0 }
                )).settingsSearchTarget("Codex / Antigravity 失败后自动继续（实验性）")
                if model.settingsDraft.codexFailureAutoResume == true, !SessionChannelAutomation.installed.isEmpty {
                    Button(L("授权终端自动化")) { Task { await SessionChannelAutomation.authorize() } }
                }
                Text(L("本机仍开着的 Codex 与 Antigravity 会话每次失败后都会收到「继续」，包括续跑再次失败；用户手动停止或取消后不会自动继续。"))
                    .font(AppFont.secondary).foregroundStyle(.secondary)
            }
            }
            if page == "storage" { StorageSettings(engine: model.engine, hosts: draft.hosts).settingsSearchTarget("存储空间") }
            if page == "refresh" {
            Section(L("刷新")) {
                refreshInterval(L("额度查询"), value: $model.settingsDraft.refreshSeconds, field: "quota").settingsSearchTarget("额度查询", focusesControl: false)
                if model.agentConfigurations.contains(where: { ["qoder", "qoder-cn"].contains($0.provider) && $0.enabled }) { Text(L("Qoder 系列额度查询会启动对应 CLI，最少每 10 分钟一次")).font(AppFont.secondary).foregroundStyle(.secondary) }
                refreshInterval(L("日志同步"), value: $model.settingsDraft.historyInterval, field: "history").settingsSearchTarget("日志同步", focusesControl: false)
                refreshInterval(L("服务器前台"), value: $model.settingsDraft.foregroundInterval, field: "foreground").settingsSearchTarget("服务器前台", focusesControl: false)
                refreshInterval(L("服务器后台"), value: $model.settingsDraft.serverRefreshSeconds, field: "background").settingsSearchTarget("服务器后台", focusesControl: false)
            }
            Section(L("历史记录")) {
                Toggle(L("精确计数"), isOn: Binding(get: { model.settingsDraft.preciseCounting == true }, set: { model.settingsDraft.preciseCounting = $0 })).settingsSearchTarget("精确计数")
                HStack { Text(L("去除可识别的继承重复用量")).font(AppFont.secondary).foregroundStyle(.secondary); HelpNote(title: L("精确计数"), text: L("为所有 Agent 去除可识别的 fork 和继承历史重复用量。关闭时按各会话计入；修改后在下次同步自动重算。")) }
                if model.settings.preciseCounting == true {
                    ForEach(model.dashboard.sources.filter { $0.enabled && !($0.status?.forkHistoryIssues ?? []).isEmpty }) { source in
                        DisclosureGroup((model.settings.sources.first { $0.id == source.id }?.displayName ?? source.name) + L(" · 继承历史待确认")) {
                            ForEach(Array((source.status?.forkHistoryIssues ?? []).enumerated()), id: \.offset) { _, issue in
                                Text((issue.path.map { $0 + " · " } ?? "") + L(issue.message)).font(AppFont.secondary).textSelection(.enabled)
                            }
                            Text(L("首段不确定累计暂不计入，后续有效增量继续统计；继承历史恢复后自动补全。")).font(AppFont.secondary).foregroundStyle(.secondary)
                        }
                    }
                }
                HStack {
                    Button(model.rescanning ? L("全量重扫中…") : L("全量重扫")) { confirmRescan = true }.settingsSearchTarget("全量重扫")
                        .disabled(model.busy || model.quotaBusy || model.settingsSaving || !model.estimateBusy.isEmpty)
                    RefreshIndicator(model: model, key: "rescan")
                    HelpNote(title: L("历史用量"), text: L("用量按 Agent 统计，已删除账户的历史用量仍计入总量。"))
                }
                if model.rescanning { ProgressView(L("正在重新读取完整日志…")).controlSize(.small) }
                if let result = model.rescanMessage { Text(result).font(AppFont.secondary).foregroundStyle(model.rescanFailed ? Palette.warn : Color.secondary).textSelection(.enabled) }
            }
            }
            if page == "network" {
            Section(L("网络代理")) {
                ProxyFields(proxy: $model.settingsDraft.proxy, testURLs: model.settingsDraft.proxyTestUrls)
                DisclosureGroup(L("测试选项")) {
                VStack(alignment: .leading, spacing: 8) {
                    Text(L("测试地址（逗号分隔）"))
                    TextField(L("测试地址（逗号分隔）"), text: Binding(get: { (model.settingsDraft.proxyTestUrls ?? ["https://api.github.com/rate_limit", "https://openrouter.ai"]).joined(separator: ", ") }, set: { model.settingsDraft.proxyTestUrls = $0.split(separator: ",").map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty } }), axis: .vertical).labelsHidden().textFieldStyle(.aieyes).lineLimit(2...4)
                }
                }
            }
            }
            if page == "notifications" {
                QuotaNotificationSettingsView(model: model, service: model.resetNotifications)
                ServerAlertSettingsSection(model: model)
            }
            if page == "advanced" {
            Section(L("账户额度")) {
                Toggle(L("隐藏免费账户的额度卡片"), isOn: Binding(get: { model.settingsDraft.hideFreeQuotaCards == true }, set: { model.settingsDraft.hideFreeQuotaCards = $0 })).settingsSearchTarget("隐藏免费账户的额度卡片")
                HStack { Text(L("主窗口与面板都不显示免费账户的额度卡片")).font(AppFont.secondary).foregroundStyle(.secondary); HelpNote(title: L("隐藏免费账户的额度卡片"), text: L("适用于所有有付费套餐的 Agent。服务商返回免费套餐时隐藏该账户的额度卡片；套餐未知或读取失败时照常显示。隐藏的账户仍会查询额度，升级后自动显示。")) }
            }
            Section(L("后台采样")) { SamplingManagementView(model: model).settingsSearchTarget("后台采样") }
            }
            if page == "updates" { Section(L("更新")) { UpdateSettingsView().settingsSearchTarget("检查更新"); if ReleaseNotes.bundled != nil { Button(L("查看本次更新")) { model.openWhatsNew() }.settingsSearchTarget("本次更新") } }; Section(L("关于")) { Text("Aieyes").font(AppFont.section); Link(L("项目主页"), destination: URL(string: "https://github.com/JesmonX/Aieyes")!) } }
            }.formStyle(AdaptiveGroupedFormStyle()).background(OverlayScrollStyle()).environment(\.petPreviewViewport, viewport.frame(in: .global))
                .settingsSearchScope(model: model, page: page, reader: reader) { title in
                    if let field = ["额度查询":"quota", "日志同步":"history", "服务器前台":"foreground", "服务器后台":"background"][title] { generalField = field }
                }
            } }
            }
        }
        }.padding(.top, 12)
    }
}

/// General settings pages as a grouped list: Interface, Alerts & delivery, System, About.
private struct GeneralPageSidebar: View {
    @Binding var selection: String
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage
        ScrollView {
            VStack(alignment: .leading, spacing: 2) {
                ForEach(Array(SettingsIndex.generalPageGroups.enumerated()), id: \.offset) { index, group in
                    Text(L(group.title)).font(AppFont.caption).foregroundStyle(.secondary)
                        .padding(.horizontal, 10).padding(.top, index == 0 ? 0 : 12).padding(.bottom, 2)
                        .accessibilityAddTraits(.isHeader)
                    ForEach(group.pages, id: \.self) { key in
                        Button { selection = key } label: {
                            Text(SettingsIndex.generalPageTitle(key)).lineLimit(1)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.horizontal, 10).padding(.vertical, 5)
                                .contentShape(RoundedRectangle(cornerRadius: DesignTokens.radiusControl))
                        }.buttonStyle(GeneralPageRowStyle(selected: selection == key))
                            .accessibilityAddTraits(selection == key ? .isSelected : [])
                    }
                }
            }.padding(.vertical, 4).padding(.leading, 8)
        }.scrollIndicators(.never)
    }
}
/// A selected page has the soft accent fill; others show a light fill while pressed.
private struct GeneralPageRowStyle: ButtonStyle {
    var selected: Bool
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(selected ? AppFont.body.weight(.medium) : AppFont.body)
            .foregroundStyle(selected ? Palette.accent : Color.primary)
            .background(RoundedRectangle(cornerRadius: DesignTokens.radiusControl).fill(selected ? Palette.accent.opacity(DesignTokens.controlTintOpacity) : configuration.isPressed ? Color.primary.opacity(0.08) : .clear))
    }
}

/// The three themes with their symbols, for the segmented control.
private enum ThemeChoice {
    static var all: [(key: String, title: String, symbol: String)] {
        [("system", L("跟随系统"), "circle.lefthalf.filled"), ("light", L("浅色"), "sun.max"), ("dark", L("深色"), "moon")]
    }
}

/// An AppKit segmented control whose segments show a symbol and a title together, which a SwiftUI
/// segmented picker does not.
private struct SymbolSegmentedControl: NSViewRepresentable {
    var segments: [(key: String, title: String, symbol: String)]
    @Binding var selection: String
    var accessibilityLabel: String
    final class Coordinator: NSObject {
        struct SegmentKey: Equatable { let key: String, title: String, symbol: String }
        var keys: [String] = []
        var appliedSegments: [SegmentKey] = []
        var appliedAccessibilityLabel: String?
        var appliedSelected: Int?
        var appliedEnabled: Bool?
        var selection: Binding<String>
        init(_ selection: Binding<String>) { self.selection = selection }
        @MainActor @objc func choose(_ sender: NSSegmentedControl) {
            guard keys.indices.contains(sender.selectedSegment) else { return }
            appliedSelected = sender.selectedSegment
            selection.wrappedValue = keys[sender.selectedSegment]
        }
    }
    func makeCoordinator() -> Coordinator { Coordinator($selection) }
    func makeNSView(context: Context) -> NSSegmentedControl {
        let control = NSSegmentedControl()
        control.trackingMode = .selectOne
        control.target = context.coordinator
        control.action = #selector(Coordinator.choose(_:))
        return control
    }
    func updateNSView(_ control: NSSegmentedControl, context: Context) {
        let coordinator = context.coordinator
        coordinator.selection = $selection
        let nextSegments = segments.map { Coordinator.SegmentKey(key: $0.key, title: $0.title, symbol: $0.symbol) }
        if coordinator.appliedSegments != nextSegments {
            coordinator.appliedSegments = nextSegments
            coordinator.keys = segments.map(\.key)
            if control.segmentCount != segments.count { control.segmentCount = segments.count }
            for (index, segment) in segments.enumerated() {
                control.setLabel(segment.title, forSegment: index)
                control.setImage(NSImage(systemSymbolName: segment.symbol, accessibilityDescription: nil), forSegment: index)
                control.setImageScaling(.scaleProportionallyDown, forSegment: index)
                control.setWidth(0, forSegment: index)
            }
            coordinator.appliedSelected = nil
        }
        if coordinator.appliedAccessibilityLabel != accessibilityLabel {
            coordinator.appliedAccessibilityLabel = accessibilityLabel
            control.setAccessibilityLabel(accessibilityLabel)
        }
        let nextSelected = segments.firstIndex { $0.key == selection } ?? -1
        if coordinator.appliedSelected != nextSelected || control.selectedSegment != nextSelected {
            coordinator.appliedSelected = nextSelected
            control.selectedSegment = nextSelected
        }
        let nextEnabled = context.environment.isEnabled
        if coordinator.appliedEnabled != nextEnabled || control.isEnabled != nextEnabled {
            coordinator.appliedEnabled = nextEnabled
            control.isEnabled = nextEnabled
        }
    }
    func sizeThatFits(_ proposal: ProposedViewSize, nsView: NSSegmentedControl, context: Context) -> CGSize? { nsView.intrinsicContentSize }
}

/// Accent colors as swatches; the system choice is the multicolor ring macOS uses for it.
private struct AccentSwatches: View {
    @Binding var selection: String
    private var choices: [(key: String, title: String)] { [("system", L("跟随系统")), ("indigo", L("靛蓝")), ("blue", L("蓝")), ("teal", L("青绿")), ("purple", L("紫"))] }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage
        HStack(spacing: 8) {
            ForEach(choices, id: \.key) { choice in
                let selected = selection == choice.key
                Button { selection = choice.key } label: {
                    swatch(choice.key).frame(width: 16, height: 16)
                        .padding(3)
                        .overlay(Circle().strokeBorder(selected ? Color.primary.opacity(0.55) : .clear, lineWidth: 1.5))
                        .contentShape(Circle())
                }.buttonStyle(.plain).help(choice.title)
                    .accessibilityLabel(choice.title).accessibilityAddTraits(selected ? .isSelected : [])
            }
            Text(choices.first { $0.key == selection }?.title ?? L("跟随系统")).font(AppFont.caption).foregroundStyle(.secondary).frame(minWidth: 48, alignment: .leading)
        }.accessibilityElement(children: .contain).accessibilityLabel(L("强调色"))
    }
    @ViewBuilder private func swatch(_ key: String) -> some View {
        if key == "system" {
            Circle().fill(AngularGradient(colors: [.red, .orange, .yellow, .green, .blue, .purple, .red], center: .center))
                .overlay(Circle().fill(Color(nsColor: .controlAccentColor)).padding(4))
        } else {
            Circle().fill(Palette.accent(named: key))
        }
    }
}

/// Quota card styles as small pictures of each layout, so the choice shows what it looks like.
private struct QuotaStyleThumbnails: View {
    @Binding var selection: String
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage
        HStack(spacing: 8) {
            ForEach(QuotaCardStyle.allCases) { style in
                let selected = (QuotaCardStyle(rawValue: selection) ?? .card) == style
                Button { selection = style.rawValue } label: {
                    VStack(spacing: 4) {
                        picture(style).frame(width: 46, height: 24).foregroundStyle(selected ? Palette.accent : Color.secondary)
                        Text(style.title).font(AppFont.caption).foregroundStyle(selected ? Color.primary : Color.secondary).lineLimit(1)
                    }
                    .frame(width: 64).padding(.vertical, 6)
                    .background(RoundedRectangle(cornerRadius: DesignTokens.radiusControl).fill(selected ? Palette.accent.opacity(DesignTokens.controlTintOpacity) : Color.primary.opacity(0.03)))
                    .overlay(RoundedRectangle(cornerRadius: DesignTokens.radiusControl).strokeBorder(selected ? Palette.accent : Palette.cardBorder, lineWidth: selected ? 1.5 : 1))
                    .contentShape(RoundedRectangle(cornerRadius: DesignTokens.radiusControl))
                }.buttonStyle(.plain).help(style.help)
                    .accessibilityLabel(style.help).accessibilityAddTraits(selected ? .isSelected : [])
            }
        }
    }
    @ViewBuilder private func picture(_ style: QuotaCardStyle) -> some View {
        switch style {
        case .card:
            VStack(alignment: .leading, spacing: 4) {
                Capsule().frame(width: 24, height: 3)
                Capsule().opacity(0.45).frame(height: 3)
                Capsule().opacity(0.45).frame(width: 34, height: 3)
            }.padding(4).overlay(RoundedRectangle(cornerRadius: 3).strokeBorder(lineWidth: 1).opacity(0.5))
        case .dial:
            HStack(spacing: 6) {
                ForEach(0..<2, id: \.self) { index in
                    Circle().trim(from: 0.12, to: index == 0 ? 0.88 : 0.6).stroke(style: StrokeStyle(lineWidth: 2.5, lineCap: .round)).rotationEffect(.degrees(90)).frame(width: 16, height: 16)
                }
            }
        case .tile:
            HStack(spacing: 4) {
                ForEach(0..<2, id: \.self) { _ in
                    Circle().stroke(lineWidth: 2).frame(width: 8, height: 8).frame(width: 18, height: 18)
                        .overlay(RoundedRectangle(cornerRadius: 3).strokeBorder(lineWidth: 1).opacity(0.5))
                }
            }
        }
    }
}


private struct ExistingMappingRow: View {
    @SurfaceModel var model: AppModel
    let name: String
    @State private var editing = false
    @State private var from = ""
    @State private var to = ""
    @State private var baseline: Settings?
    @State private var confirmRemoval = false
    @State private var busy = false
    @State private var error: String?
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        VStack(alignment: .leading, spacing: 6) {
            if editing {
                HStack {
                    TextField(L("日志模型名称"), text: $from)
                    Image(systemName: "arrow.right")
                    TextField(L("OpenRouter 模型 ID"), text: $to)
                    Button(L("保存")) { Task { await save() } }
                    Button(L("取消")) { editing = false; error = nil }
                }.disabled(busy)
                if let error { ErrorNotice(message: error).foregroundStyle(Palette.danger) }
            } else {
                HStack {
                    Text(name); Image(systemName: "arrow.right"); Text(model.settingsDraft.modelMappings[name] ?? ""); Spacer()
                    Button(L("编辑")) { baseline = model.settings; from = name; to = model.settingsDraft.modelMappings[name] ?? ""; editing = true }
                    Button { confirmRemoval = true } label: { Image(systemName: "minus.circle") }.buttonStyle(.plain).foregroundStyle(Palette.danger).accessibilityLabel(L("移除映射 ") + name)
                }
            }
        }.font(AppFont.secondary)
        // Removal only edits the draft; the normal settings save flow persists it with other draft edits.
        .confirmationDialog(L("移除模型映射「{0}」？", name), isPresented: $confirmRemoval, titleVisibility: .visible) {
            Button(L("移除"), role: .destructive) { model.settingsDraft.modelMappings.removeValue(forKey: name) }
            Button(L("取消"), role: .cancel) { }
        } message: { Text(L("从配置草稿中移除，保存配置后生效。")) }
    }
    private func save() async {
        let from = from.trimmingCharacters(in: .whitespacesAndNewlines), to = to.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !from.isEmpty, !to.isEmpty, let baseline else { error = L("请补全映射两端"); return }
        guard from == name || baseline.modelMappings[from] == nil else { error = L("日志模型名称已存在"); return }
        busy = true; error = nil; defer { busy = false }
        var next = baseline; next.modelMappings.removeValue(forKey: name); next.modelMappings[from] = to
        if await model.save(next, base: baseline) { editing = false }
        else { error = model.message ?? L("保存失败，输入已保留") }
    }
}

struct PriceCatalogRow: View, Equatable {
    static func == (lhs: Self, rhs: Self) -> Bool { lhs.price == rhs.price && lhs.original == rhs.original && lhs.edited == rhs.edited && lhs.references == rhs.references }
    let price: ModelPrice
    /// The saved price an unsaved edit replaces; its values show before the arrows.
    var original: ModelPrice? = nil
    var edited = false
    /// Model names from the logs that point at this price.
    var references = 0
    var map: () -> Void
    var edit: () -> Void
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    private func value(_ key: KeyPath<ModelPrice, Double?>) -> String {
        let next = price[keyPath: key].map { Format.money($0 * 1e6) } ?? "—"
        guard let original, original[keyPath: key] != price[keyPath: key] else { return next }
        return (original[keyPath: key].map { Format.money($0 * 1e6) } ?? "—") + " → " + next
    }
    private func amount(_ key: KeyPath<ModelPrice, Double?>, _ tint: Color, full: Bool) -> some View {
        HStack(spacing: 6) {
            Text(key == \.input ? L("输入") : L("输出")).font(AppFont.secondary)
            Text(full ? value(key) : price[keyPath: key].map { Format.money($0 * 1e6) } ?? "—")
                .monospacedDigit().fontWeight(.semibold)
        }
        .frame(minWidth: 94, alignment: .trailing).fixedSize().help(value(key))
        .padding(.horizontal, 8).padding(.vertical, 5)
        .background(tint.opacity(0.11), in: RoundedRectangle(cornerRadius: 6))
        .overlay(alignment: .leading) { Capsule().fill(tint).frame(width: 3).padding(.vertical, 4) }
    }
    var body: some View {
        let _ = interfaceLanguage
        let name = Text(price.id).fontWeight(.medium).lineLimit(1).truncationMode(.middle).help(price.id)
        let mapping = Button(action: map) {
            Label(references > 0 ? L("{0} 个模型名引用", references) : L("映射模型名…"), systemImage: "link")
        }.help(L("把日志里的其他模型名指向这个价格"))
        HStack(spacing: 8) {
            name.frame(minWidth: 68, maxWidth: .infinity, alignment: .leading)
            if edited {
                Image(systemName: "pencil.circle.fill").foregroundStyle(Palette.accent).help(L("已修改"))
            }
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) {
                    amount(\.input, .blue, full: true)
                    amount(\.output, Palette.ok, full: true)
                    mapping.labelStyle(.titleOnly).frame(minWidth: 108, alignment: .trailing)
                }.fixedSize()
                HStack(spacing: 8) {
                    amount(\.input, .blue, full: false)
                    amount(\.output, Palette.ok, full: false)
                    mapping.labelStyle(.iconOnly)
                }.fixedSize()
            }.layoutPriority(1)
            Button(L("编辑"), action: edit).accessibilityLabel(L("编辑价格 ") + price.id)
        }.font(AppFont.body).padding(.horizontal, 10).padding(.vertical, 7)
            .background(edited ? Palette.accent.opacity(0.08) : Color(nsColor: .controlBackgroundColor), in: RoundedRectangle(cornerRadius: DesignTokens.radiusControl))
            .accessibilityElement(children: .contain).accessibilityValue(edited ? L("已修改") : "")
    }
}

struct ProxyFields: View {
    @Binding var proxy: ProxySettings
    var inherit = false
    @State private var address: ProxyAddressDraft
    var inheritedProxy = ProxySettings()
    var testURLs: [String]?
    @State private var oldResult = false
    @State private var result: NetworkTest?
    @State private var testing = false
    @State private var testError: String?
    @State private var testEngine = EngineClient(configurationOnly: true, idleTimeout: 60)
    init(proxy: Binding<ProxySettings>, inherit: Bool = false, inheritedProxy: ProxySettings = ProxySettings(), testURLs: [String]? = nil) {
        _proxy = proxy; self.inherit = inherit; self.inheritedProxy = inheritedProxy; self.testURLs = testURLs
        _address = State(initialValue: ProxyAddressDraft(url: proxy.wrappedValue.url))
    }
    private func testConnection() async {
        testing = true; testError = nil; result = nil; oldResult = false
        defer { testing = false }
        do {
            let effective = proxy.mode == "inherit" ? inheritedProxy : proxy
            let data = try JSONEncoder().encode(effective)
            var params: [String: Any] = ["proxy": try JSONSerialization.jsonObject(with: data), "force":true]
            if let testURLs { params["urls"] = testURLs }
            result = try await testEngine.call("network.test", params: params)
        } catch { testError = L("请检查连接方式和测试地址") }
    }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        Group {
            Picker(L("连接方式"), selection: $proxy.mode) {
                if inherit { Text(L("跟随应用")).tag("inherit") }
                Text(L("系统代理")).tag("system"); Text(L("直连")).tag("direct"); Text(L("指定代理")).tag("custom")
            }.settingsSearchTarget("网络代理")
            if proxy.mode == "custom" {
                Picker(L("协议"), selection: $address.scheme) {
                    Text("HTTP").tag("http"); Text("HTTPS").tag("https"); Text("SOCKS5").tag("socks5"); Text("SOCKS5H").tag("socks5h"); Text(L("自定义 URL")).tag("url")
                }
                if address.scheme == "url" { TextField(L("代理 URL"), text: $address.customURL) }
                else { TextField("Host", text: $address.host); LabeledContent(L("端口")) { TextField(L("端口"), text: $address.port).labelsHidden().frame(width: DesignTokens.fieldShortWidth) } }
            }
            HStack {
                Button(testing ? L("测试中…") : L("测试连接")) { Task { await testConnection() } }.disabled(testing)
                if let result { Text(result.label).help(result.detail).foregroundStyle(result.status == "ok" ? Color.secondary : Palette.warn) }
            }
            if let result {
                VStack(alignment:.leading, spacing:6) {
                    if oldResult { Label(L("旧配置的测试结果"), systemImage:"clock.arrow.circlepath").stateLabel(Palette.warn) }
                    HStack {
                        Text(result.mode == "system" ? L("系统代理") : result.mode == "direct" ? L("直连") : L("代理")).fontWeight(.semibold)
                        Spacer()
                        Text(Format.date(result.testedAt)).font(AppFont.secondary)
                    }
                    ForEach(Array(result.sites.enumerated()),id:\.offset) { _,site in
                        Divider()
                        HStack {
                            Text(site.host).lineLimit(2).truncationMode(.middle).textSelection(.enabled)
                            Spacer()
                            Label(site.reading, systemImage:site.latencyMs == nil ? "exclamationmark.triangle" : "checkmark.circle")
                                .stateLabel(site.latencyMs == nil ? Palette.warn : Palette.ok).fixedSize()
                        }
                    }
                }.monospacedDigit().font(AppFont.body).readingBlock()
            }
            if let testError { ErrorNotice(message: testError).foregroundStyle(Palette.warn) }
        }
        .disabled(testing)
        .updateOperation(L("编辑器代理检测"), active: false)
        .onChange(of: address) { _, _ in oldResult = true; testError = nil }
        .onChange(of: proxy.mode) { _, _ in oldResult = true; testError = nil }
        .onChange(of: testURLs) { _, _ in oldResult = true; testError = nil }
        .onChange(of: address.scheme) { old, scheme in
            if scheme == "url", old != "url" { var prior = address; prior.scheme = old; address.customURL = prior.url }
        }
        .onChange(of: address) { _, value in proxy.url = value.url }
        .onChange(of: proxy.mode) { _, mode in if mode == "custom" { proxy.url = address.url } }
    }
}

struct SourceEditor: View {
    @Environment(\.dismiss) private var dismiss
    @State private var initialDraft = ""
    @State private var confirmDiscard = false
    private var draftValue: String { draftSnapshot(source) }
    private func cancel() { if !initialDraft.isEmpty && initialDraft != draftValue { confirmDiscard = true } else { dismiss() } }
    @State var source: AgentSource
    @State private var saving = false
    @State private var error: String?
    var hosts: [Host]
    var appProxy = ProxySettings(), testURLs: [String]?
    var onSave: (AgentSource) async throws -> Void
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        VStack(spacing: 0) {
            HStack { Text(L("目录设置")).font(AppFont.title); Spacer() }.padding(22)
            Form {
                // Agent and location identify the directory and are fixed once it exists.
                LabeledContent("Agent") { Text(Format.provider(source.provider)) }
                if source.provider != "deepseek" {
                    LabeledContent(L("位置")) {
                        Text(source.hostId.map { id in hosts.first { $0.id == id }.map { $0.name.isEmpty ? $0.target : $0.name } ?? id } ?? L("本机"))
                    }
                }
                if source.subscription != nil {
                    Text(L("此来源只查询订阅；历史请在机器与采集中添加独立目录。")).font(AppFont.secondary).foregroundStyle(.secondary)
                } else if source.provider == "deepseek" {
                    Text(L("API Key 请在账户页添加或更新。")).font(AppFont.secondary).foregroundStyle(.secondary)
                    DisclosureGroup(L("高级设置")) { LabeledContent(L("API Key 文件（可选）")) { TextField(L("API Key 文件（可选）"), text: $source.path).labelsHidden() } }
                } else {
                    HStack {
                        LabeledContent(L("数据目录")) { TextField(L("数据目录"), text: $source.path).labelsHidden() }
                        if source.hostId == nil {
                            Button(L("选择")) { let panel = NSOpenPanel(); panel.canChooseDirectories = true; panel.canChooseFiles = true; panel.showsHiddenFiles = true; if panel.runModal() == .OK, let url = panel.url { source.path = url.path } }
                        }
                    }
                }
                if source.managedHomeId != nil { Text(L("更换目录会解除旧账户连接，保留原文件和凭据。之后请读取新目录的登录。")).font(AppFont.secondary).foregroundStyle(.secondary) }
                DisclosureGroup(source.hostId == nil ? L("高级连接选项 · CLI / 代理") : L("高级连接选项 · CLI")) {
                if source.provider == "antigravity" { LabeledContent(L("agy 程序")) { TextField(L("agy 程序"), text: Binding(get: { source.agyBinary ?? "agy" }, set: { source.agyBinary = $0 })).labelsHidden() } }
                if source.provider == "codex" { LabeledContent(L("Codex 程序")) { TextField(L("Codex 程序"), text: $source.codexBinary).labelsHidden() } }
                if ["custom", "kimi", "deepseek-harness", "codebuddy"].contains(source.provider) || CoreContract.subscriptionModes[source.provider] != nil { LabeledContent(L("额度查询命令")) { TextField(L("额度查询命令"), text: $source.quotaCommand).labelsHidden() } }
                if source.hostId == nil {
                    ProxyFields(proxy: Binding(get: { source.proxy ?? ProxySettings(mode: "inherit") }, set: { source.proxy = $0.mode == "inherit" ? nil : $0 }), inherit: true, inheritedProxy: appProxy, testURLs: testURLs)
                }
                }
                if let error { ErrorNotice(message: error).foregroundStyle(Palette.warn) }
            }.formStyle(AdaptiveGroupedFormStyle()).background(OverlayScrollStyle()).textFieldStyle(.aieyes).disabled(saving)
            HStack {
                Spacer(); Button(L("取消")) { cancel() }.keyboardShortcut(.cancelAction).disabled(saving)
                Button(saving ? L("处理中…") : L("保存")) { Task { await save() } }.buttonStyle(.aieyesPrimary).keyboardShortcut(.defaultAction).disabled(saving)
            }.padding(20)
        }.font(AppFont.body).frame(width: DesignTokens.dialogSourceWidth, height: EditorLayout.height(660))
        .interactiveDismissDisabled(saving || initialDraft != draftValue)
        .updateDraftGuard(L("数据源"), snapshot: draftValue, dirty: !initialDraft.isEmpty && initialDraft != draftValue, saving: saving, save: { await save(); return error == nil }, discard: { dismiss() })
        .onAppear { if initialDraft.isEmpty { initialDraft = draftValue } }
        .discardDraftConfirmation($confirmDiscard) { dismiss() }
    }
    private func save() async {
        saving = true; error = nil; defer { saving = false }
        do {
            var next = source
            if !["antigravity", "deepseek"].contains(next.provider), CoreContract.subscriptionModes[next.provider] == nil, next.path.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { throw ClientError.message(L("请输入数据目录")) }
            if next.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { next.name = Format.provider(next.provider) }
            if next.provider == "deepseek" { next.hostId = nil }
            try await onSave(next)
        } catch { self.error = error.localizedDescription }
    }
}

struct HostEditor: View {
    @Environment(\.dismiss) private var dismiss
    @State private var initialDraft = ""
    @State private var confirmDiscard = false
    private var draftValue: String { draftSnapshot(host) + password + devices }
    private func cancel() { guard !saving else { return }; if !initialDraft.isEmpty && initialDraft != draftValue { confirmDiscard = true } else { dismiss() } }
    @State var host: Host
    var model: AppModel? = nil
    var initialSection: String? = nil
    @State private var advancedExpanded = false
    @FocusState private var shellFocused: Bool
    @State private var importSSH = false
    @State var password = ""
    var onSave: (Host, String) async throws -> Void
    @State private var saving = false
    @State private var saveError: String?
    @State private var devices = ""
    @State private var discovered: [String: [DeviceMetric]] = [:]
    @State private var discovering = false
    @State private var discoveryRequest = UUID()
    @State private var discoveryInfo: String?
    private var connectionIdentity: String { host.connectionIdentity + password }
    private var hostTargetValid: Bool { host.id == "local" || !host.target.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    @State private var discoveryError: String?
    private let discoveryEngine = EngineClient(configurationOnly: true, idleTimeout: 60)
    private var groups: [(String, String)] { [("cpu","CPU"),("memory",L("内存")),("gpu","GPU"),("filesystems",L("文件系统")),("disk",L("磁盘 I/O")),("network",L("网络"))] }
    private let detailGroups = ["cpuTimes":"cpu", "memoryCache":"memory", "swap":"memory", "fsAvailable":"filesystems", "fsType":"filesystems", "inodes":"filesystems", "diskIops":"disk", "diskBusy":"disk", "networkTotals":"network", "networkErrors":"network", "gpuMemory":"gpu", "gpuThermals":"gpu"]
    private var tokens: [String] { MonitorSelection.parse(devices) }
    private func deviceOptions(_ group: String) -> [SelectionOption] {
        let rows = (discovered[group] ?? []).filter { group != "cpu" || $0.id != "cpu" }
        let known = Set(rows.map(\.id))
        let missing = MonitorSelection.deviceIDs(tokens, group: group).subtracting(known).sorted()
        return rows.map { device in SelectionOption(id: device.id, label: device.id + (device.type.map { " · " + $0 } ?? device.name.map { " · " + $0 } ?? "")) }
            + missing.map { SelectionOption(id: $0, label: $0, unavailable: true) }
    }
    private func discover() async {
        discovering = true; defer { discovering = false }; discoveryError = nil; discoveryInfo = nil
        let request = UUID(), identity = connectionIdentity; discoveryRequest = request
        do {
            var testingHost = host
            var temporaryReference: String?
            if host.authMode == "password", !password.isEmpty {
                let saved: [String: String] = try await discoveryEngine.call("hosts.credentials.save", params: ["password": password])
                temporaryReference = saved["passwordRef"]; testingHost.passwordRef = temporaryReference
            }
            defer { if let reference = temporaryReference { Task { let _: Acknowledgement? = try? await discoveryEngine.call("hosts.credentials.delete", params: ["passwordRef": reference]) } } }
            let data = try JSONEncoder().encode(testingHost)
            let object = try JSONSerialization.jsonObject(with: data)
            let sample: MetricSample = try await discoveryEngine.call("hosts.discover", params: ["host": object])
            guard request == discoveryRequest, identity == connectionIdentity else { return }
            discoveryInfo = L("从 {0} 读取 · {1}", testingHost.target, Format.time(Date().timeIntervalSince1970))
            for (group, rows) in [("cpu",sample.cpu),("gpu",sample.gpu),("filesystems",sample.filesystems),("disk",sample.disk),("network",sample.network)] {
                if let rows { discovered[group] = rows }
            }
            let failed = sample.errors.keys.sorted().map { key in (groups.first { $0.0 == key }?.1 ?? key) + L("读取失败") }
            discoveryError = failed.isEmpty ? nil : failed.joined(separator: " · ")
        } catch { if request == discoveryRequest, identity == connectionIdentity { discoveryError = error.localizedDescription } }
    }
    private func devicePicker(_ group: String, _ label: String) -> some View {
        let options = deviceOptions(group)
        return MultiSelectPicker(title: label, options: options,
            selected: MonitorSelection.selected(tokens, group: group, available: Set(options.map(\.id)), recommended: group == "filesystems" ? Set((discovered[group] ?? []).filter { MonitorSelection.recommendedFilesystem($0.id,type: $0.type) }.map(\.id)) : nil),
            all: tokens.contains(group + ":__all__") || (group != "filesystems" && !tokens.contains { $0.hasPrefix(group + ":") })) { selected, all in
                devices = MonitorSelection.write(tokens, group: group, selected: selected, all: all).joined(separator: ", ")
            }.disabled(!host.metrics.contains(group))
    }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        VStack(spacing: 0) {
            HStack { Text(host.id == "local" ? L("本机监测") : L("SSH 主机")).font(AppFont.title); Spacer() }.padding(22)
            Form {
                if host.id != "local" {
                Label(L("1 · SSH 连接"),systemImage:"network").font(AppFont.section)
                if let model { Button(L("从 SSH 配置导入")) { importSSH = true }.sheet(isPresented: $importSSH) { SSHConfigImportView(model: model) { if initialDraft == draftValue { dismiss() } } } }
                LabeledContent(L("名称")) { TextField(L("名称"), text: $host.name).labelsHidden() }
                LabeledContent(L("SSH 别名或地址（必填）")) { TextField(L("SSH 别名或地址（必填）"), text: $host.target, prompt: Text(L("my-server 或 user@host"))).labelsHidden() }
                LabeledContent(L("端口")) { TextField(L("端口"), text: Binding(get: { host.port.map(String.init) ?? "" }, set: { host.port = Int($0) }), prompt: Text(L("跟随配置"))).labelsHidden().frame(width: DesignTokens.fieldHintWidth) }
                Picker(L("登录方式"), selection: Binding(get: { host.authMode ?? "ssh" }, set: { host.authMode = $0 })) {
                    Text(L("SSH 配置 / 密钥")).tag("ssh"); Text(L("用户名和密码")).tag("password")
                }
                LabeledContent(L("用户名")) { TextField(L("用户名"), text: Binding(get: { host.username ?? "" }, set: { host.username = $0 }), prompt: Text(L("跟随地址或 SSH 配置"))).labelsHidden() }
                if host.authMode == "password" { LabeledContent(L("密码（留空保留）")) { SecureField(L("密码（留空保留）"), text: $password).labelsHidden() } }
                else { HStack { LabeledContent(L("密钥路径")) { TextField(L("密钥路径"), text: $host.identityFile, prompt: Text(L("跟随 SSH 配置"))).labelsHidden() }; Button(L("选择…")) { let panel = NSOpenPanel(); panel.showsHiddenFiles = true; if panel.runModal() == .OK { host.identityFile = panel.url?.path ?? host.identityFile } } } }
                }
                Button(discovering ? L("读取中…") : L("连接并读取设备")) { Task { await discover() } }.buttonStyle(.aieyesTinted).disabled(discovering || !hostTargetValid)
                if let discoveryInfo { Text(discoveryInfo).font(AppFont.secondary).foregroundStyle(.secondary) }
                if let discoveryError { ErrorNotice(message: discoveryError).font(AppFont.secondary).foregroundStyle(Palette.warn) }
                DisclosureGroup(host.id == "local" ? L("监控指标与设备") : L("2 · 监控指标与设备")) {
                Section {
                    MultiSelectPicker(title: L("采集项目"), options: groups.map { SelectionOption(id: $0.0, label: $0.1) }, selected: Set(host.metrics)) { selected, _ in
                        host.metrics = selected.sorted()
                    }
                }
                Section(L("设备")) {

                    ForEach(groups.filter { $0.0 != "memory" }, id: \.0) { group, label in devicePicker(group, label) }
                }
                Section {
                    MultiSelectPicker(title: L("显示细分项"), options: Host.detailOptions.filter { $0.0 == "uptime" || host.metrics.contains(detailGroups[$0.0] ?? "") }.map { SelectionOption(id: $0.0, label: $0.1) }, selected: Set(host.details ?? Host.detailOptions.map { $0.0 })) { selected, _ in
                        host.details = selected.sorted()
                    }
                }
                }
                DisclosureGroup(L("高级设置"), isExpanded: $advancedExpanded) {
                    if host.id != "local" { LabeledContent(L("远程 Shell")) { TextField(L("远程 Shell"), text: $host.shell).labelsHidden().focused($shellFocused) } }
                    LabeledContent(L("设备表达式")) { TextField(L("设备表达式"), text: $devices, prompt: Text("network:eth0, gpu:0, filesystems:/")).labelsHidden().help(L("留空使用推荐设备；文件系统默认隐藏虚拟挂载。全选可显示全部")) }
                }
            }.formStyle(AdaptiveGroupedFormStyle()).background(OverlayScrollStyle()).textFieldStyle(.aieyes).disabled(saving)
            if let saveError { ErrorNotice(message: saveError) }
            HStack { Spacer(); Button(L("取消")) { cancel() }.keyboardShortcut(.cancelAction).disabled(saving); Button(saving ? L("保存中…") : L("保存")) { Task { guard !saving else { return }; saving = true; saveError = nil; defer { saving = false }; host.devices = MonitorSelection.parse(devices); if host.name.isEmpty { host.name = host.target }; do { try await onSave(host, password) } catch { saveError = error.localizedDescription } } }.buttonStyle(.aieyesPrimary).keyboardShortcut(.defaultAction).disabled(!hostTargetValid || saving) }.padding(20)
        }.font(AppFont.body).frame(width: DesignTokens.dialogHostWidth, height: EditorLayout.height(650)).onChange(of: connectionIdentity) { _, _ in discoveryRequest = UUID(); discovered = [:]; discoveryInfo = nil; discoveryError = L("连接配置已更改，请重新读取设备") }
        .updateDraftGuard(host.id == "local" ? L("本机监测") : L("SSH 主机"), snapshot: draftValue, dirty: !initialDraft.isEmpty && initialDraft != draftValue, saving: saving || discovering, save: {
            saving = true; defer { saving = false }; saveError = nil
            host.devices = MonitorSelection.parse(devices); if host.name.isEmpty { host.name = host.target }
            do { try await onSave(host,password); return true } catch { saveError = error.localizedDescription; return false }
        }, discard: { dismiss() })
        .onAppear { devices = host.devices.joined(separator: ", "); initialDraft = draftValue; if initialSection == "shell" { advancedExpanded = true; shellFocused = true } }
        .interactiveDismissDisabled(saving || initialDraft != draftValue)
        .discardDraftConfirmation($confirmDiscard) { dismiss() }
    }
}

struct PriceEditor: View {
    @Environment(\.dismiss) private var dismiss
    @State private var initialDraft = ""
    @State private var confirmDiscard = false
    private var draftValue: String { draftSnapshot(price) + [input, output, cacheRead, cacheWrite].joined(separator: "|") }
    private func cancel() { if !initialDraft.isEmpty && initialDraft != draftValue { confirmDiscard = true } else { dismiss() } }
    @State var price: ModelPrice
    let fixedID: Bool
    var onSave: (ModelPrice) async throws -> Void
    @State private var input = ""
    @State private var output = ""
    @State private var cacheRead = ""
    @State private var cacheWrite = ""
    @State private var saving = false
    @State private var error: String?
    private var valid: Bool { [input, output, cacheRead, cacheWrite].map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.allSatisfy { $0.isEmpty || Double($0).map { $0.isFinite && $0 >= 0 } == true } }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        VStack(spacing: 0) {
            VStack(alignment: .leading, spacing: 6) {
                HStack { Text(L("模型价格")).font(AppFont.title); Spacer(); Text(L("USD / 百万 Token")).font(AppFont.secondary).foregroundStyle(.secondary) }
            }.padding(.horizontal, 22).padding(.vertical, 12)
            Form {
                LabeledContent(L("模型 ID")) { TextField(L("模型 ID"), text: $price.id, prompt: Text("openai/model-name")).labelsHidden().disabled(fixedID) }
                LabeledContent(L("显示名称")) { TextField(L("显示名称"), text: $price.name).labelsHidden() }
                LabeledContent(L("输入")) { TextField(L("输入"), text: $input, prompt: Text(L("待定价"))).labelsHidden().frame(width: DesignTokens.fieldPriceWidth) }; LabeledContent(L("输出")) { TextField(L("输出"), text: $output, prompt: Text(L("待定价"))).labelsHidden().frame(width: DesignTokens.fieldPriceWidth) }
                LabeledContent(L("缓存读取")) { TextField(L("缓存读取"), text: $cacheRead, prompt: Text(L("待定价"))).labelsHidden().frame(width: DesignTokens.fieldPriceWidth) }; LabeledContent(L("缓存写入")) { TextField(L("缓存写入"), text: $cacheWrite, prompt: Text(L("待定价"))).labelsHidden().frame(width: DesignTokens.fieldPriceWidth) }
                if !valid { Text(L("价格须为大于或等于 0 的数字；留空表示待定价。")).foregroundStyle(Palette.warn) }
                if let error { ErrorNotice(message: error).accessibilityLabel(L("保存失败，") + error) }
            }.formStyle(AdaptiveGroupedFormStyle()).background(OverlayScrollStyle()).textFieldStyle(.aieyes).disabled(saving)
            HStack {
                Spacer()
                Button(L("取消")) { cancel() }.keyboardShortcut(.cancelAction).disabled(saving)
                // The change waits in the price list until "Save & recalculate".
                Button(saving ? L("保存中…") : L("完成")) { Task { await save() } }.buttonStyle(.aieyesPrimary).keyboardShortcut(.defaultAction).disabled(saving || !valid || price.id.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }.padding(20)
        }.font(AppFont.body).frame(width: DesignTokens.dialogPriceWidth, height: EditorLayout.height(470)).interactiveDismissDisabled(saving || initialDraft != draftValue)
            .updateDraftGuard(L("模型价格"), snapshot: draftValue, dirty: !initialDraft.isEmpty && initialDraft != draftValue, saving: saving, save: { guard valid, !price.id.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { error = L("请填写模型 ID 和有效的非负价格"); return false }; await save(); return error == nil }, discard: { dismiss() })
            .onAppear { input = price.input.map { String($0 * 1e6) } ?? ""; output = price.output.map { String($0 * 1e6) } ?? ""; cacheRead = price.cacheRead.map { String($0 * 1e6) } ?? ""; cacheWrite = price.cacheWrite.map { String($0 * 1e6) } ?? ""; initialDraft = draftValue }
            .discardDraftConfirmation($confirmDiscard) { dismiss() }
    }
    private func save() async {
        guard !saving else { return }
        saving = true; error = nil; defer { saving = false }
        var next = price
        next.id = next.id.trimmingCharacters(in: .whitespacesAndNewlines)
        next.input = Double(input.trimmingCharacters(in: .whitespacesAndNewlines)).map { $0 / 1e6 }; next.output = Double(output.trimmingCharacters(in: .whitespacesAndNewlines)).map { $0 / 1e6 }
        next.cacheRead = Double(cacheRead.trimmingCharacters(in: .whitespacesAndNewlines)).map { $0 / 1e6 }; next.cacheWrite = Double(cacheWrite.trimmingCharacters(in: .whitespacesAndNewlines)).map { $0 / 1e6 }
        do { try await onSave(next) } catch { self.error = error.localizedDescription }
    }
}

enum EditorLayout {
    static func height(_ preferred: CGFloat) -> CGFloat { min(preferred, max(350, ((NSApp.keyWindow?.screen ?? NSScreen.main)?.visibleFrame.height ?? 800) - 110)) }
}

struct DangerConfirmation: View {
    var title: String, explanation: String, affected: [String], confirmLabel: String
    var cancel: () -> Void, confirm: () -> Void
    @FocusState private var cancelFocused: Bool
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        VStack(alignment: .leading, spacing: 16) {
            Text(title).font(AppFont.section)
            if title.hasPrefix(L("移除服务器「")) {
                Label(explanation,systemImage:"exclamationmark.triangle").font(AppFont.body).fixedSize(horizontal:false,vertical:true).readingBlock(Palette.warn)
            } else { Text(explanation).font(AppFont.body).fixedSize(horizontal: false, vertical: true) }
            if !affected.isEmpty { ScrollView { VStack(alignment: .leading, spacing: 8) { ForEach(Array(affected.enumerated()), id: \.offset) { _, name in Text(name).frame(maxWidth: .infinity, alignment: .leading) } } }.frame(maxHeight: 180) }
            HStack { Spacer(); Button(L("取消"), action: cancel).focused($cancelFocused).keyboardShortcut(.cancelAction); Button(confirmLabel, role: .destructive, action: confirm) }
        }.padding(DesignTokens.dialogPadding).frame(width: DesignTokens.dialogConfirmationWidth).onAppear { cancelFocused = true }
        .updateDraftGuard(title, snapshot: "", dirty: false, saving: false, save: { false }, discard: cancel)
    }
}

func draftSnapshot<T: Encodable>(_ value: T) -> String {
    let encoder = JSONEncoder(); encoder.outputFormatting = .sortedKeys
    return (try? encoder.encode(value)).flatMap { String(data: $0, encoding: .utf8) } ?? ""
}
extension View {
    func discardDraftConfirmation(_ presented: Binding<Bool>, discard: @escaping () -> Void) -> some View {
        alert(L("放弃未保存的编辑？"), isPresented: presented) {
            Button(L("继续编辑"), role: .cancel) { }
            Button(L("放弃更改"), role: .destructive, action: discard)
        } message: { Text(L("此编辑器的输入尚未保存，放弃后无法恢复。")) }
    }
}

private struct ChartPalettePreview: View {
    let preset: String, contrast: String
    private let heights: [CGFloat] = [0.54, 0.82, 0.66, 0.94, 0.44, 0.74, 0.60, 0.88, 0.50, 0.70]
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        HStack(spacing: 12) {
            ForEach([false, true], id: \.self) { dark in
                VStack(alignment: .leading, spacing: 8) {
                    Text(dark ? L("深色") : L("浅色")).font(AppFont.secondary).foregroundStyle(dark ? Color.white : Color.black)
                    HStack(alignment: .bottom, spacing: 5) {
                        ForEach(Array(Palette.chartPreset(named: preset).colors(dark: dark, contrast: contrast).enumerated()), id: \.offset) { index, hex in
                            RoundedRectangle(cornerRadius: 2).fill(Palette.adaptive(hex, hex)).frame(height: heights[index] * 48).frame(maxWidth: .infinity)
                        }
                    }.frame(height: 48, alignment: .bottom)
                }.padding(12).frame(maxWidth: .infinity).background(Palette.adaptive(dark ? DesignTokens.panelDark : DesignTokens.panelLight, dark ? DesignTokens.panelDark : DesignTokens.panelLight), in: RoundedRectangle(cornerRadius: DesignTokens.radiusControl))
                .accessibilityElement(children: .ignore).accessibilityLabel(L("{0}背景柱形图配色预览" , dark ? L("深色") : L("浅色")))
            }
        }
    }
}

private struct StorageSettings: View {
    let engine: EngineClient
    let hosts: [Host]
    private struct Report: Decodable {
        struct Site: Decodable { let name: String; let bytes: Int64 }
        let sites: [Site]
        let lastMaintenance: Int64?
        let allocated: Int64
        let groups: [String:Int64]
        let reasons: [String:[Int64]]?
        let token: String
        let automatic: Bool
        let candidates: Int
        let bytes: Int64
        let skipped: Int
        let archived: Bool
        let authorized: [String]
    }
    private struct ResultRow: Decodable { var reasons: [String:[Int64]]?; var removed: Int64?; var skipped: Int? }
    @State private var restorePrompt = false
    @State private var report: Report?
    @State private var busy = false
    @State private var message = ""
    private func size(_ value: Int64) -> String { ByteCountFormatter.string(fromByteCount: value, countStyle: .binary) }
    private func run(_ method: String = "storage.preview", _ params: [String:Any] = [:]) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        message = ""
        do {
            if method != "storage.preview" {
                let result: ResultRow = try await engine.call(method, params: params)
                if let removed = result.removed {
                    message = L("已清理") + " " + size(removed) + " · " + L("跳过项目") + " \(result.skipped ?? 0)"
                    if result.reasons?["failed"] != nil { message += " " + L("部分文件未通过清理复核，请检查文件身份、配置、恢复副本和写入权限。") }
                }
            }
            report = try await engine.call("storage.preview")
        } catch { message = error.localizedDescription }
    }
    @State private var cleanupPrompt = false
    private func overview(_ r: Report) -> some View {
        Section(L("空间概览")) {
                let labels = ["hooks":L("独立 Hook 程序"), "plugins":L("隔离环境插件缓存"), "logs":L("隔离环境诊断日志"), "runtime":L("辅助程序"), "accounts":L("账号运行环境"), "database":L("数据库与历史"), "backups":L("历史备份"), "wakeups":L("定时唤醒"), "pets":L("桌宠"), "other":L("其他")]
                let keys = r.groups.keys.sorted(), total = r.groups.values.reduce(0,+)
                LabeledContent(L("本机"), value: size(total)).font(.title3.bold())
                if r.bytes > 0 { Text(L("预计可清理 {0}", size(r.bytes))).font(.caption).foregroundStyle(Palette.ok).padding(6).background(Palette.ok.opacity(0.1), in: Capsule()) }
                if total > 0 {
                    GeometryReader { geometry in
                        HStack(spacing: 0) {
                            ForEach(keys, id: \.self) { key in
                                Palette.category(key).frame(width: geometry.size.width * CGFloat(r.groups[key] ?? 0) / CGFloat(total))
                            }
                        }
                    }.frame(height: 10).clipShape(Capsule()).accessibilityHidden(true)
                }
                ForEach(keys, id: \.self) { key in
                    LabeledContent {
                        Text(size(r.groups[key] ?? 0))
                    } label: {
                        HStack { Circle().fill(Palette.category(key)).frame(width: 9,height: 9);Text(labels[key] ?? key) }
                    }
                }
                LabeledContent(L("磁盘占用估计"), value: size(r.allocated))
                DisclosureGroup(L("按客户端目录")) {
                    ForEach(r.sites.indices, id: \.self) { index in
                        LabeledContent(r.sites[index].name, value: size(r.sites[index].bytes))
                    }
                }
                LabeledContent(L("历史压缩"), value: r.archived ? L("已开启") : L("未开启"))
                if r.archived {
                    Button(L("恢复旧版数据库格式")) { restorePrompt = true }
                        .confirmationDialog(L("恢复后将停用历史压缩，数据库占用会增加。"), isPresented: $restorePrompt, titleVisibility: .visible) {
                            Button(L("恢复旧版数据库格式"), role: .destructive) { Task { await run("storage.restore") } }
                        }
                }
        }
    }
    private func cleanup(_ r: Report) -> some View {
        let summary = L("{0} 个候选文件 · 预计释放 {1}", r.candidates, size(r.bytes))
        return Section(L("安全清理")) {
            Text(summary)
            Button(L("清理并释放 {0}…", size(r.bytes))) { cleanupPrompt = true }
                .disabled(r.candidates == 0 || r.token.isEmpty)
                .confirmationDialog(L("清理已验证文件"), isPresented: $cleanupPrompt, titleVisibility: .visible) {
                    Button(L("确认清理"), role: .destructive) { Task { await run("storage.cleanup", ["token":r.token]) } }
                } message: { Text(summary + "\n" + L("清理前会再次检查文件，跳过仍在使用或无法确认安全的项目。")) }
            DisclosureGroup(L("清理与保护明细")) {
                let reasons = [
                    ("current", L("当前共享程序")),
                    ("rollback", L("保留用于回滚")),
                    ("configured", L("当前配置仍在引用")),
                    ("backup", L("备份命令无法安全迁移")),
                    ("config", L("无法验证客户端配置")),
                    ("running", L("正在运行或无法确认进程状态")),
                    ("unknown", L("无法确认程序身份")),
                    ("recent", L("候选中未满七天（仅手动清理）")),
                    ("adapted", L("候选中需生成恢复副本")),
                ]
                Text(L("将清理")).bold()
                Text(summary).font(.caption)
                ForEach([true,false], id: \.self) { candidates in
                    let rows = reasons.filter { ["recent","adapted"].contains($0.0) == candidates && (r.reasons?[$0.0]?.first ?? 0) > 0 }
                    if !candidates && !rows.isEmpty { Text(L("已受保护并跳过")).bold() }
                    ForEach(rows, id: \.0) { item in
                        if let values = r.reasons?[item.0], values.count == 2 {
                            LabeledContent(item.1, value: "\(values[0]) · " + size(values[1]))
                        }
                    }
                }
                if (r.reasons?["adapted"]?.first ?? 0) > 0 {
                    Text(L("保留原始 Hook 配置。恢复时请在 .aieyes/restore-ready 选择指向当前程序的副本。不同安装的副本可能带有路径标识前缀。")).font(.caption).foregroundStyle(.secondary)
                }
            }
        }
    }
    var body: some View {
        Group {
            if let r = report {
                overview(r)
                cleanup(r)
                Section(L("自动维护策略")) {
                if let last = r.lastMaintenance, last > 0 {
                    LabeledContent(L("上次自动维护"), value: Date(timeIntervalSince1970: TimeInterval(last)).formatted())
                }
                Text(L("自动维护会迁移可识别的旧 Hook、清理隔离插件缓存和过期诊断日志，并在验证较新快照后回收超过 14 天的迁移备份。")).font(.caption).foregroundStyle(.secondary)
                Toggle(L("本机自动维护"), isOn: Binding(get: { r.automatic }, set: { on in Task { await run("storage.policy", ["enabled":on]) } }))
                if !hosts.isEmpty {
                    Text(L("SSH 远端维护")).font(.headline)
                    Text(L("仅维护以下主机已绑定 Codex 目录的隔离缓存与旧 Hook。")).font(.caption).foregroundStyle(.secondary)
                }
                ForEach(hosts) { host in
                    Toggle(host.name, isOn: Binding(get: { r.authorized.contains(host.id) }, set: { on in Task { await run("storage.remotePolicy", ["hostId":host.id,"enabled":on]) } }))
                }
                }.toggleStyle(.switch)
            }
            HStack {
                Button(L("分析存储空间")) { Task { await run() } }
                if busy { ProgressView().controlSize(.small) }
            }
            if !message.isEmpty { Text(message).foregroundStyle(.secondary) }
        }.disabled(busy).task { await run() }
        if busy {
            Button(L("取消扫描或清理")) { Task { let _: ResultRow? = try? await engine.call("storage.cancel") } }
        }
    }
}
