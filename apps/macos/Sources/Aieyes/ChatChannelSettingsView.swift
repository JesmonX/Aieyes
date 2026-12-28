import SwiftUI

struct ChatChannelSettingsView: View {
    @SurfaceObserved var service: ChatChannelService
    @State private var sessionLimit = 30
    @State private var editing = false
    @State private var unpairing: ChatChannelStatus?
    @AppStorage("aieyes.language") private var language = "zh-CN"
    private func progress(_ status: ChatChannelStatus) -> some View {
        let configured = status.hasSecret && !status.appId.isEmpty
        let steps = [(L("配置飞书"), configured && status.enabled), (L("长连接"), status.connection.state == "connected"), (L("配对私聊"), status.paired)]
        return HStack(spacing: 8) {
            ForEach(steps.indices, id: \.self) { index in
                let step = steps[index]
                let next = index == steps.firstIndex(where:{ !$0.1 })
                VStack(alignment: .leading, spacing: 6) {
                    Capsule().fill(step.1 ? Palette.ok : next ? Palette.accent : Color.secondary.opacity(0.22)).frame(height: 5)
                    HStack(spacing: 5) {
                        Image(systemName: step.1 ? "checkmark.circle.fill" : "\(index + 1).circle")
                        Text(step.0)
                        }.font(AppFont.body.weight(.medium))
                    Text(next ? L("下一步") : step.1 ? L("已完成") : L("未完成")).stateLabel(next ? Palette.accent : step.1 ? Palette.ok : Color.secondary)
                }
                .accessibilityElement(children: .ignore).accessibilityLabel(step.0)
                .accessibilityValue(step.1 ? L("已完成") : L("未完成"))
            }
        }.padding(.vertical, 4)
    }
    var body: some View {
        let _ = language
        Group {
        Section(L("飞书会话控制")) {
            Text(L("在个人私聊中回复问题，或在中断、完成后继续原会话。支持本机与 SSH，按 Agent 和终端能力接入。")).font(AppFont.secondary).foregroundStyle(.secondary)
            if let status = service.status {
                progress(status)
                LabeledContent(L("连接状态"), value: status.connectionTitle)
                LabeledContent(L("个人私聊"), value: status.paired ? L("已配对") : L("尚未配对"))
                if !status.appId.isEmpty { LabeledContent("App ID") { Text(verbatim: status.appId).textSelection(.enabled) } }
                if let error = status.connection.error { ErrorNotice(message: L(error), context: L("聊天渠道")) }
                if let error = status.deliveryError ?? status.workerError { ErrorNotice(message: L(error.message), context: L("聊天渠道")) }
                if let count = status.undelivered, count > 0 { Text(L("{0} 条消息未送达", count)).font(AppFont.secondary).foregroundStyle(.secondary) }
                HStack {
                    Button(L("配置飞书")) { editing = true }.settingsSearchTarget("飞书会话控制")
                    Button(L("创建配对码")) { Task { await service.pair() } }.disabled(!status.enabled || !status.hasSecret || status.paired || service.busy)
                    if status.paired {
                        Button(L("解除配对"), role: .destructive) { unpairing = status }
                            .confirmationDialog(L("解除配对？"), isPresented: Binding(get: { unpairing != nil }, set: { if !$0 { unpairing = nil } }), titleVisibility: .visible, presenting: unpairing) { current in
                                Button(L("解除配对"), role: .destructive) { Task { await service.unpair(revision: current.revision) } }
                                Button(L("取消"), role: .cancel) {}
                            } message: { current in
                                Text(L("待处理指令 {0} 条。解除后须重新配对，未执行指令会取消，待发消息将清除，已提交指令需核对。", current.pending))
                            }
                    }
                }.disabled(service.busy || service.statusUnavailable)
            } else if !service.statusUnavailable { ProgressView(L("正在读取聊天渠道…")) }
            if let pairing = service.pairing, pairing.expiresAt > Date().timeIntervalSince1970 {
                Text(L("在飞书中私聊机器人，发送以下指令；配对码 10 分钟内有效。")).font(AppFont.secondary)
                HStack {
                    Text(verbatim: pairing.message).monospaced().textSelection(.enabled)
                    Spacer()
                    Button(L("复制配对指令")) { NSPasteboard.general.clearContents(); NSPasteboard.general.setString(pairing.message, forType: .string) }
                }
            }
            if let error = service.refreshError {
                ErrorNotice(message: error, context: L("聊天渠道"))
                Button(L("重试")) { Task { await service.refresh() } }
            }
            if let error = service.error {
                ErrorNotice(message: error, context: L("聊天渠道"))
                Button(L("关闭")) { service.dismissError() }
            }
        }
        Section(L("接入步骤")) {
            Text(L("在飞书开放平台创建企业自建应用并启用机器人。"))
            Text(L("订阅 im.message.receive_v1，选择长连接，并开通接收单聊消息和以应用身份发送消息的权限。"))
            Text(L("发布应用，在此保存 App ID 与 App Secret，再生成配对码完成私聊绑定。"))
            Text(L("仅向已配对账号发送问题与最终回复。消息和指令在本机保留 24 小时；退出 Aieyes 或电脑休眠时暂停服务。")).font(AppFont.secondary).foregroundStyle(.secondary)
            Button(L("授权终端自动化")) { Task { await SessionChannelAutomation.authorize() } }
        }
        Section(L("渠道指令")) {
            Text(L("已提交或结果不确定的指令不会自动重发。会话已改变时，请发送新指令。")).font(AppFont.secondary).foregroundStyle(.secondary)
            if service.commands.isEmpty { Text(L("暂无渠道指令")).foregroundStyle(.secondary) }
            ForEach(service.commands) { command in
                VStack(alignment: .leading, spacing: 6) {
                    HStack { Text(verbatim: command.id).monospaced(); Spacer(); Text(command.title).foregroundStyle(.secondary) }
                    Text(verbatim: command.body).lineLimit(4).textSelection(.enabled)
                    if !command.reason.isEmpty { Text(L(command.reason)).font(AppFont.secondary).foregroundStyle(.secondary) }
                    HStack {
                        if command.status == "blocked" { Button(L("重试")) { Task { await service.update(command, retry: true) } } }
                        if command.canCancel { Button(L("取消")) { Task { await service.update(command, retry: false) } } }
                    }.disabled(service.busy)
                }
            }
            if service.commandTotal > 0 {
                HStack {
                    Text(verbatim: "\(service.commands.count) / \(service.commandTotal)").foregroundStyle(.secondary)
                    if service.commandTotal > service.commands.count {
                        Button(L("显示更多")) { Task { await service.moreCommands() } }
                    }
                }
            }
        }
        Section(L("可关联会话")) {
            if service.sessions.isEmpty { Text(L("启用渠道后，这里显示已监测的会话。")).foregroundStyle(.secondary) }
            ForEach(service.sessions.prefix(sessionLimit)) { session in
                VStack(alignment: .leading, spacing: 4) {
                    Text(verbatim: session.title).textSelection(.enabled)
                    Text(L(session.control)).font(AppFont.secondary).foregroundStyle(.secondary)
                }
            }
            if sessionLimit < service.sessions.count {
                HStack {
                    Text(verbatim: "\(sessionLimit) / \(service.sessions.count)").foregroundStyle(.secondary)
                    Button(L("显示更多")) { sessionLimit += 30 }
                }
            }
        }
        }
        .task { service.settingsVisible = true; await service.refresh() }
        .onDisappear { service.settingsVisible = false }
        .sheet(isPresented: $editing) { if let status = service.status { ChatChannelEditor(service: service, initial: status) } }
    }
}

