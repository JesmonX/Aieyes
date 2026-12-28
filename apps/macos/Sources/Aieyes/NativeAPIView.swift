import SwiftUI

private struct NativeAPIConfig: Decodable {
    var configPath: String
    var revision: String
    var baseUrl: String
    var model: String
    var hasApiKey: Bool
    var noKey: Bool
    var contextWindow: Int?
    var maxOutputTokens: Int?
    var nativeRevision: String?
    var authMode: String?
    var effort: String?
}

struct NativeAPISettingsSection: View {
    @ObservedObject var model: AppModel
    let provider: String
    private var name: String { Format.provider(provider) }
    @State private var editing: AgentSource?
    @State private var message: String?
    private var sources: [AgentSource] { model.settings.sources.filter { $0.provider == provider && $0.hostId == nil && $0.subscription == nil && !$0.unbound } }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                VStack(alignment: .leading, spacing: 10) {
                    ForEach(sources) { source in Button(source.displayName + L(" · 配置 API")) { editing = source } }
                    if sources.isEmpty { Text(L("先在机器与目录中添加本机数据目录。")).font(AppFont.secondary).foregroundStyle(.secondary) }
                }
                Spacer()
                HelpNote(title: L("API 连接"), text: L("验证 {0} 端点后，保存到本机 {1} 配置并设为默认模型。已有配置会备份，Key 保存在原生配置文件中。", provider == "claude" ? "Anthropic Messages" : "Chat Completions", name))
                if ["pi", "omp"].contains(provider) { HelpNote(title: L("额度"), text: L("额度由当前模型服务商提供。")) }
            }
            if let message { Text(L(message)).font(AppFont.secondary).foregroundStyle(.secondary) }
        }.sheet(item: $editing) { source in NativeAPIEditor(model: model, source: source) { message = L("API 已验证并保存，可重新打开 {0} 使用。" , name) } }
    }
}

