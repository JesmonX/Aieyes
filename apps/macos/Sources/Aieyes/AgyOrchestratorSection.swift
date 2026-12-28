import SwiftUI

private struct OrchestratorConfig: Decodable {
    struct Runtime: Decodable {
        let nodeOk, agyOk: Bool
        let nodeVersion: String?
    }
    var runtime: Runtime?
    struct Subscription: Identifiable, Decodable {
        let id, name, provider: String
        let models: [String]?
        let siwcStatus: String?
        let siwcSharing: Bool?
        let siwcEmail: String?
        var siwcReady: Bool { siwcStatus == "connected" && siwcSharing != false }
    }
    struct ApiProvider: Identifiable, Decodable {
        let id, name, displayName, baseUrl, wireApi: String
        let hasKey: Bool
    }
    let subscriptions, linkedAccounts: [Subscription]
    let apiProviders: [ApiProvider]
    let googleSubscriptionId: String
    let subscriptionModels, providerModels: [String]
    struct Connection: Identifiable, Decodable {
        let id, model, wireApi, baseUrl, effort: String
        let contextTokens: Int
        let accountName, subscriptionId, providerId: String?
        var title: String { [accountName ?? (subscriptionId == nil ? "" : L("订阅不可用")), model, effort, String(id.prefix(8))].filter { !$0.isEmpty }.joined(separator: " · ") }
    }
    let connections: [Connection]
    let command, dataDirectory: String
}

private struct SiwcLoginStatus: Decodable {
    let operationId: String?
    let subscriptionId: String?
    let status: String
    let authUrl: String?
    let error: String?
}

struct AgyOrchestratorSection: View {
    // A background scan on the desktop engine must not block the first model editor.
    private static let engine = EngineClient(configurationOnly: true, idleTimeout: 60)
    private enum SheetKind: Equatable {
        case apiProvider
        case subscription
        case siwcAuth(String, Bool)
        case manageSubscription(String)
        case manageProvider(String)
    }

