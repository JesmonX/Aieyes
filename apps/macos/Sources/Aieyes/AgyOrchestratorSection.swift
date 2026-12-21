import SwiftUI

private struct OrchestratorConfig: Decodable {
    struct Subscription: Identifiable, Decodable {
        let id, name, provider: String
    }
    let subscriptions, linkedAccounts: [Subscription]
    let googleSubscriptionId: String
    let subscriptionModels: [String]
    struct Connection: Identifiable, Decodable {
        let id, model, wireApi, baseUrl, effort: String
        let contextTokens: Int
        let accountName, subscriptionId: String?
        var title: String { [accountName ?? (subscriptionId == nil ? "" : L("订阅不可用")), model, effort, String(id.prefix(8))].filter { !$0.isEmpty }.joined(separator: " · ") }
    }
    let connections: [Connection]
    let nativeModels: [String]
    let planner, executor, command, dataDirectory: String
}

struct AgyOrchestratorSection: View {
    // A background scan on the desktop engine must not block the first model editor.
    private static let engine = EngineClient(configurationOnly: true, idleTimeout: 60)
    @State private var config: OrchestratorConfig?
    @State private var removing: OrchestratorConfig.Connection?
    @State private var unlinking: OrchestratorConfig.Subscription?
    @State private var official: [String] = []
    private enum Editor: String, Identifiable {
        case api, subscription, preset
        var id: String { rawValue }
    }
    @State private var editor: Editor?
    @State private var selected = ""
    @State private var names: [String] = []
    @State private var operation: String?
    private var busy: Bool { operation != nil }
    @State private var error = ""
    @State private var copied: String?
    @State private var desktop: Process?
    @State private var endpoint = ""
    @State private var secret = ""
    @State private var modelID = ""
    @State private var wire = "chat"
    @State private var effort = ""
    @State private var context = "128000"

    private var subscriptionProvider: String? {
        guard editor == .preset else { return nil }
        return config?.subscriptions.first(where: { $0.id == selected })?.provider
    }

    private var google: Bool { subscriptionProvider == "antigravity" }