private struct NativeAPIEditor: View {
    @ObservedObject var model: AppModel
    let source: AgentSource
    let saved: () -> Void
    private var name: String { Format.provider(source.provider) }
    @Environment(\.dismiss) private var dismiss
    @State private var loaded: NativeAPIConfig?
    @State private var configPath = ""
    @State private var baseUrl = ""
    @State private var modelID = ""
    @State private var contextWindow = ""
    @State private var maxOutputTokens = ""
    @State private var apiKey = ""
    @State private var noKey = false
    @State private var authMode = "api-key"
    @State private var effort = ""
    @State private var busy = false
    @State private var error: String?
    @State private var message: String?
    @State private var initialDraft: String?
    @State private var confirmDiscard = false
    private var draftValue: String { draftSnapshot([configPath, baseUrl, modelID, contextWindow, maxOutputTokens, String(apiKey.hashValue), String(noKey), authMode, effort]) }
    private var dirty: Bool { initialDraft.map { $0 != draftValue } ?? false }
    private var pathChanged: Bool { loaded.map { configPath != $0.configPath } ?? false }
    private var requiresOutput: Bool { ["deepseek-harness", "zcode", "grok", "qoder", "qoder-cn", "pi", "omp"].contains(source.provider) }
    private var requiresContext: Bool { source.provider == "kimi" || requiresOutput }
    private var supportsEffort: Bool { ["claude", "zcode", "codebuddy", "pi", "omp"].contains(source.provider) }
    private func cancel() {
        guard !busy else { return }
        if dirty { confirmDiscard = true } else { dismiss() }
    }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        VStack(alignment: .leading, spacing: 14) {
            Text(name + L(" · API 连接")).font(AppFont.title)
            if ["qoder", "qoder-cn"].contains(source.provider) { Text(L("此配置目录需先完成 {0} login；保存通过原生 CLI 的自定义模型管理接口。", source.provider == "qoder-cn" ? "qoderclicn" : "qodercli")).font(AppFont.secondary).foregroundStyle(.secondary) }
            TextField(name + L(" 配置文件"), text: $configPath)
            HStack {
                Button(L("读取此配置")) { Task { await read() } }
                if pathChanged {
                    Label(L("配置路径已改变，请先读取此配置"), systemImage: "exclamationmark.triangle")
                        .font(AppFont.secondary).foregroundStyle(Palette.warn)
                }
            }
            TextField(source.provider == "claude" ? L("API 根地址（不含 /v1）") : L("Base URL（含 /v1）"), text: $baseUrl)
            TextField(L("模型 ID"), text: $modelID)
            if source.provider == "claude" { Picker(L("认证方式"), selection: $authMode) { Text("API Key · X-Api-Key").tag("api-key"); Text("Bearer Token").tag("auth-token") } }
            if requiresContext {
                LabeledContent(L("模型上下文窗口（Token）")) {
                    TextField(L("模型上下文窗口（Token）"), text: $contextWindow, prompt: Text("128000"))
                        .labelsHidden().frame(width: DesignTokens.fieldHintWidth)
                }
            }
            if requiresOutput {
                LabeledContent(L("最大输出 Token")) {
                    TextField(L("最大输出 Token"), text: $maxOutputTokens, prompt: Text("8192"))
                        .labelsHidden().frame(width: DesignTokens.fieldHintWidth)
                }
            }
            if supportsEffort {
                DisclosureGroup(L("模型选项")) {
                    Picker(L("推理强度"), selection: $effort) { if ["codebuddy", "pi", "omp"].contains(source.provider) { Text(L("不发送推理强度")).tag("disabled") } else { Text(source.provider == "zcode" ? L("服务端默认") : L("客户端默认")).tag("") }; ForEach(source.provider == "codebuddy" ? ["minimal", "low", "medium", "high", "xhigh", "max"] : ["low", "medium", "high", "xhigh", "max"], id: \.self) { Text($0).tag($0) } }
                    if source.provider == "codebuddy" { Text(L("新连接默认使用 low；模型不支持推理参数时，选择不发送推理强度。")).font(AppFont.secondary).foregroundStyle(.secondary) }
                }
            }
            SecureField(source.provider == "claude" ? L("API Key / Token（留空保留）") : L("API Key（留空保留已保存 Key）"), text: $apiKey)
            Toggle(L("服务无需 Key"), isOn: $noKey)
            if !pathChanged, let message { Text(L(message)).font(AppFont.secondary) }
            if let error { Text(L(error)).foregroundStyle(.red).textSelection(.enabled) }
            HStack {
                HelpNote(title: L("API 连接"), text: L("验证成功后保存并设为 {0} 默认模型。配置路径应与客户端实际使用的文件一致；客户端启动参数或环境变量可能覆盖文件设置。", name))
                Spacer()
                Button(L("取消")) { cancel() }.keyboardShortcut(.cancelAction)
                Button(busy ? L("处理中…") : L("验证并设为默认")) { Task { _ = await save() } }.buttonStyle(.aieyesPrimary).keyboardShortcut(.defaultAction).disabled(loaded == nil || pathChanged)
            }
        }.padding(24).frame(width: 560).disabled(busy)
            .task { await read() }
            .interactiveDismissDisabled(busy || dirty)
            .discardDraftConfirmation($confirmDiscard) { apiKey = ""; dismiss() }
            .updateDraftGuard(name + L(" API 配置"), snapshot: draftValue, dirty: dirty, saving: busy, save: { await save() }, discard: { apiKey = ""; dismiss() })
            .onDisappear { apiKey = "" }
    }
    private func read() async {
        busy = true; error = nil; defer { busy = false }
        do {
            let result: NativeAPIConfig = try await model.engine.call("agentApi.inspect", params: ["sourceId": source.id, "configPath": configPath])
            loaded = result; configPath = result.configPath; baseUrl = result.baseUrl; modelID = result.model; noKey = result.noKey; apiKey = ""
            contextWindow = result.contextWindow.map(String.init) ?? ""
            maxOutputTokens = result.maxOutputTokens.map(String.init) ?? ""
            authMode = result.authMode ?? "api-key"; effort = result.effort.flatMap { $0.isEmpty ? nil : $0 } ?? (["codebuddy", "pi", "omp"].contains(source.provider) ? "low" : "")
            initialDraft = draftValue
            message = result.hasApiKey ? L("已读取，Key 已保存") : L("已读取")
        } catch {
            self.error = error.localizedDescription
            if loaded == nil, let location: NativeAPIConfig = try? await model.engine.call("agentApi.inspect", params: ["sourceId": source.id, "locationOnly": true]) { configPath = location.configPath }
            if initialDraft == nil { initialDraft = draftValue }
        }
    }
    private func save() async -> Bool {
        guard !busy, let loaded else { return false }
        guard configPath == loaded.configPath else { error = L("配置路径已改变，请先读取此配置"); return false }
        busy = true; error = nil; defer { busy = false }
        do {
            var params: [String: Any] = ["sourceId": source.id, "configPath": configPath, "revision": loaded.revision, "baseUrl": baseUrl, "model": modelID, "apiKey": apiKey, "noKey": noKey]
            if requiresContext {
                guard let context = Int(contextWindow), (1024...16_777_216).contains(context) else { throw ClientError.message(L("请输入有效的模型上下文窗口大小")) }
                params["contextWindow"] = context
            }
            if requiresOutput {
                guard let output = Int(maxOutputTokens), output > 0 else { throw ClientError.message(L("请输入有效的最大输出 Token 数")) }
                params["maxOutputTokens"] = output
            }
            if let revision = loaded.nativeRevision { params["nativeRevision"] = revision }
            if supportsEffort { params["effort"] = effort }
            if source.provider == "claude" { params["authMode"] = authMode }
            let _: NativeAPIConfig = try await model.engine.call("agentApi.save", params: params)
            apiKey = ""; saved(); dismiss(); return true
        } catch { self.error = error.localizedDescription; return false }
    }
}