private struct ChatChannelEditor: View {
    @ObservedObject var service: ChatChannelService
    let initial: ChatChannelStatus
    @Environment(\.dismiss) private var dismiss
    @State private var enabled = false
    @State private var allowTerminal = false
    @State private var appID = ""
    @State private var secret = ""
    @State private var error: String?
    @State private var loaded = false
    @State private var saving = false
    @State private var confirmDiscard = false
    private var trimmedID: String { appID.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var dirty: Bool { loaded && (enabled != initial.enabled || allowTerminal != initial.allowTerminal || trimmedID != initial.appId || !secret.isEmpty) }
    private var canSave: Bool { dirty && !saving && !trimmedID.isEmpty && (!secret.isEmpty || (initial.hasSecret && trimmedID == initial.appId)) }
    private func cancel() {
        guard !saving else { return }
        if dirty { confirmDiscard = true } else { secret = ""; dismiss() }
    }
    private func save() async -> Bool {
        guard canSave else { return false }
        saving = true; error = nil; defer { saving = false }
        do {
            try await service.configure(revision: initial.revision, enabled: enabled, appID: appID.trimmingCharacters(in: .whitespacesAndNewlines), secret: secret, allowTerminal: allowTerminal)
            secret = ""; dismiss(); return true
        } catch { self.error = error.localizedDescription; return false }
    }
    var body: some View {
        VStack(spacing: 0) {
            HStack { Text(L("配置飞书")).font(AppFont.title); Spacer() }.padding(22)
            Form {
                Toggle(L("启用飞书会话控制"), isOn: $enabled)
                LabeledContent("App ID") { TextField("App ID", text: $appID, prompt: Text(verbatim: "cli_…")).labelsHidden() }
                LabeledContent("App Secret") { SecureField(initial.hasSecret && trimmedID == initial.appId ? L("已保存，留空保留") : L("输入应用密钥"), text: $secret).labelsHidden() }
                Toggle(L("允许按终端适配输入"), isOn: $allowTerminal)
                Text(L("优先使用原生接口；终端输入需要准确定位原进程和分屏。桌面锁定、权限不足或定位不明确时保留指令。")).font(AppFont.secondary).foregroundStyle(.secondary)
                if initial.hasSecret {
                    Text(L("待处理指令 {0} 条。更改配置会取消未执行指令，清除待发消息。", initial.pending)).font(AppFont.secondary).foregroundStyle(.secondary)
                }
                if let error { ErrorNotice(message: error, context: L("配置飞书")) }
            }.formStyle(AdaptiveGroupedFormStyle()).background(OverlayScrollStyle()).textFieldStyle(.aieyes).disabled(saving)
            HStack {
                Spacer()
                Button(L("取消")) { cancel() }.keyboardShortcut(.cancelAction).disabled(saving)
                Button(L("保存")) { Task { _ = await save() } }.buttonStyle(.aieyesPrimary).keyboardShortcut(.defaultAction).disabled(!canSave)
            }.padding(20)
        }
        .font(AppFont.body).frame(width: 550, height: EditorLayout.height(420)).aieyesAccent()
        .interactiveDismissDisabled(dirty || saving)
        .discardDraftConfirmation($confirmDiscard) { secret = ""; dismiss() }
        .updateDraftGuard(L("聊天渠道"), snapshot: [appID, String(secret.hashValue), String(enabled), String(allowTerminal)].joined(separator: "|"), dirty: dirty, saving: saving, save: { await save() }, discard: { secret = ""; dismiss() })
        .onAppear { if !loaded { enabled = initial.enabled; allowTerminal = initial.allowTerminal; appID = initial.appId; loaded = true } }
        .onDisappear { secret = "" }
    }
}