    static func codexContextPreset(_ model: String) -> String {
        let parts = model.lowercased().split { !$0.isASCII || !($0.isLetter || $0.isNumber) }
        return parts.contains("sol") ? "470000" : "256000"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Button(L("添加第三方模型"), systemImage: "plus") { error = ""; editor = .api }
                    .buttonStyle(.bordered)
                    .accessibilityIdentifier("agy-orchestrator-add")
                Button(L("添加本机订阅"), systemImage: "person.crop.circle.badge.plus") {
                    selected = ""
                    names = []
                    modelID = ""
                    effort = ""
                    error = ""
                    editor = .subscription
                }.buttonStyle(.bordered).disabled(busy)
                    .accessibilityIdentifier("agy-orchestrator-subscription")
                if busy {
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
                ForEach(config.connections.filter { $0.subscriptionId == nil }) { item in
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
                if !config.connections.isEmpty || !config.linkedAccounts.isEmpty {
                    Text(L("每个已添加的 Codex 账号都会提供全部可用模型。在 Antigravity 的模型菜单或 CLI 的 /model 中选择模型和推理强度。"))
                        .font(AppFont.secondary).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    HStack {
                        Button(L("打开 Antigravity")) { openDesktop(config) }.disabled(desktop?.isRunning == true)
                        copyButton(L("复制 CLI 命令"), config.command + " --aieyes-picker")
                    }
                    Text(L("桌面版首次启动会下载并校验 Electron 运行时。需要已安装的 Antigravity 和 Node.js 22+。"))
                        .font(AppFont.secondary).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    let presets = config.connections.filter { $0.subscriptionId != nil }
                    if !presets.isEmpty {
                        DisclosureGroup(L("编排模型")) {
                            ForEach(presets) { item in
                                HStack {
                                    Text(item.title)
                                    Spacer()
                                    Button(L("移除")) { removing = item }.disabled(busy)
                                }
                            }
                        }
                    }
                    Button(L("读取官方模型")) { Task { await request("inspect", ["discover": true]) } }.disabled(busy)
                    rolePicker("Planner", config, planner: true).disabled(busy)
                    rolePicker("Executor", config, planner: false).disabled(busy)
                    Text(L("在项目终端运行复制的命令。需要 Node.js 22+，配置在下次启动时生效。原版入口使用 command agy。"))
                        .font(AppFont.secondary).foregroundStyle(.secondary)
                    HStack {
                        copyButton(L("复制编排命令"), config.command)
                        copyButton(L("复制桌面启动命令"), config.command + " --aieyes-desktop")
                    }
                }
            }
            if !error.isEmpty && editor == nil { Text(error).foregroundStyle(.red) }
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
            Text(item.name + "\n" + L("同时清除该订阅的编排模型和角色选择。Aieyes 中的账号会保留。"))
        }
        .sheet(item: $editor, onDismiss: {
            secret = ""; modelID = ""; error = ""; selected = ""; names = []; effort = ""; context = "128000"
        }) { kind in
            VStack(alignment: .leading, spacing: 16) {
                Text(kind == .subscription ? L("添加本机订阅") : kind == .preset ? L("添加编排模型") : L("添加第三方模型")).font(.headline)
                if kind == .subscription {
                    Text(L("使用本机已保存的 Codex 或 AGY 订阅，消耗所选账户的额度。不会切换日常登录。"))
                        .font(AppFont.secondary).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    subscriptionFields
                } else {
                    Form {
                        if kind == .preset {
                            presetFields
                        } else {
                            apiFields
                        }
                        if !google {
                            Picker(L("推理强度"), selection: $effort) {
                                Text(L("默认")).tag("")
                                ForEach(["low","medium","high","xhigh","max"], id: \.self) { Text($0).tag($0) }
                            }
                            TextField(L("上下文上限"), text: $context, prompt: Text("8000–10000000"))
                        }
                    }
                }
                if !error.isEmpty { Text(error).foregroundStyle(.red) }
                HStack {
                    Spacer()
                    if operation == "inspect" { ProgressView().controlSize(.small) }
                    Button(L("取消")) { editor = nil }.keyboardShortcut(.cancelAction)
                    Button(L("保存")) {
                        Task {
                            var params: [String:Any] = [:]
                            if kind != .api { params["subscriptionId"] = selected }
                            if kind != .subscription {
                                params["model"] = modelID
                                params["contextTokens"] = google ? 128000 : (Int(context) ?? 0)
                                params["effort"] = effort
                            }
                            if kind == .api {
                                params["baseUrl"] = endpoint
                                params["wireApi"] = wire
                                params["apiKey"] = secret
                            }
                            await request("add", params)
                            if error.isEmpty { secret = ""; modelID = ""; editor = nil }
                        }
                    }.keyboardShortcut(.defaultAction).disabled(busy || (kind == .api ? endpoint.isEmpty : selected.isEmpty) || (kind != .subscription && modelID.isEmpty))
                }
            }.padding(24).frame(width: 490).disabled(operation == "add").interactiveDismissDisabled(operation == "add")
        }
    }

