import SwiftUI

struct BuddyAuthState: Decodable {
    var id: String?
    var phase: String
    var message: String?
    var authUrl: String?
    var connected: Bool
}

struct BuddyAuthView: View {
    @ObservedObject var model: AppModel
    let provider: String
    @Environment(\.dismiss) private var dismiss
    @State private var engine = EngineClient(configurationOnly: true, idleTimeout: 60)
    @State private var status: BuddyAuthState?
    @State private var error: String?
    @State private var sending = false
    @State private var authorizing = false
    @State private var closed = false
    @State private var region = "cn"
    @State private var copiedUrl = false
    private var waiting: Bool { ["waiting", "authorized"].contains(status?.phase ?? "") }
    private func call(_ method: String) async {
        guard !sending else { return }
        sending = true; defer { sending = false }; error = nil
        if method == "start" { authorizing = true }
        if ["cancel", "logout"].contains(method) { authorizing = false }
        do {
            status = try await engine.call("buddyAuth." + method, params: ["provider": provider, "region": region, "id": status?.id ?? ""])
            if status?.connected == true || method == "logout" { let saved: Settings = try await engine.call("settings.get"); model.acceptConfiguration(saved); Task { await model.refreshQuotas() } }
            if authorizing, status?.connected == true, !closed, !Task.isCancelled { closed = true; model.showAccountNotice(status?.message ?? L("账户已添加")); dismiss() }
        } catch { self.error = L(error.localizedDescription) }
    }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage
        VStack(alignment: .leading, spacing: 18) {
            Text(L("登录查看余额")).font(AppFont.title)
            Text(L("可选登录，使用非公开接口；可随时退出登录。仅用于查看余额。")).foregroundStyle(.secondary)
            Picker(L("登录地区"), selection: $region) {
                Text(L("中国大陆")).tag("cn")
                Text(L("国际版")).tag("global")
            }.disabled(sending || waiting)
            if let message = status?.message { Text(L(message)).textSelection(.enabled) }
            if let raw = status?.authUrl, let url = URL(string: raw), url.scheme == "https" {
                HStack {
                    Link(L("打开授权网页"), destination: url)
                    Button(L("复制授权网址")) { Pasteboard.copy(raw); copiedUrl = true }
                    if copiedUrl { Text(L("已复制")).font(AppFont.caption).foregroundStyle(.secondary) }
                }
            }
            if waiting { ProgressView().controlSize(.small) }
            if let error { ErrorNotice(message: error) }
            HStack {
                Button(L("登录查看余额")) { Task { await call("start") } }.disabled(sending || waiting)
                if status?.connected == true { Button(L("退出所有余额登录")) { Task { await call("logout") } }.disabled(sending) }
                Spacer()
                Button(waiting ? L("取消授权") : L("完成")) { Task { if waiting { await call("cancel") }; dismiss() } }.keyboardShortcut(.cancelAction).disabled(sending)
            }
        }.padding(DesignTokens.dialogPadding).frame(width: DesignTokens.dialogAgyWidth).interactiveDismissDisabled(sending)
        .task {
            await call("status")
            while !Task.isCancelled, !closed {
                do { try await Task.sleep(for: .seconds(2)) } catch { break }
                if waiting && !sending { await call("status") }
            }
        }
        .onDisappear { closed = true;
            if waiting && status?.connected != true { let id = status?.id ?? ""; Task { let _: BuddyAuthState? = try? await engine.call("buddyAuth.cancel", params: ["id": id]) } }
        }
    }
}
