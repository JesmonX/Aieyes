import SwiftUI

private struct HostEditorRequest: Identifiable {
    let id = UUID()
    var host: Host
    var baseline: Settings
}

struct SettingsView: View {
    @SurfaceModel var model: AppModel
    @Environment(\.surfaceActive) private var parentActive
    @ObservedObject private var catalog: PriceCatalog
    private var draft: Settings {
        get { model.settingsDraft }
        nonmutating set { model.settingsDraft = newValue }
    }
    @State private var autoSaveTask: Task<Void, Never>?
    @Namespace private var generalChips
    @State private var accountEditor: AgentAccount?
    @State private var accountMachineID: String?
    @State private var accountSection: String?
    @State private var hostEditor: HostEditorRequest?
    @State private var priceEditor: ModelPrice?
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
        self.catalog = model.priceCatalog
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
            if model.settingsTab == "general" {
                FlowLayout(spacing: 8) {
                    ForEach(SettingsIndex.generalPageKeys, id: \.self) { key in
                        Button(SettingsIndex.generalPageTitle(key)) { model.generalPage = key }
                            .buttonStyle(.chip(selected: model.generalPage == key, in: generalChips, font: AppFont.body))
                    }
                }.motion(.spring, value: model.generalPage).padding(.horizontal, 22).padding(.vertical, 12)
            }
            RetainedPageHost(selection: model.settingsTab == "general" ? "general." + model.generalPage : model.settingsTab, active: parentActive || CommandLine.arguments.contains("--render")) { _ in
                switch model.settingsTab {
                case "pets": petSelection
                case "prices": prices
                case "integrations", "accounts", "codexAuth", "agyAuth": AgentsSettingsView(model: model)
                case "wakeups": WakeupsView(model: model)
                case "sources": AgentsSettingsView(model: model)
                case "servers": servers
                case "general", "connection": general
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
            DangerConfirmation(title: request.title, explanation: request.explanation, affected: request.affected, confirmLabel: request.kind == "account" ? L("归档并保留历史") : L("确认移除"), cancel: { removal = nil }, confirm: { removal = nil; Task { await model.removeConfiguration(request) } })
        }
        .sheet(item: $accountEditor) { account in AccountDevicesView(model: model, account: account, initialMachineID: accountMachineID, initialSection: accountSection) }
        .sheet(item: $hostEditor) { request in HostEditor(host: request.host, model: model) { item, password in
            try await model.saveHostConfiguration(item, password: password, base: request.baseline)
            hostEditor = nil
        } }
        .sheet(isPresented: $importSSH) { SSHConfigImportView(model: model) }
        .sheet(item: $priceEditor) { price in PriceEditor(price: price) { item in
            guard await model.savePrice(item) else { throw ClientError.message(model.message ?? L("保存失败")) }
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
    private func serverSwitch(_ id: String, resource: Bool) -> some View {
        let key = id + (resource ? ":resources" : ":agents")
        let label = resource ? L("资源监控") : L("Agent 采集")
        return HStack(spacing: 8) {
        Text(label).fixedSize(horizontal: true, vertical: false)
        Toggle(label, isOn: Binding(get: {
            if id == "local" { return resource ? model.settings.localMonitor?.enabled ?? true : model.settings.localDeviceEnabled != false }
            guard let host = model.settings.hosts.first(where: { $0.id == id }) else { return false }
            return resource ? host.monitoringEnabled != false : host.enabled
        }, set: { value in
            guard savingServerSwitches.insert(key).inserted else { return }
            Task {
                defer { savingServerSwitches.remove(key) }
                var next = model.settings
                if id == "local" {
                    if resource { var local = next.localMonitor ?? LocalMonitor(); local.enabled = value; next.localMonitor = local }
                    else { next.localDeviceEnabled = value }
                } else if let index = next.hosts.firstIndex(where: { $0.id == id }) {
                    if resource { next.hosts[index].monitoringEnabled = value }
                    else { next.hosts[index].enabled = value }
                }
                do { try await model.persistConfiguration(next) }
                catch { model.settingsMessage = error.localizedDescription }
            }
        })).labelsHidden().toggleStyle(.switch).controlSize(.small).fixedSize()
        }.disabled(savingServerSwitches.contains(key))
    }
    private var servers: some View {
        GeometryReader { geometry in VStack(spacing: 12) {
            HStack { Button(L("添加 SSH 主机"), systemImage: "plus") { editHost(Host()) }.buttonStyle(.aieyesTinted); Button(L("从 SSH 配置导入")) { importSSH = true }; Spacer(); Button(L("测试采样")) { Task { await model.sampleHosts() } }.disabled(model.hostRefreshBusy()) }.padding(.horizontal, 8)
            Form {
                serverRow((model.settings.localMonitor ?? LocalMonitor()).host, narrow: geometry.size.width < 650)
                ForEach(model.settings.hosts) { host in serverRow(host, narrow: geometry.size.width < 650) }
            }.formStyle(AdaptiveGroupedFormStyle()).background(OverlayScrollStyle())

        }.padding(.vertical, 12) }
    }
    private func serverRow(_ host: Host, narrow: Bool) -> some View {
        let local = host.id == "local", name = host.id == "local" ? L("本机") : host.name.isEmpty ? host.target : host.name
        let information = VStack(alignment: .leading, spacing: 5) {
            Text(name).font(AppFont.section).lineLimit(2).help(name)
            if !local && name != host.target { Text(host.target).font(AppFont.secondary).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle).help(host.target) }
        }.frame(maxWidth: .infinity, alignment: .leading)
        // Switches take their labels' width and wrap below each other before they
        // could overlap the buttons (English labels are wider than Chinese ones).
        let switches = ViewThatFits(in: .horizontal) {
            HStack(spacing: 16) { serverSwitch(host.id, resource: true); serverSwitch(host.id, resource: false) }
            VStack(alignment: .trailing, spacing: 8) { serverSwitch(host.id, resource: true); serverSwitch(host.id, resource: false) }
        }
        let controls = HStack(spacing: 12) {
            switches
            if narrow { Spacer(minLength: 0) }
            HStack(spacing: 8) {
                // Every row reserves the wider label so the switch columns line up.
                Button { editHost(host) } label: { ZStack { Text(L("监控设置")).hidden(); Text(L("编辑")).hidden(); Text(local ? L("监控设置") : L("编辑")) } }.accessibilityLabel(L("编辑") + name)
                if local { Color.clear.frame(width: 20, height: 20).accessibilityHidden(true) }
                else { Button { removal = model.removalRequest("host", id: host.id) } label: { Image(systemName: "minus.circle").frame(width: 20, height: 20) }.buttonStyle(.borderless).foregroundStyle(Palette.danger).help(L("移除主机")).accessibilityLabel(L("移除服务器 ") + name) }
            }.fixedSize()
        }.layoutPriority(1)
        return Group {
            if narrow { VStack(alignment: .leading, spacing: 12) { information; controls } }
            else { HStack(spacing: 12) { information; controls } }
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
        priceEditor = model.prices.first(where: { $0.id == id }) ?? ModelPrice(id: id, name: gap.model)
    }
    private var unresolvedPricingGaps: [PricingGap] {
        model.dashboard.pricingGaps.filter { !$0.resolved(prices: model.prices, mappings: model.settings.modelMappings) }
    }
    private var prices: some View {
        ScrollViewReader { reader in ScrollView { LazyVStack(alignment: .leading, spacing: 14) {
            HStack {
                SearchField(prompt: L("搜索模型"), text: $catalog.query).frame(minWidth: 160, maxWidth: .infinity)
                Button(L("智能引用")) { Task { await model.referencePrices() } }.disabled(model.busy || model.settingsSaving || model.quotaBusy)
                Button(L("同步 OpenRouter")) { Task { await model.syncPrices() } }.disabled(model.busy || model.quotaBusy)
                Button(L("添加价格")) { priceEditor = ModelPrice() }
            }
            HStack {
                Text(L("USD / 百万 Token")).font(AppFont.secondary).foregroundStyle(.secondary)
                Spacer()
                HelpNote(title: L("智能引用与重算"), text: L("智能引用按 ID、名称和版本匹配，未知供应商优先官方价格；无版本可匹配 latest，未标注 batch 不引用 batch。“保存并重算”更新历史成本。"))
                Button(model.repricing ? L("重算中…") : L("保存并重算")) { Task { await model.saveAndReprice() } }.disabled(model.settingsSaving || model.repricing).accessibilityIdentifier("save-and-reprice")
            }
            if !unresolvedPricingGaps.isEmpty {
                Section(L("待计价模型")) {
                    VStack(alignment: .leading, spacing: 10) {
                        ForEach(unresolvedPricingGaps) { gap in
                            HStack {
                                VStack(alignment: .leading, spacing: 4) { Text(gap.model).font(.system(size: DesignTokens.fontSecondary, weight: DesignTokens.weightMedium)); Text(L("缺少{0} · {1} Token" , gap.missing, Format.compact(gap.unpricedTokens))).font(AppFont.secondary).foregroundStyle(.secondary) }
                                Spacer()
                                Button(L("智能引用")) { Task { await model.referencePrices(model: gap.model) } }.disabled(model.busy || model.settingsSaving)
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
            LazyVStack(spacing: 8) {
                ForEach(catalog.filtered) { price in
                    PriceCatalogRow(price: price, map: { mappingSectionExpanded = true; mappingID = price.id; reader.scrollTo("model-mapping", anchor: .top); mappingFocused = true }, edit: { priceEditor = price }).equatable()
                }
            }
            if !catalog.loading && catalog.error == nil && catalog.filtered.isEmpty {
                Text(catalog.query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? L("同步模型价格") : L("无匹配模型")).foregroundStyle(.secondary).frame(maxWidth: .infinity).padding()
            }
        }.padding(16) }.textFieldStyle(.aieyes) }
    }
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

    private var general: some View {
        HStack(alignment: .top, spacing: 12) {

            GeometryReader { viewport in Form {
            if model.generalPage == "appearance" {
            Section(L("界面")) {
                Picker(L("语言"), selection: Binding(get: { model.settingsDraft.appearance?.language ?? AieyesLocale.language }, set: { value in var appearance = model.settingsDraft.appearance ?? AppearanceSettings(); appearance.language = value; model.settingsDraft.appearance = appearance })) {
                    Text(verbatim: "简体中文").tag("zh-CN"); Text(verbatim: "English").tag("en")
                }
                Picker(L("主题"), selection: Binding(get: { model.settingsDraft.appearance?.theme ?? "system" }, set: { value in var appearance = model.settingsDraft.appearance ?? AppearanceSettings(); appearance.theme = value; model.settingsDraft.appearance = appearance })) {
                    Text(L("跟随系统")).tag("system"); Text(L("浅色")).tag("light"); Text(L("深色")).tag("dark")
                }
                Picker(L("强调色"), selection: Binding(get: { model.settingsDraft.appearance?.accent ?? "system" }, set: { value in var appearance = model.settingsDraft.appearance ?? AppearanceSettings(); appearance.accent = value; model.settingsDraft.appearance = appearance })) {
                    Text(L("跟随系统")).tag("system"); Text(L("靛蓝")).tag("indigo"); Text(L("蓝")).tag("blue"); Text(L("青绿")).tag("teal"); Text(L("紫")).tag("purple")
                }
            }
            Section(L("账户额度")) {
                Picker(L("面板额度样式"), selection: $panelQuotaStyle) { ForEach(QuotaCardStyle.allCases) { Text($0.title).tag($0.rawValue) } }
                Picker(L("主窗口额度样式"), selection: $detailQuotaStyle) { ForEach(QuotaCardStyle.allCases) { Text($0.title).tag($0.rawValue) } }
            }
            Section(L("图表")) {
                Picker(L("图表配色"), selection: Binding(get: { model.settingsDraft.appearance?.chartPalette ?? "classic" }, set: { value in var appearance = model.settingsDraft.appearance ?? AppearanceSettings(); appearance.chartPalette = value; model.settingsDraft.appearance = appearance })) {
                    ForEach(Palette.chartPresets, id: \.id) { Text(L($0.name)).tag($0.id) }
                }
                Picker(L("图表对比度"), selection: Binding(get: { model.settingsDraft.appearance?.chartContrast ?? "high" }, set: { value in var appearance = model.settingsDraft.appearance ?? AppearanceSettings(); appearance.chartContrast = value; model.settingsDraft.appearance = appearance })) {
                    Text(L("高对比度")).tag("high"); Text(L("柔和")).tag("low")
                }
                ChartPalettePreview(preset: model.settingsDraft.appearance?.chartPalette ?? "classic", contrast: model.settingsDraft.appearance?.chartContrast ?? "high")
            }
            Section(L("菜单栏")) {
                HelpNote(title: L("菜单栏"), text: L("菜单栏显示今日全部数据，独立于页面筛选。"))
                Picker(L("显示内容"), selection: $model.settingsDraft.menuMetric) { Text(L("图标")).tag("icon"); Text(L("今日全部 Token")).tag("tokens"); Text(L("首个账户剩余额度")).tag("quota"); Text(L("首台服务器 CPU")).tag("cpu") }
                Toggle(L("菜单栏图标显示额度圆环"), isOn: menuRingBinding(\.enabled))
                if model.settingsDraft.menuQuotaRing?.enabled ?? true {
                    ForEach(0..<2, id: \.self) { slot in
                        Picker(slot == 0 ? L("圆环旁第一个值") : L("圆环旁第二个值"), selection: menuRingValue(slot)) {
                            Text(L("不显示")).tag("")
                            ForEach(MenuQuotaRing.options, id: \.self) { Text(MenuQuotaRing.optionTitle($0)).tag($0) }
                        }
                    }
                    Text(L("圆环取首个账户：上半圈 5h，下半圈 7d。可在「面板 → 账户顺序」调整首个账户。")).font(AppFont.secondary).foregroundStyle(.secondary)
                }
            }
            }
            if model.generalPage == "panel" {
            Section(L("面板")) {
                Picker(L("面板宽度"), selection: $panelWidth) { ForEach(PanelWidth.allCases) { Text($0.title).tag($0.rawValue) } }
                Text(L("紧凑宽度为 360，标准宽度为 450；屏幕放不下时面板自动收窄。")).font(AppFont.secondary).foregroundStyle(.secondary)
            }
            Section(L("面板显示账户")) { PanelAccountsView(model: model) }
            Section(L("账户顺序")) { QuotaOrderView(model: model) }
            }
            if model.generalPage == "system" { SystemIntegrationSettings() }
            if model.generalPage == "webhooks" { WebhookSettingsView(model: model, service: model.outbound) }
            if model.generalPage == "channels" { ChatChannelSettingsView(service: model.channels) }
            if model.generalPage == "desktop" {
            Section(L("等待输入快捷交互")) {
                PetInteractionSettingsView(store: model.interaction)
            }
            Section {
                Toggle(L("额度恢复后自动继续会话（Beta）"), isOn: Binding(
                    get: { model.settingsDraft.quotaAutoResume ?? false },
                    set: { model.settingsDraft.quotaAutoResume = $0 }
                ))
                if model.settingsDraft.quotaAutoResume == true, !SessionChannelAutomation.installed.isEmpty {
                    Button(L("授权终端自动化")) { Task { await SessionChannelAutomation.authorize() } }
                }
                Text(L("支持本机 Codex、Claude Code、Antigravity、Kimi Code 和 ZCode 的 CLI 会话。原订阅额度恢复后，仍开着的中断会话会收到一次「继续」。"))
                    .font(AppFont.secondary).foregroundStyle(.secondary)
            }
            #if DEBUG
            Section {
                Toggle(L("Codex / Antigravity 失败后自动继续（开发版）"), isOn: Binding(
                    get: { model.settingsDraft.codexFailureAutoResume ?? false },
                    set: { model.settingsDraft.codexFailureAutoResume = $0 }
                ))
                if model.settingsDraft.codexFailureAutoResume == true, !SessionChannelAutomation.installed.isEmpty {
                    Button(L("授权终端自动化")) { Task { await SessionChannelAutomation.authorize() } }
                }
                Text(L("本机仍开着的 Codex 与 Antigravity 会话每次失败后都会收到「继续」，包括续跑再次失败；用户手动停止或取消后不会自动继续。"))
                    .font(AppFont.secondary).foregroundStyle(.secondary)
            }
            #endif
            }
            if model.generalPage == "refresh" {
            Section(L("刷新")) {
                refreshInterval(L("额度查询"), value: $model.settingsDraft.refreshSeconds, field: "quota")
                if model.agentConfigurations.contains(where: { ["qoder", "qoder-cn"].contains($0.provider) && $0.enabled }) { Text(L("Qoder 系列额度查询会启动对应 CLI，最少每 10 分钟一次")).font(AppFont.secondary).foregroundStyle(.secondary) }
                refreshInterval(L("日志同步"), value: $model.settingsDraft.historyInterval, field: "history")
                refreshInterval(L("服务器前台"), value: $model.settingsDraft.foregroundInterval, field: "foreground")
                refreshInterval(L("服务器后台"), value: $model.settingsDraft.serverRefreshSeconds, field: "background")
            }
            Section(L("历史记录")) {
                Toggle(L("精确计数"), isOn: Binding(get: { model.settingsDraft.preciseCounting == true }, set: { model.settingsDraft.preciseCounting = $0 }))
                HStack { Text(L("去除可识别的继承重复用量")).font(AppFont.secondary).foregroundStyle(.secondary); HelpNote(title: L("精确计数"), text: L("为所有 Agent 去除可识别的 fork 和继承历史重复用量。关闭时按各会话计入；修改后在下次同步自动重算。")) }
                if model.settings.preciseCounting == true {
                    ForEach(model.dashboard.sources.filter { $0.enabled && !($0.status?.forkHistoryIssues ?? []).isEmpty }) { source in
                        DisclosureGroup(source.name + L(" · 继承历史待确认")) {
                            ForEach(Array((source.status?.forkHistoryIssues ?? []).enumerated()), id: \.offset) { _, issue in
                                Text((issue.path.map { $0 + " · " } ?? "") + L(issue.message)).font(AppFont.secondary).textSelection(.enabled)
                            }
                            Text(L("首段不确定累计暂不计入，后续有效增量继续统计；继承历史恢复后自动补全。")).font(AppFont.secondary).foregroundStyle(.secondary)
                        }
                    }
                }
                HStack {
                    Button(model.rescanning ? L("全量重扫中…") : L("全量重扫")) { confirmRescan = true }
                        .disabled(model.busy || model.quotaBusy || model.settingsSaving || !model.estimateBusy.isEmpty)
                    RefreshIndicator(model: model, key: "rescan")
                    HelpNote(title: L("历史用量"), text: L("用量按 Agent 统计，已删除账户的历史用量仍计入总量。"))
                }
                if model.rescanning { ProgressView(L("正在重新读取完整日志…")).controlSize(.small) }
                if let result = model.rescanMessage { Text(result).font(AppFont.secondary).foregroundStyle(model.rescanFailed ? Palette.warn : Color.secondary).textSelection(.enabled) }
            }
            }
            if model.generalPage == "network" {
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
            if model.generalPage == "notifications" {
                QuotaNotificationSettingsView(model: model, service: model.resetNotifications)
                ServerAlertSettingsSection(model: model)
            }
            if model.generalPage == "advanced" {
            Section(L("账户额度")) {
                Toggle(L("隐藏免费账户的额度卡片"), isOn: Binding(get: { model.settingsDraft.hideFreeQuotaCards == true }, set: { model.settingsDraft.hideFreeQuotaCards = $0 }))
                HStack { Text(L("主窗口与面板都不显示免费账户的额度卡片")).font(AppFont.secondary).foregroundStyle(.secondary); HelpNote(title: L("隐藏免费账户的额度卡片"), text: L("适用于所有有付费套餐的 Agent。服务商返回免费套餐时隐藏该账户的额度卡片；套餐未知或读取失败时照常显示。隐藏的账户仍会查询额度，升级后自动显示。")) }
            }
            Section(L("后台采样")) { SamplingManagementView(model: model) }
            }
            if model.generalPage == "updates" { Section(L("更新")) { UpdateSettingsView(); if ReleaseNotes.bundled != nil { Button(L("查看本次更新")) { model.openWhatsNew() } } }; Section(L("关于")) { Text("Aieyes").font(AppFont.section); Link(L("项目主页"), destination: URL(string: "https://github.com/JesmonX/Aieyes")!) } }
            }.formStyle(AdaptiveGroupedFormStyle()).background(OverlayScrollStyle()).environment(\.petPreviewViewport, viewport.frame(in: .global))
            }
        }.padding(.top, 12)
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
    static func == (lhs: Self, rhs: Self) -> Bool { lhs.price == rhs.price }
    let price: ModelPrice
    var map: () -> Void
    var edit: () -> Void
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        HStack {
            VStack(alignment: .leading, spacing: 4) {
                Text(price.id).font(AppFont.body).lineLimit(1).help(price.id)
                Text(L("输入 {0} · 输出 {1} / 百万 Token" , price.input.map { Format.money($0 * 1e6) } ?? "—", price.output.map { Format.money($0 * 1e6) } ?? "—")).font(AppFont.secondary).foregroundStyle(.secondary)
            }
            Spacer()
            Button(L("一键映射"), action: map)
            Button(L("编辑"), action: edit).accessibilityLabel(L("编辑价格 ") + price.id)
        }.padding(12).frame(height: 68).background(Color(nsColor: .controlBackgroundColor), in: RoundedRectangle(cornerRadius: DesignTokens.radiusOverlay))
    }
}

struct ProxyFields: View {
    @Binding var proxy: ProxySettings
    var inherit = false
    @State private var address: ProxyAddressDraft
    var inheritedProxy = ProxySettings()
    var testURLs: [String]?
    @State private var result: NetworkTest?
    @State private var testing = false
    @State private var testError: String?
    @State private var testEngine = EngineClient()
    init(proxy: Binding<ProxySettings>, inherit: Bool = false, inheritedProxy: ProxySettings = ProxySettings(), testURLs: [String]? = nil) {
        _proxy = proxy; self.inherit = inherit; self.inheritedProxy = inheritedProxy; self.testURLs = testURLs
        _address = State(initialValue: ProxyAddressDraft(url: proxy.wrappedValue.url))
    }
    private func testConnection() async {
        testing = true; testError = nil
        defer { testing = false }
        do {
            let effective = proxy.mode == "inherit" ? inheritedProxy : proxy
            let data = try JSONEncoder().encode(effective)
            var params: [String: Any] = ["proxy": try JSONSerialization.jsonObject(with: data), "force":true]
            if let testURLs { params["urls"] = testURLs }
            result = try await testEngine.call("network.test", params: params)
        } catch { testError = error.localizedDescription }
    }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        Group {
            Picker(L("连接方式"), selection: $proxy.mode) {
                if inherit { Text(L("跟随应用")).tag("inherit") }
                Text(L("系统代理")).tag("system"); Text(L("直连")).tag("direct"); Text(L("指定代理")).tag("custom")
            }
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
            if let testError { ErrorNotice(message: testError).foregroundStyle(Palette.warn) }
        }
        .disabled(testing)
        .updateOperation(L("编辑器代理检测"), active: false)
        .onChange(of: address) { _, _ in result = nil; testError = nil }
        .onChange(of: proxy.mode) { _, _ in result = nil; testError = nil }
        .onChange(of: testURLs) { _, _ in result = nil; testError = nil }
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
    private func cancel() { if !initialDraft.isEmpty && initialDraft != draftValue { confirmDiscard = true } else { dismiss() } }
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
    private let discoveryEngine = EngineClient()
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
                Button(discovering ? L("读取中…") : L("连接并读取设备")) { Task { await discover() } }.disabled(discovering || !hostTargetValid)
                DisclosureGroup(L("监控指标与设备")) {
                Section {
                    MultiSelectPicker(title: L("采集项目"), options: groups.map { SelectionOption(id: $0.0, label: $0.1) }, selected: Set(host.metrics)) { selected, _ in
                        host.metrics = selected.sorted()
                    }
                }
                Section(L("设备")) {
                    if let discoveryInfo { Text(discoveryInfo).font(AppFont.secondary).foregroundStyle(.secondary) }
                    if let discoveryError { ErrorNotice(message: discoveryError).font(AppFont.secondary).foregroundStyle(Palette.warn) }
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
            }.formStyle(AdaptiveGroupedFormStyle()).background(OverlayScrollStyle()).textFieldStyle(.aieyes)
            if let saveError { ErrorNotice(message: saveError) }
            HStack { Spacer(); Button(L("取消")) { cancel() }.keyboardShortcut(.cancelAction); Button(saving ? L("保存中…") : L("保存")) { Task { saving = true; saveError = nil; defer { saving = false }; host.devices = MonitorSelection.parse(devices); if host.name.isEmpty { host.name = host.target }; do { try await onSave(host, password) } catch { saveError = error.localizedDescription } } }.buttonStyle(.aieyesPrimary).keyboardShortcut(.defaultAction).disabled(!hostTargetValid || saving) }.padding(20)
        }.font(AppFont.body).frame(width: DesignTokens.dialogHostWidth, height: EditorLayout.height(650)).onChange(of: connectionIdentity) { _, _ in discoveryRequest = UUID(); discovered = [:]; discoveryInfo = nil; discoveryError = L("连接配置已更改，请重新读取设备") }
        .updateDraftGuard(host.id == "local" ? L("本机监测") : L("SSH 主机"), snapshot: draftValue, dirty: !initialDraft.isEmpty && initialDraft != draftValue, saving: saving || discovering, save: {
            saving = true; defer { saving = false }; saveError = nil
            host.devices = MonitorSelection.parse(devices); if host.name.isEmpty { host.name = host.target }
            do { try await onSave(host,password); return true } catch { saveError = error.localizedDescription; return false }
        }, discard: { dismiss() })
        .onAppear { devices = host.devices.joined(separator: ", "); initialDraft = draftValue; if initialSection == "shell" { advancedExpanded = true; shellFocused = true } }
        .interactiveDismissDisabled(initialDraft != draftValue)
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
                LabeledContent(L("模型 ID")) { TextField(L("模型 ID"), text: $price.id, prompt: Text("openai/model-name")).labelsHidden() }
                LabeledContent(L("显示名称")) { TextField(L("显示名称"), text: $price.name).labelsHidden() }
                LabeledContent(L("输入")) { TextField(L("输入"), text: $input, prompt: Text(L("待定价"))).labelsHidden().frame(width: DesignTokens.fieldPriceWidth) }; LabeledContent(L("输出")) { TextField(L("输出"), text: $output, prompt: Text(L("待定价"))).labelsHidden().frame(width: DesignTokens.fieldPriceWidth) }
                LabeledContent(L("缓存读取")) { TextField(L("缓存读取"), text: $cacheRead, prompt: Text(L("待定价"))).labelsHidden().frame(width: DesignTokens.fieldPriceWidth) }; LabeledContent(L("缓存写入")) { TextField(L("缓存写入"), text: $cacheWrite, prompt: Text(L("待定价"))).labelsHidden().frame(width: DesignTokens.fieldPriceWidth) }
                if !valid { Text(L("价格须为大于或等于 0 的数字；留空表示待定价。")).foregroundStyle(Palette.warn) }
                if let error { ErrorNotice(message: error).accessibilityLabel(L("保存失败，") + error) }
            }.formStyle(AdaptiveGroupedFormStyle()).background(OverlayScrollStyle()).textFieldStyle(.aieyes).disabled(saving)
            HStack {
                Spacer()
                Button(L("取消")) { cancel() }.keyboardShortcut(.cancelAction).disabled(saving)
                Button(saving ? L("保存中…") : L("保存价格")) { Task { await save() } }.buttonStyle(.aieyesPrimary).keyboardShortcut(.defaultAction).disabled(saving || !valid || price.id.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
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
            Text(explanation).font(AppFont.body).fixedSize(horizontal: false, vertical: true)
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