    @ViewBuilder private func accounts(_ config: OrchestratorConfig) -> some View {
        ForEach(config.linkedAccounts) { account in
            HStack {
                Text(account.name.isEmpty ? L("订阅不可用") : account.name)
                Spacer()
                Button(L("添加编排模型")) {
                    selected = account.id
                    context = account.provider == "codex" ? Self.codexContextPreset("") : "128000"
                    error = ""
                    editor = .preset
                    Task { await request("inspect", ["subscriptionId": account.id]) }
                }.disabled(busy || account.name.isEmpty)
                Button(L("移除"), role: .destructive) { unlinking = account }.disabled(busy)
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

    @ViewBuilder private var presetFields: some View {
        Text(config?.subscriptions.first(where: { $0.id == selected })?.name ?? "")
        HStack {
            if !google {
                TextField(L("模型 ID"), text: $modelID)
                    .onChange(of: modelID) { _, model in
                        if subscriptionProvider == "codex" { context = Self.codexContextPreset(model) }
                    }
            }
            Button(L("读取模型")) {
                Task { await request("inspect", ["subscriptionId": selected]) }
            }.disabled(busy || selected.isEmpty)
        }
        if !names.isEmpty {
            Picker(L("可用模型"), selection: $modelID) {
                if !names.contains(modelID) { Text(modelID.isEmpty ? L("请选择模型") : modelID).tag(modelID) }
                ForEach(names, id: \.self) { Text($0).tag($0) }
            }
        }
    }

    @ViewBuilder private var apiFields: some View {
        Picker(L("协议"), selection: $wire) {
            Text("Chat Completions").tag("chat")
            Text("Responses").tag("responses")
            Text("Anthropic Messages").tag("anthropic")
        }
        TextField("Base URL", text: $endpoint, prompt: Text("https://api.example.com/v1"))
        TextField(L("模型 ID"), text: $modelID)
        SecureField("API Key", text: $secret, prompt: Text(L("本机回环地址可留空")))
    }

    private func copyButton(_ title: String, _ command: String) -> some View {
        Button(copied == command ? L("已复制") : title) {
            if Pasteboard.copy(command) { copied = command }
            else { error = L("复制失败，请重试") }
        }
    }

    private func openDesktop(_ config: OrchestratorConfig) {
        let process = Process()
        let files = FileManager.default
        let home = files.homeDirectoryForCurrentUser
        var env = ProcessInfo.processInfo.environment
        let nvm = home.appendingPathComponent(".nvm/versions/node")
        let versions = (try? files.contentsOfDirectory(atPath: nvm.path)) ?? []
        let paths = versions.filter { $0.hasPrefix("v") }.sorted {
            $0.compare($1, options: .numeric) == .orderedDescending
        }.map { nvm.appendingPathComponent($0).appendingPathComponent("bin").path }
        env["PATH"] = (paths + [home.path + "/.local/bin", "/opt/homebrew/bin", "/usr/local/bin", env["PATH"] ?? "/usr/bin:/bin"]).joined(separator: ":")
        process.environment = env
        process.currentDirectoryURL = home
        process.executableURL = env["AIEYES_CORE_PATH"].map { URL(fileURLWithPath:$0) }
            ?? Bundle.main.url(forResource: "aieyes-core", withExtension: nil)
        process.arguments = ["--agy-orchestrator", config.dataDirectory, "--aieyes-desktop"]
        process.standardInput = FileHandle.nullDevice
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        process.terminationHandler = { child in
            Task { @MainActor in
                desktop = nil
                if child.terminationStatus != 0 { error = L("启动失败，请在终端运行桌面启动命令查看原因。") }
            }
        }
        do { error = ""; try process.run(); desktop = process }
        catch { self.error = error.localizedDescription }
    }

    private func rolePicker(_ title: String, _ config: OrchestratorConfig, planner: Bool) -> some View {
        Picker(title, selection: Binding(get: { planner ? config.planner : config.executor }, set: { value in
            Task { await request("roles", ["planner": planner ? value : config.planner,
                                           "executor": planner ? config.executor : value]) }
        })) {
            Text(L("跟随 AGY")).tag("")
            ForEach(official, id: \.self) { Text($0).tag($0) }
            ForEach(config.connections) { item in Text(item.title).tag("external:" + item.id) }
        }
    }

    @MainActor private func request(_ action: String, _ params: [String: Any] = [:]) async {
        guard !busy else { return }
        operation = action
        defer { operation = nil }
        copied = nil
        error = ""
        do {
            let result = try await Self.engine.call("agyOrchestrator." + action, params: params, as: OrchestratorConfig.self)
            if let id = params["subscriptionId"] as? String, action == "inspect", id == selected {
                names = result.subscriptionModels
            }
            if !result.nativeModels.isEmpty { official = result.nativeModels }
            for name in [result.planner, result.executor] where !name.isEmpty && !name.hasPrefix("external:") && !official.contains(name) {
                official.append(name)
            }
            config = result
        }
        catch { self.error = error.localizedDescription }
    }
}