    @State private var config: OrchestratorConfig?
    @State private var removing: OrchestratorConfig.Connection?
    @State private var unlinking: OrchestratorConfig.Subscription?
    @State private var removingProvider: OrchestratorConfig.ApiProvider?
    @State private var sheetPresented = false
    @State private var sheetKind: SheetKind = .apiProvider
    @State private var selected = ""
    @State private var fetchedModels: [String] = []
    @State private var modelQuery = ""
    @State private var modelOverrides: [String: Bool] = [:]
    @State private var modelListReady = false
    @State private var confirmDiscard = false
    @State private var manualModel = ""
    @State private var operation: String?
    private var busy: Bool { operation != nil }
    @State private var error = ""
    @State private var copied: String?
    @State private var desktop: Process?
    @State private var providerName = ""
    @State private var endpoint = ""
    @State private var secret = ""
    @State private var wire = "chat"
    @State private var context = "128000"
    @State private var siwcOperationId = ""
    @State private var siwcAuthUrl = ""
    @State private var siwcPhase = ""
    @State private var showFullURL = false
    @State private var siwcError = ""
    @State private var siwcTask: Task<Void, Never>?

    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Button(L("添加第三方"), systemImage: "plus") {
                    providerName = ""
                    endpoint = ""
                    secret = ""
                    wire = "chat"
                    error = ""
                    sheetKind = .apiProvider
                    sheetPresented = true
                }
                .buttonStyle(.bordered)
                .accessibilityIdentifier("agy-orchestrator-add")
                Button(L("添加本机订阅"), systemImage: "person.crop.circle.badge.plus") {
                    selected = ""
                    error = ""
                    sheetKind = .subscription
                    sheetPresented = true
                }
                .buttonStyle(.bordered)
                .disabled(busy)
                .accessibilityIdentifier("agy-orchestrator-subscription")
                if busy && !sheetPresented {
                    ProgressView().controlSize(.small)
                    if operation == "inspect" { Text(L("正在读取…")).foregroundStyle(.secondary) }
                } else if config == nil {
                    Button(L("重试读取")) { Task { await request("inspect") } }
                }
            }
            Text(L("仅用于本机 Google 登录。第三方服务会收到对话、代码和工具结果。密钥保存在系统凭据库。"))
                .font(AppFont.secondary).foregroundStyle(.secondary)
            if let config {
                accounts(config)
                providers(config)
                let legacyStandalone = config.connections.filter { $0.subscriptionId == nil && ($0.providerId ?? "").isEmpty }
                ForEach(legacyStandalone) { item in
                    HStack {
                        VStack(alignment: .leading) {
                            Text(item.title)
                            Text(item.wireApi == "antigravity" ? "AGY" : [item.baseUrl, item.wireApi, String(item.contextTokens)].filter { !$0.isEmpty }.joined(separator: " · "))
                                .font(AppFont.secondary).foregroundStyle(.secondary)
                        }
                        Spacer()
                        Button(L("移除"), role: .destructive) { removing = item }.disabled(busy)
                    }
                }
                launchBox(config)
            }
            if !error.isEmpty && !sheetPresented { Text(error).foregroundStyle(.red) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .task { if config == nil { await request("inspect") } }
        .alert(L("移除"), isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), presenting: removing) { item in
            Button(L("移除"), role: .destructive) { Task { await request("remove", ["id": item.id]) } }
            Button(L("取消"), role: .cancel) {}
        } message: { Text($0.title) }
        .alert(L("移除订阅"), isPresented: Binding(get: { unlinking != nil }, set: { if !$0 { unlinking = nil } }), presenting: unlinking) { item in
            Button(L("移除"), role: .destructive) { Task { await request("remove", ["subscriptionId": item.id]) } }
            Button(L("取消"), role: .cancel) {}
        } message: { item in
            let detail = item.provider == "codex"
                ? L("同时清除该订阅在 AGY 中显示的模型和 ChatGPT 授权。Aieyes 中的账号会保留。")
                : L("同时清除该订阅在 AGY 中显示的模型。Aieyes 中的账号会保留。")
            Text(item.name + "\n" + detail)
        }
        .alert(L("移除第三方"), isPresented: Binding(get: { removingProvider != nil }, set: { if !$0 { removingProvider = nil } }), presenting: removingProvider) { item in
            Button(L("移除"), role: .destructive) { Task { await request("remove", ["providerId": item.id]) } }
            Button(L("取消"), role: .cancel) {}
        } message: { item in
            Text(item.displayName + "\n" + L("同时移除该第三方接口下的所有已添加模型和凭据。"))
        }
        .sheet(isPresented: $sheetPresented, onDismiss: {
            cancelSiwcAuth(remote: siwcPhase == "starting" || siwcPhase == "waiting")
            secret = ""
            error = ""
            modelQuery = ""
            manualModel = ""
            fetchedModels = []
        }) {
            sheetBody
        }
    }

    @ViewBuilder private var sheetBody: some View {
        switch sheetKind {
        case .apiProvider:
            VStack(alignment: .leading, spacing: 16) {
                Text(L("添加第三方")).font(.headline)
                Form {
                    TextField(L("名称"), text: $providerName, prompt: Text(L("可选，默认使用域名")))
                    Picker(L("协议"), selection: $wire) {
                        Text("Chat Completions").tag("chat")
                        Text("Responses").tag("responses")
                        Text("Anthropic Messages").tag("anthropic")
                    }
                    TextField("Base URL", text: $endpoint, prompt: Text("https://api.example.com/v1"))
                    SecureField("API Key", text: $secret, prompt: Text(L("本机回环地址可留空")))
                }
                if !error.isEmpty { Text(error).foregroundStyle(.red) }
                HStack {
                    Spacer()
                    if busy { ProgressView().controlSize(.small) }
                    Button(L("取消")) { sheetPresented = false }.keyboardShortcut(.cancelAction)
                    Button(L("保存")) {
                        Task {
                            let existing = Set(config?.apiProviders.map(\.id) ?? [])
                            let ok = await request("add", [
                                "name": providerName,
                                "wireApi": wire,
                                "baseUrl": endpoint,
                                "apiKey": secret,
                            ])
                            if ok {
                                secret = ""
                                if let added = config?.apiProviders.first(where: { !existing.contains($0.id) }) {
                                    openModelManager(.manageProvider(added.id), fetchParams: ["providerId": added.id])
                                } else {
                                    sheetPresented = false
                                }
                            }
                        }
                    }.keyboardShortcut(.defaultAction).disabled(busy || endpoint.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
            .padding(24)
            .frame(width: 490)
            .disabled(operation == "add")
            .interactiveDismissDisabled(operation == "add")

        case .subscription:
            VStack(alignment: .leading, spacing: 16) {
                Text(L("添加本机订阅")).font(.headline)
                Text(L("使用本机已保存的 Codex 或 AGY 订阅，不会切换日常登录。添加 Codex 订阅后需额外完成一次 ChatGPT 浏览器授权。"))
                    .font(AppFont.secondary).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                subscriptionFields
                if !error.isEmpty { Text(error).foregroundStyle(.red) }
                HStack {
                    Spacer()
                    if busy { ProgressView().controlSize(.small) }
                    Button(L("取消")) { sheetPresented = false }.keyboardShortcut(.cancelAction)
                    Button(L("保存")) {
                        let subId = selected
                        Task {
                            let ok = await request("add", ["subscriptionId": subId])
                            if ok {
                                if let account = config?.linkedAccounts.first(where: { $0.id == subId }),
                                   account.provider == "codex" {
                                    if account.siwcReady {
                                        openModelManager(.manageSubscription(subId), fetchParams: ["subscriptionId": subId])
                                    } else {
                                        openSiwcAuth(subId, reset: false)
                                    }
                                } else {
                                    sheetPresented = false
                                }
                            }
                        }
                    }.keyboardShortcut(.defaultAction).disabled(busy || selected.isEmpty)
                }
            }
            .padding(24)
            .frame(width: 490)
            .disabled(operation == "add")
            .interactiveDismissDisabled(operation == "add")

        case .siwcAuth(let subId, let reset):
            siwcAuthSheet(subscriptionId: subId, reset: reset)

        case .manageSubscription(let subId):
            manageModelsSheet(subscriptionId: subId, providerId: nil)

        case .manageProvider(let provId):
            manageModelsSheet(subscriptionId: nil, providerId: provId)
        }
    }

    @ViewBuilder private func accounts(_ config: OrchestratorConfig) -> some View {
        ForEach(config.linkedAccounts) { account in
            VStack(alignment: .leading, spacing: 6) {
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(account.name.isEmpty ? L("订阅不可用") : account.name)
                        if account.provider == "antigravity" {
                            Text(L("AGY 登录账号")).font(AppFont.secondary).foregroundStyle(.secondary)
                        } else if account.provider == "codex" {
                            let statusLabel: String = {
                                if account.siwcReady {
                                    if let email = account.siwcEmail, !email.isEmpty {
                                        return L("ChatGPT 订阅已授权 · {0}", email)
                                    }
                                    return L("ChatGPT 订阅已授权")
                                }
                                return account.siwcStatus == "reauth_required"
                                    ? L("ChatGPT 授权已失效，请重新授权")
                                    : L("尚未完成 ChatGPT 订阅授权")
                            }()
                            Text(statusLabel).font(AppFont.secondary).foregroundStyle(.secondary)
                        }
                    }
                    Spacer()
                    if account.provider == "codex" {
                        if account.siwcReady {
                            Button(L("管理模型")) {
                                openModelManager(.manageSubscription(account.id), fetchParams: ["subscriptionId": account.id])
                            }.disabled(busy || account.name.isEmpty)
                            Button(L("重新授权")) {
                                openSiwcAuth(account.id, reset: true)
                            }.disabled(busy)
                        } else {
                            Button(L("授权 ChatGPT")) {
                                openSiwcAuth(account.id, reset: false)
                            }.disabled(busy)
                        }
                    }
                    Button(L("移除"), role: .destructive) { unlinking = account }.disabled(busy)
                }
                if account.provider == "codex" {
                    if !account.siwcReady {
                        Text(L("需完成一次额外的 ChatGPT 浏览器授权后才能读取模型并在 AGY 中使用。"))
                            .font(AppFont.secondary).foregroundStyle(.secondary).padding(.leading, 12)
                    } else if let models = account.models {
                        if models.isEmpty {
                            Text(L("尚未添加显示在 AGY 中的模型，点击“管理模型”读取并添加。"))
                                .font(AppFont.secondary).foregroundStyle(.secondary).padding(.leading, 12)
                        } else {
                            ForEach(models, id: \.self) { model in
                                HStack {
                                    Text(model).font(AppFont.secondary)
                                    Spacer()
                                    Button(L("移除"), role: .destructive) {
                                        Task { await request("remove", ["subscriptionId": account.id, "model": model]) }
                                    }.controlSize(.small).disabled(busy)
                                }.padding(.leading, 12)
                            }
                        }
                    } else {
                        Text(L("当前显示全部可用模型，点击“管理模型”可筛选显示在 AGY 中的模型。"))
                            .font(AppFont.secondary).foregroundStyle(.secondary).padding(.leading, 12)
                    }
                }
            }
        }
        let googleAccounts = config.linkedAccounts.filter { $0.provider == "antigravity" }
        if !googleAccounts.isEmpty {
            Picker(L("AGY 登录账号"), selection: Binding(get: { config.googleSubscriptionId }, set: { id in
                Task { await request("roles", ["googleSubscriptionId": id]) }
            })) {
                Text(L("跟随 AGY")).tag("")
                ForEach(googleAccounts) { Text($0.name.isEmpty ? L("订阅不可用") : $0.name).tag($0.id) }
            }.disabled(busy)
        }
    }

    @ViewBuilder private func providers(_ config: OrchestratorConfig) -> some View {
        ForEach(config.apiProviders) { provider in
            VStack(alignment: .leading, spacing: 6) {
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(provider.displayName)
                        Text([provider.baseUrl, provider.wireApi].filter { !$0.isEmpty }.joined(separator: " · "))
                            .font(AppFont.secondary).foregroundStyle(.secondary)
                    }
                    Spacer()
                    Button(L("管理模型")) {
                        openModelManager(.manageProvider(provider.id), fetchParams: ["providerId": provider.id])
                    }.disabled(busy)
                    Button(L("移除"), role: .destructive) { removingProvider = provider }.disabled(busy)
                }
                let items = config.connections.filter { $0.providerId == provider.id }
                if items.isEmpty {
                    Text(L("尚未添加显示在 AGY 中的模型，点击“管理模型”读取并添加。"))
                        .font(AppFont.secondary).foregroundStyle(.secondary).padding(.leading, 12)
                } else {
                    ForEach(items) { item in
                        HStack {
                            Text(item.model).font(AppFont.secondary)
                            Text(contextLabel(item.contextTokens)).font(AppFont.secondary).foregroundStyle(.secondary).help(String(item.contextTokens))
                            Spacer()
                            Button(L("移除"), role: .destructive) {
                                Task { await request("remove", ["id": item.id]) }
                            }.controlSize(.small).disabled(busy)
                        }.padding(.leading, 12)
                    }
                }
            }
        }
    }

    private func contextLabel(_ tokens: Int) -> String {
        let size: String
        if tokens.isMultiple(of: 1000) { size = "\(tokens / 1000)K" }
        else if tokens.isMultiple(of: 1024) { size = "\(tokens / 1024)K" }
        else { size = String(tokens) }
        return L("{0} 上下文", size)
    }

    // Stage only explicit choices. A refreshed model list must not erase saved, unlisted models
    // or turn an untouched legacy subscription into a fixed allowlist.
    private struct ModelSelection {
        let available: [String]
        let selected: [String]
        let changes: Int
        let hasAdditions: Bool
        init(saved: [String], discovered: [String], overrides: [String: Bool]) {
            var seen = Set<String>()
            let names = (saved + discovered + overrides.keys.sorted()).filter { seen.insert($0).inserted }
            let original = Set(saved)
            let next = names.filter { overrides[$0] ?? original.contains($0) }
            available = names
            selected = next
            changes = original.symmetricDifference(next).count
            hasAdditions = next.contains { !original.contains($0) }
        }
    }

    @ViewBuilder private func manageModelsSheet(subscriptionId: String?, providerId: String?) -> some View {
        let account = subscriptionId.flatMap { id in config?.linkedAccounts.first(where: { $0.id == id }) }
        let provider = providerId.flatMap { id in config?.apiProviders.first(where: { $0.id == id }) }
        let connections = providerId.map { id in config?.connections.filter { $0.providerId == id } ?? [] } ?? []
        let isLegacyAll = account != nil && account?.models == nil
        let saved = isLegacyAll ? fetchedModels : account?.models ?? connections.map(\.model)
        let selection = ModelSelection(saved: saved, discovered: fetchedModels, overrides: modelOverrides)
        let canEdit = (account != nil || provider != nil) && (!isLegacyAll || (modelListReady && !fetchedModels.isEmpty))
        let pendingID = !manualModel.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        let dirty = selection.changes > 0 || pendingID
        let validContext = provider == nil || !selection.hasAdditions || Int(context).map { (8000...10_000_000).contains($0) } == true
        let canSave = canEdit && selection.changes > 0 && !pendingID && validContext
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(L("管理模型")).font(AppFont.section)
                    if let account {
                        Text(account.name.isEmpty ? L("订阅不可用") : account.name)
                            .font(AppFont.secondary).foregroundStyle(.secondary)
                    } else if let provider {
                        Text([provider.displayName, provider.baseUrl].filter { !$0.isEmpty }.joined(separator: " · "))
                            .font(AppFont.secondary).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
                    }
                }
                Spacer()
                if busy { ProgressView().controlSize(.small) }
                Button(L("读取模型列表")) {
                    if let subscriptionId { Task { await request("inspect", ["subscriptionId": subscriptionId]) } }
                    else if let providerId { Task { await request("inspect", ["providerId": providerId]) } }
                }.disabled(busy)
            }
            if providerId != nil { providerModelFields.disabled(busy || !canEdit) }
            if isLegacyAll {
                if selection.changes > 0 {
                    Label(L("保存后只显示勾选的模型，今后新增的模型不会自动加入。"), systemImage: "exclamationmark.triangle.fill")
                        .font(AppFont.secondary).foregroundStyle(Palette.warn).fixedSize(horizontal: false, vertical: true)
                        .padding(10).frame(maxWidth: .infinity, alignment: .leading)
                        .background(Color.yellow.opacity(DesignTokens.controlTintOpacity), in: RoundedRectangle(cornerRadius: DesignTokens.radiusControl))
                } else {
                    Text(L("当前显示全部可用模型")).font(AppFont.secondary).foregroundStyle(.secondary)
                }
            }
            modelChecklist(selection, connections: connections, isProvider: providerId != nil).disabled(busy || !canEdit)
            if !validContext { Text(L("上下文上限应为 8000–10000000 Token。")).font(AppFont.secondary).foregroundStyle(Palette.warn) }
            if !error.isEmpty { Text(error).foregroundStyle(Palette.danger).fixedSize(horizontal: false, vertical: true) }
            HStack {
                Spacer()
                Button(L("取消")) { if dirty { confirmDiscard = true } else { sheetPresented = false } }
                    .keyboardShortcut(.cancelAction).disabled(operation == "add")
                Button(L("保存更改（{0}）", selection.changes)) {
                    Task { _ = await saveModels(selection, subscriptionId: subscriptionId, providerId: providerId) }
                }.buttonStyle(.aieyesPrimary).keyboardShortcut(.defaultAction).disabled(busy || !canSave)
            }
        }
        .padding(DesignTokens.dialogPadding).frame(width: DesignTokens.dialogAgyWidth)
        .interactiveDismissDisabled(dirty || operation == "add")
        .discardDraftConfirmation($confirmDiscard) { sheetPresented = false }
        .updateDraftGuard(L("管理模型"), snapshot: draftSnapshot(selection.selected) + context + manualModel, dirty: dirty, saving: busy, save: {
            guard canSave else { return false }
            return await saveModels(selection, subscriptionId: subscriptionId, providerId: providerId)
        }, discard: { sheetPresented = false })
    }

    private var providerModelFields: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                TextField(L("手动输入模型 ID"), text: $manualModel).onSubmit { stageManualModel() }
                Button(L("添加")) { stageManualModel() }.disabled(manualModel.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            HStack {
                Text(L("上下文上限 (Token)"))
                TextField(L("上下文上限 (Token)"), text: $context, prompt: Text("128000")).labelsHidden().frame(width: 96)
                Text(L("仅用于新增模型")).font(AppFont.caption).foregroundStyle(.secondary)
            }
        }
    }

    private func stageManualModel() {
        let id = manualModel.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !id.isEmpty else { return }
        modelOverrides[id] = true
        manualModel = ""
        modelQuery = id
    }

    private func modelChecklist(_ selection: ModelSelection, connections: [OrchestratorConfig.Connection], isProvider: Bool) -> some View {
        let query = modelQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        let filtered = selection.available.filter { query.isEmpty || $0.localizedCaseInsensitiveContains(query) }
        let checked = Set(selection.selected)
        return VStack(alignment: .leading, spacing: 8) {
            HStack {
                TextField(L("搜索模型"), text: $modelQuery)
                Text(L("已选 {0} 个模型", checked.count)).font(AppFont.secondary).foregroundStyle(.secondary)
                Button(L("清空")) { for name in checked { modelOverrides[name] = false } }.disabled(checked.isEmpty)
            }
            if filtered.isEmpty {
                Text(busy ? L("正在读取…") : !query.isEmpty ? L("没有匹配项") : isProvider ? L("暂无可选模型，可点击“读取模型列表”或手动输入。") : L("暂无可选模型，请重新读取模型列表。"))
                    .font(AppFont.secondary).foregroundStyle(.secondary).frame(maxWidth: .infinity, minHeight: 120)
            } else {
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 8) {
                        ForEach(filtered, id: \.self) { name in
                            HStack {
                                Toggle(name, isOn: Binding(get: { checked.contains(name) }, set: { modelOverrides[name] = $0 }))
                                    .toggleStyle(.checkbox)
                                Spacer()
                                if let saved = connections.first(where: { $0.model == name }) {
                                    Text(contextLabel(saved.contextTokens)).font(AppFont.caption).foregroundStyle(.secondary).help(String(saved.contextTokens))
                                }
                            }
                        }
                    }.padding(.vertical, 4)
                }.frame(minHeight: 160, maxHeight: 260)
            }
        }
    }

    private func saveModels(_ selection: ModelSelection, subscriptionId: String?, providerId: String?) async -> Bool {
        guard !busy, selection.changes > 0 else { return false }
        var params: [String: Any] = ["models": selection.selected]
        if let subscriptionId { params["subscriptionId"] = subscriptionId }
        else if let providerId {
            params["providerId"] = providerId
            // The batch endpoint retains the context of every existing connection.
            if selection.hasAdditions {
                guard let tokens = Int(context), (8000...10_000_000).contains(tokens) else { return false }
                params["contextTokens"] = tokens
            }
        } else { return false }
        guard await request("add", params) else { return false }
        sheetPresented = false
        return true
    }

    @ViewBuilder private var subscriptionFields: some View {
        let linked = Set(config?.linkedAccounts.map(\.id) ?? [])
        let available = config?.subscriptions.filter { !linked.contains($0.id) } ?? []
        if available.isEmpty {
            Text(linked.isEmpty ? L("请先在本机添加并关联 Codex 或 AGY 订阅账户。") : L("没有可添加的本机订阅。"))
        } else {
            Picker(L("订阅账户"), selection: $selected) {
                Text(L("请选择账户")).tag("")
                ForEach(available) { Text($0.name).tag($0.id) }
            }
        }
    }

    @ViewBuilder private func siwcAuthSheet(subscriptionId: String, reset: Bool) -> some View {
        let account = config?.linkedAccounts.first(where: { $0.id == subscriptionId })
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 2) {
                Text(L("ChatGPT 订阅授权")).font(.headline)
                if let account {
                    Text(account.name.isEmpty ? L("订阅不可用") : account.name)
                        .font(AppFont.secondary).foregroundStyle(.secondary)
                }
            }
            Text(L("请复制下方授权链接，在登录了目标 ChatGPT 账号的浏览器中手动打开并允许订阅共享。授权完成后本窗口会自动继续。"))
                .font(AppFont.secondary).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            if siwcPhase == "starting" {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text(L("正在生成授权链接…")).font(AppFont.secondary).foregroundStyle(.secondary)
                }
            } else if !siwcAuthUrl.isEmpty {
                ScrollView {
                    Text(siwcAuthUrl)
                        .font(.system(.caption, design: .monospaced))
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(8)
                }
                .frame(minHeight: 56, maxHeight: 88)
                .background(.quaternary.opacity(0.45), in: RoundedRectangle(cornerRadius: 6))
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text(L("等待浏览器完成授权…")).font(AppFont.secondary).foregroundStyle(.secondary)
                }
            }
            if !siwcError.isEmpty {
                Text(siwcError).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true)
            }
            HStack {
                Spacer()
                if siwcPhase == "failed" {
                    Button(L("重试")) { startSiwcAuthTask(subscriptionId: subscriptionId, reset: reset) }
                }
                Button(L("取消")) {
                    cancelSiwcAuth(remote: true)
                    sheetPresented = false
                }.keyboardShortcut(.cancelAction)
                Button(copied == siwcAuthUrl && !siwcAuthUrl.isEmpty ? L("已复制") : L("复制授权链接")) {
                    if Pasteboard.copy(siwcAuthUrl) { copied = siwcAuthUrl }
                    else { siwcError = L("复制失败，请重试") }
                }
                .keyboardShortcut(.defaultAction)
                .disabled(siwcAuthUrl.isEmpty || siwcPhase == "failed")
            }
        }
        .padding(24)
        .frame(width: 520)
    }

    private func openSiwcAuth(_ subscriptionId: String, reset: Bool) {
        cancelSiwcAuth(remote: true)
        copied = nil
        error = ""
        sheetKind = .siwcAuth(subscriptionId, reset)
        sheetPresented = true
        startSiwcAuthTask(subscriptionId: subscriptionId, reset: reset)
    }

    private func cancelSiwcAuth(remote: Bool) {
        siwcTask?.cancel()
        siwcTask = nil
        let opId = siwcOperationId
        siwcOperationId = ""
        siwcAuthUrl = ""
        siwcPhase = ""
        siwcError = ""
        if remote && !opId.isEmpty {
            Task {
                struct Ack: Decodable {}
                let _: Ack? = try? await Self.engine.call("agyOrchestrator.siwc.cancel", params: ["operationId": opId], as: Ack.self)
            }
        }
    }

    private func startSiwcAuthTask(subscriptionId: String, reset: Bool) {
        siwcTask?.cancel()
        siwcOperationId = ""
        siwcAuthUrl = ""
        siwcError = ""
        siwcPhase = "starting"
        siwcTask = Task { @MainActor in
            do {
                let started = try await Self.engine.call(
                    "agyOrchestrator.siwc.start",
                    params: ["subscriptionId": subscriptionId, "reset": reset],
                    as: SiwcLoginStatus.self
                )
                guard !Task.isCancelled else {
                    if let opId = started.operationId, !opId.isEmpty {
                        struct Ack: Decodable {}
                        let _: Ack? = try? await Self.engine.call("agyOrchestrator.siwc.cancel", params: ["operationId": opId], as: Ack.self)
                    }
                    return
                }
                siwcOperationId = started.operationId ?? ""
                siwcAuthUrl = started.authUrl ?? ""
                if started.status == "succeeded" {
                    siwcPhase = ""
                    siwcOperationId = ""
                    await request("inspect")
                    openModelManager(.manageSubscription(subscriptionId), fetchParams: ["subscriptionId": subscriptionId])
                    return
                }
                siwcPhase = "waiting"
                while !Task.isCancelled && !siwcOperationId.isEmpty {
                    try await Task.sleep(nanoseconds: 1_200_000_000)
                    guard !Task.isCancelled else { break }
                    let polled = try await Self.engine.call(
                        "agyOrchestrator.siwc.status",
                        params: ["operationId": siwcOperationId],
                        as: SiwcLoginStatus.self
                    )
                    guard !Task.isCancelled else { break }
                    if polled.status == "succeeded" {
                        siwcPhase = ""
                        siwcOperationId = ""
                        await request("inspect")
                        openModelManager(.manageSubscription(subscriptionId), fetchParams: ["subscriptionId": subscriptionId])
                        return
                    }
                    if polled.status == "failed" || polled.status == "cancelled" {
                        siwcPhase = "failed"
                        siwcError = polled.error ?? L("ChatGPT 授权未完成，请重试。")
                        return
                    }
                }
            } catch is CancellationError {
                return
            } catch {
                siwcPhase = "failed"
                siwcError = error.localizedDescription
            }
        }
    }

    private func openModelManager(_ kind: SheetKind, fetchParams: [String: Any]) {
        fetchedModels = []
        modelOverrides = [:]
        modelListReady = false
        confirmDiscard = false
        modelQuery = ""
        manualModel = ""
        context = "128000"
        error = ""
        sheetKind = kind
        sheetPresented = true
        Task { await request("inspect", fetchParams) }
    }

    @ViewBuilder private func launchBox(_ config: OrchestratorConfig) -> some View {
        if !config.connections.isEmpty || !config.linkedAccounts.isEmpty || !config.apiProviders.isEmpty {
            let command = config.command + " --aieyes-picker"
            GroupBox(L("启动方式")) {
                VStack(alignment: .leading, spacing: 8) {
                    Text(L("需通过下方入口启动才会加载扩展模型（直接打开原版 Antigravity 不会生效；增删模型后请重启会话）"))
                    if let runtime = config.runtime {
                        HStack {
                            Text(runtime.agyOk ? "✓ agy CLI" : L("✗ 未找到 agy"))
                            Text(runtime.nodeOk ? "✓ Node.js 22+" : L("✗ 需 Node.js 22+"))
                        }
                    }
                    Text(command).monospaced().textSelection(.enabled)
                    HStack {
                        Button(L("打开 Antigravity")) { openDesktop(config) }.disabled(desktop?.isRunning == true)
                        copyButton(L("复制 CLI 命令"), command)
                    }
                    Text(L("在 Antigravity 的模型菜单或 CLI 的 /model 中选择已添加的模型和推理强度。"))
                    Text(L("桌面版首次启动会下载并校验 Electron 运行时。需要已安装的 Antigravity 和 Node.js 22+。"))
                }.font(AppFont.secondary).fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    private func copyButton(_ title: String, _ command: String) -> some View {
        Button(copied == command ? L("已复制") : title) {
            if Pasteboard.copy(command) { copied = command }
            else { error = L("复制失败，请重试") }
        }
    }

    private func openDesktop(_ config: OrchestratorConfig) {
        let process = Process()
        let home = FileManager.default.homeDirectoryForCurrentUser
        var env = ProcessInfo.processInfo.environment
        env["PATH"] = EngineClient.enrichedPath(existing: env["PATH"])
        process.environment = env
        process.currentDirectoryURL = home
        process.executableURL = env["AIEYES_CORE_PATH"].map { URL(fileURLWithPath: $0) }
            ?? Bundle.main.url(forResource: "aieyes-core", withExtension: nil)
        process.arguments = ["--agy-orchestrator", config.dataDirectory, "--aieyes-desktop"]
        process.standardInput = FileHandle.nullDevice
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        process.terminationHandler = { child in
            Task { @MainActor in
                desktop = nil
                if child.terminationStatus != 0 { error = L("启动 Antigravity 失败，请检查已安装的 Antigravity 版本和 Node.js 22+。") }
            }
        }
        do { error = ""; try process.run(); desktop = process }
        catch { self.error = error.localizedDescription }
    }

    @discardableResult
    @MainActor private func request(_ action: String, _ params: [String: Any] = [:]) async -> Bool {
        guard !busy else { return false }
        operation = action
        defer { operation = nil }
        copied = nil
        error = ""
        do {
            var result = try await Self.engine.call("agyOrchestrator." + action, params: params, as: OrchestratorConfig.self)
            if action == "inspect" {
                if let id = params["subscriptionId"] as? String, sheetKind == .manageSubscription(id) {
                    fetchedModels = result.subscriptionModels
                    modelListReady = true
                } else if let id = params["providerId"] as? String, sheetKind == .manageProvider(id) {
                    fetchedModels = result.providerModels
                }
            }
            // Only inspect includes preflight data. Mutations must not clear the last check.
            if result.runtime == nil { result.runtime = config?.runtime }
            config = result
            return true
        }
        catch {
            if action == "inspect", params["subscriptionId"] != nil { modelListReady = false }
            self.error = error.localizedDescription
            return false
        }
    }
}
