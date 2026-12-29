import AppKit
import SwiftUI

/// Mirrors `copilotAuth.*`. Only the user code and GitHub's page address reach the UI; the token stays in core.
struct CopilotAuthState: Decodable {
    var phase: String
    var message: String?
    var deviceFlow: Bool?
    var userCode: String?
    var verificationUri: String?
    var login: String?
    var commands: [String]?
}

/// "GitHub 授权" for Copilot. With Aieyes' own GitHub OAuth App this runs the device flow;
/// without one it guides `copilot login` / `gh auth login` and re-detects. No other app's client id is used.
struct CopilotAuthView: View {
    @ObservedObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var engine = EngineClient(configurationOnly: true, idleTimeout: 60)
    @State private var status: CopilotAuthState?
    @State private var error: String?
    @State private var sending = false
    @State private var authorizing = false
    @State private var closed = false
    @State private var copiedFeedback: String?
    private var waiting: Bool { ["waiting", "authorized"].contains(status?.phase ?? "") }
    private var finished: Bool { ["detected", "authorized"].contains(status?.phase ?? "") }
    private func call(_ method: String) async {
        guard !sending else { return }
        sending = true; defer { sending = false }; error = nil
        if ["cancel", "logout"].contains(method) { authorizing = false }
        do {
            status = try await engine.call("copilotAuth." + method)
            if status?.phase == "waiting" || method == "status" && finished { authorizing = true }
            if finished { let saved: Settings = try await engine.call("settings.get"); model.acceptConfiguration(saved); Task { await model.refreshQuotas() } }
            if authorizing, finished, !closed, !Task.isCancelled { closed = true; model.showAccountNotice(status?.message ?? L("账户已添加")); dismiss() }
        } catch { self.error = L(error.localizedDescription) }
    }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        VStack(alignment: .leading, spacing: 18) {
            Text(L("GitHub 授权")).font(AppFont.title)
            HStack { if waiting || status == nil { ProgressView().controlSize(.small) }; Text(L(status?.message ?? L("正在检查 GitHub 登录…"))).textSelection(.enabled) }
            if status?.phase == "waiting", let code = status?.userCode {
                Text(L("在 GitHub 页面输入授权码")).font(AppFont.secondary).foregroundStyle(.secondary)
                Text(code).font(.system(.title2, design: .monospaced)).textSelection(.enabled)
                HStack {
                    if let raw = status?.verificationUri, let url = URL(string: raw), url.scheme == "https" { Link(L("打开授权网页"), destination: url) }
                    Button(L("复制授权码")) { Pasteboard.copy(code); copiedFeedback = L("已复制") }
                    if let copiedFeedback { Text(copiedFeedback).font(AppFont.caption).foregroundStyle(.secondary) }
                }
            }
            if status?.phase == "external" {
                Text(L("请在终端运行以下命令完成登录后，点击「重新检测」：")).font(AppFont.secondary).foregroundStyle(.secondary)
                ForEach(status?.commands ?? [], id: \.self) { command in
                    HStack {
                        Text(command).font(.system(.body, design: .monospaced)).textSelection(.enabled)
                        Spacer()
                        Button(L("复制命令")) { Pasteboard.copy(command); copiedFeedback = L("已复制") }
                    }
                }
                if let copiedFeedback { Text(copiedFeedback).font(AppFont.caption).foregroundStyle(.secondary) }
            }
            if let error { ErrorNotice(message: error) }
            HStack {
                if status?.phase == "external" { Button(L("重新检测")) { Task { await call("status") } }.disabled(sending) }
                Spacer()
                Button(waiting && status?.phase == "waiting" ? L("取消授权") : L("完成")) {
                    Task { if status?.phase == "waiting" { await call("cancel") }; dismiss() }
                }.keyboardShortcut(.cancelAction).disabled(sending)
            }
        }.padding(DesignTokens.dialogPadding).frame(width: DesignTokens.dialogAgyWidth).interactiveDismissDisabled(sending)
        .task {
            await call("start")
            while !Task.isCancelled, !closed, waiting {
                do { try await Task.sleep(for: .seconds(2)) } catch { break }
                if !sending { await call("status") }
            }
        }
        .onDisappear { closed = true; if status?.phase == "waiting" { Task { let _: CopilotAuthState? = try? await engine.call("copilotAuth.cancel") } } }
    }
}
