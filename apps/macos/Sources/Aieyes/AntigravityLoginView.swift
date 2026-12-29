import SwiftUI

struct AntigravityLoginView: View {
    @ObservedObject var model: AppModel
    let source: AgentSource
    @Environment(\.dismiss) private var dismiss
    @State private var engine = EngineClient(configurationOnly: true, idleTimeout: 60)
    @State private var status: AntigravityLoginState?
    @State private var code = ""
    @State private var codeSubmitted = false
    @State private var copied: String?
    @State private var error: String?
    @State private var sending = false
    @State private var authorizing = false
    @State private var closed = false
    @State private var refreshedSession: String?
    private var active: Bool { status.map { ["checking", "starting", "authorizing", "verifying"].contains($0.phase) } ?? true }
    private var trimmedCode: String { code.trimmingCharacters(in: .whitespacesAndNewlines) }
    private func submitCode() {
        let value = trimmedCode
        guard !value.isEmpty, !sending else { return }
        code = ""; codeSubmitted = true
        Task { await call("submitCode", extra: ["code": value]) }
    }
    private func call(_ method: String, extra: [String: Any] = [:]) async {
        guard !sending else { return }
        sending = true; defer { sending = false }; error = nil
        if ["start", "verify"].contains(method) { refreshedSession = nil; codeSubmitted = false }
        if ["verify", "submitCode", "confirmWorkspace"].contains(method) || method == "start" && status != nil { authorizing = true }
        if method == "cancel" { authorizing = false; codeSubmitted = false }
        do {
            status = try await engine.call("agyAuth." + method, params: ["sourceId":source.id, "id":status?.id ?? ""].merging(extra) { _,new in new }); model.agyLoginActive = active
            if status?.phase == "authorizing" { authorizing = true }
            if status?.authenticated == true, refreshedSession != status?.id {
                try await model.refreshAntigravityAccount(sourceID: source.id, status: status?.accountStatus)
                refreshedSession = status?.id
                if authorizing, !active, status?.metadataError == nil, status?.identityConfirmed == true, status?.current == true, !closed, !Task.isCancelled { closed = true; model.showAccountNotice(status?.message ?? L("账户已添加")); dismiss() }
            }
        }
        catch { self.error = error.localizedDescription }
    }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        VStack(alignment: .leading, spacing: 18) {
            Text(L("Antigravity 登录")).font(AppFont.title)
            Text(source.displayName).font(AppFont.section)
            Text(L("读取机器现有登录，或通过浏览器授权。凭据保存在登录机器。")).font(AppFont.secondary).foregroundStyle(.secondary)
            HStack { if active { ProgressView().controlSize(.small) }; Text(L(status?.message ?? L("准备检查…"))).textSelection(.enabled) }
            if let identity = status?.identity { Text(identity.summary).textSelection(.enabled).foregroundStyle(status?.current == false ? Palette.warn : Color.primary) }
            if let note = status?.metadataError { Text(L(note)).font(AppFont.secondary).foregroundStyle(.secondary) }
            if let raw = status?.authUrl, let url = URL(string: raw) {
                VStack(alignment: .leading, spacing: 6) {
                    Text(L("步骤 1：打开授权网页，在浏览器中完成 Google 授权。")).font(AppFont.secondary.weight(.medium))
                    HStack {
                        Link(L("打开授权网页"), destination: url)
                        Button(L("复制授权网址")) { copied = Pasteboard.copy(raw) ? L("已复制") : L("复制失败，请重试") }
                        if let copied { Text(copied).font(AppFont.secondary).foregroundStyle(.secondary) }
                    }
                }
                VStack(alignment: .leading, spacing: 6) {
                    Text(L("步骤 2：若浏览器页面显示授权码，请粘贴到下方并点击「提交授权码」（或按回车键）完成登录；若浏览器自动跳转成功则无需填写。"))
                        .font(AppFont.secondary).foregroundStyle(.secondary)
                    HStack {
                        SecureField(L("粘贴浏览器返回的授权码"), text: $code).onSubmit { submitCode() }
                        if trimmedCode.isEmpty {
                            Button(L("提交授权码")) { submitCode() }.disabled(true)
                        } else {
                            Button(sending ? L("提交中…") : L("提交授权码")) { submitCode() }.buttonStyle(.aieyesPrimary).disabled(sending)
                        }
                    }
                    if !trimmedCode.isEmpty {
                        Text(L("已填入授权码，请点击「提交授权码」或按回车键提交，请勿直接关闭窗口。"))
                            .font(AppFont.secondary).foregroundStyle(Palette.warn)
                    } else if codeSubmitted && active {
                        Text(L("授权码已提交，正在等待验证登录…"))
                            .font(AppFont.secondary).foregroundStyle(Palette.ok)
                    }
                }
            }
            if status?.workspaceConfirmationRequired == true { Button(L("确认临时目录")) { Task { await call("confirmWorkspace") } }.buttonStyle(.aieyesPrimary).disabled(sending) }
            if let error { ErrorNotice(message: error) }
            HStack {
                if status != nil { Button(L("验证登录")) { Task { await call("verify") } }.disabled(sending || status?.phase == "verifying" || status?.phase == "checking") }
                if !active || status == nil { Button(L("重新登录 / 检查")) { Task { await call("start") } }.disabled(sending) }
                Spacer()
                if active {
                    Button(L("取消授权")) { Task { if status != nil { await call("cancel") }; dismiss() } }.keyboardShortcut(.cancelAction).disabled(sending)
                } else {
                    Button(L("完成")) { dismiss() }.keyboardShortcut(.cancelAction).disabled(sending)
                }
            }
        }.padding(DesignTokens.dialogPadding).frame(width: DesignTokens.dialogAgyWidth).textFieldStyle(.aieyes).interactiveDismissDisabled(active || sending)
        .task {
            model.agyLoginActive = true; await call("start")
            while !Task.isCancelled, !closed {
                do { try await Task.sleep(for: .seconds(1)) } catch { break }
                if !sending, status != nil, active || (status?.authenticated == true && refreshedSession != status?.id) { await call("status") }
            }
        }
        .onDisappear { closed = true; model.agyLoginActive = false; if active, let id = status?.id { Task { let _: AntigravityLoginState? = try? await engine.call("agyAuth.cancel", params: ["sourceId":source.id,"id":id]) } } }
    }
}
