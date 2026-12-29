import SwiftUI

struct AgyProfile: Decodable, Identifiable {
    struct Identity: Decodable { var key: String, email: String, plan: String, authMethod: String? }
    var id: String, name: String, identity: Identity, current: Bool?
}
struct AgyProcess: Decodable, Identifiable {
    var pid: Int, name: String, canClose: Bool
    var parentPid: Int?, blockingReason: String?, kind: String?, activeTurn: Bool?, cascadeId: String?, cwd: String?, resumeCommand: String?, appPath: String?
    var id: Int { pid }
}
struct AgyResumeSession: Decodable, Identifiable {
    var command: String
    var pid: Int?, cascadeId: String?, cwd: String?
    var id: String { (cascadeId ?? "") + ":" + command }
}
struct AgyInspection: Decodable {
    var profiles: [AgyProfile], processes: [AgyProcess], preservedProcesses: [AgyProcess]?
    var version: String?, storageMode: String, currentIdentity: String?, activeError: String?
    var cliAvailable: Bool?, resolvedBinary: String?, cliError: String?, cliErrorCode: String?
    var desktopAvailable: Bool?, desktopPath: String?
    var storageLabel: String {
        switch storageMode {
        case "keychain": L("系统钥匙串")
        case "secret-service": L("系统凭据库")
        case "credential-manager": L("系统凭据管理器")
        case "file": L("文件")
        default: storageMode
        }
    }
}
struct AgyAdoptResult: Decodable {
    var profile: AgyProfile?
    var created: Bool?
    var accountArchived: Bool?
    var quotaEnabled: Bool?
}
struct AgyOperation: Decodable, Identifiable {
    var operationId: String, status: String, authUrl: String?, error: String?, message: String?
    var processes: [AgyProcess]?, preservedProcesses: [AgyProcess]?
    var fastSwitch: Bool?, workspaceConfirmationRequired: Bool?
    var accountArchived: Bool?, quotaEnabled: Bool?, accountId: String?, statusWarning: String?
    var resumeSessions: [AgyResumeSession]?, relaunchApps: [String]?
    var id: String { operationId }
}

struct AntigravityAccountsView: View {
    @ObservedObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    var targetAccountID: String? = nil
    var initialSourceID: String? = nil
    var intent = "login"
    var onBusyChanged: (Bool) -> Void = { _ in }
    var onCompleted: (AccountFlowResult) -> Void = { _ in }

    @State private var pendingConnection: (kind: String, message: String)?
    @State private var pendingAdoptNotice: String?
    @State private var completed = false
    @State private var visible = false
    @State private var sourceID = ""
    @State private var info: AgyInspection?
    @State private var operation: AgyOperation?
    @State private var prepared: AgyOperation?
    @State private var switchSheet = false
    @State private var switchTarget: AgyProfile?
    @State private var switchSourceID = ""
    @State private var switchError: String?
    @State private var switchedProfileID: String?
    @State private var switchSettingsPending = false
    @State private var switchWarning: String?
    @State private var resumeSessions: [AgyResumeSession] = []
    @State private var busy = false
    @State private var error: String?
    @State private var notice: String?
    @State private var loginSheet = false
    @State private var reauthID: String?
    @State private var loginCode = ""
    @State private var codeSubmitted = false
    @State private var remoteLoginSource: AgentSource?
    @State private var removeProfile: AgyProfile?
    private let engine = EngineClient(idleTimeout: 60)

    private var flowBusy: Bool { busy || operation != nil }
    private var trimmedLoginCode: String { loginCode.trimmingCharacters(in: .whitespacesAndNewlines) }

    private var sources: [AgentSource] {
        model.settings.sources
            .filter { $0.provider == "antigravity" && model.settings.sourceEnabled($0) }
            .sorted { ($0.agyHomeId != nil) && ($1.agyHomeId == nil) }
    }
    private var source: AgentSource? { sources.first { $0.id == sourceID } }
    private var accountID: String { targetAccountID ?? "" }
    private var account: AgentAccount? { model.settings.accounts.first { $0.id == accountID && $0.provider == "antigravity" } }
    private var visibleProfiles: [AgyProfile] {
        guard let account else { return info?.profiles ?? [] }
        return (info?.profiles ?? []).filter { profile in
            let reference = (source?.agyHomeId ?? "") + ":" + profile.id
            if let key = account.identityKey { return key == profile.identity.key }
            return account.profileRefs.contains(reference) || !model.settings.accounts.contains { $0.profileRefs.contains(reference) }
        }
    }

    private func finish(_ kind: String, message: String) {
        guard visible, !completed else { return }
        if kind == "switch" && !resumeSessions.isEmpty { return }
        completed = true
        let label = [account?.name, source.map { model.machineName($0.hostId ?? "local") }].compactMap { $0 }.joined(separator: " · ")
        model.showAccountNotice(label.isEmpty ? message : label + "：" + message)
        onCompleted(AccountFlowResult(kind: kind, accountID: accountID, sourceID: sourceID))
    }

    private func completeConnection(_ kind: String, message: String) async throws {
        pendingConnection = (kind, message)
        try await settingsChanged(); try await refresh()
        guard await model.refreshAgyAccountStatuses(sourceID: sourceID, using: engine) else {
            error = L("账户已保存，设备状态刷新失败，请重试读取。"); return
        }
        pendingConnection = nil; notice = message; Task { await model.reload() }; finish(kind, message: message)
    }

    private func completeAdopt(message: String) async throws {
        pendingAdoptNotice = message
        try await settingsChanged(); try await refresh()
        guard await model.refreshAgyAccountStatuses(sourceID: sourceID, using: engine) else {
            error = L("已读取当前登录，设备状态刷新失败，请重试读取。"); return
        }
        pendingAdoptNotice = nil; notice = message; Task { await model.reload() }
    }

    private func adoptNotice(for result: AgyAdoptResult) -> String {
        let name = result.profile?.identity.email.isEmpty == false ? result.profile!.identity.email : (result.profile?.name ?? L("当前登录账户"))
        if result.accountArchived == true {
            return L("已读取当前登录账户「{0}」，该账户已归档，可在账户页恢复。", name)
        }
        if result.created == true {
            return L("已读取当前登录账户「{0}」，已加入账户列表。", name)
        }
        return L("已读取当前登录账户「{0}」，登录状态已同步。", name)
    }

    private func submitAuthorizationCode(_ activeOperation: AgyOperation) {
        let code = trimmedLoginCode
        guard !code.isEmpty else { error = L("请输入授权码"); return }
        loginCode = ""
        codeSubmitted = true
        perform {
            let updated: AgyOperation = try await loginCall("login.submitCode", ["operationId": activeOperation.operationId, "code": code])
            operation = updated
        }
    }

    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        Form {
            Section(intent == "switch" ? L("切换账户") : L("Antigravity 登录")) {
                Text(intent == "switch"
                     ? L("选择目标账户后，检查并确认切换。凭据保存在登录机器，不上传或复制。")
                     : account.map { L("在所选机器登录「{0}」，请使用同一个 Google 账户。", $0.name) }
                     ?? L("独立登录新账户不会覆盖当前日常账号；登录成功后可随时原地切换并后台查询所有账号额度。"))
                    .foregroundStyle(.secondary)
                Text(L("切换会更新机器当前使用的 Antigravity 账号；使用 API Key 或 ADC 的进程会保留。")).foregroundStyle(.secondary)
                AccountLocation(sources: sources, sourceID: $sourceID, machineName: model.machineName)
                    .disabled(busy || operation != nil)
                if sources.isEmpty {
                    Text(L("暂无可用运行位置。请启用 Antigravity、选择机器并开启目录采集。")).foregroundStyle(.secondary)
                    Button(L("机器与采集设置")) { model.openSettings(.init(provider: "antigravity", section: "machines")); dismiss() }
                }
                if let source { Text(source.path).font(AppFont.secondary).textSelection(.enabled) }
                if let error {
                    HStack {
                        ErrorNotice(message: error)
                        Button(L("重试读取")) {
                            perform {
                                if let id = switchedProfileID { await refreshAfterSwitch(profileID: id) }
                                else if let pendingAdoptNotice { try await completeAdopt(message: pendingAdoptNotice) }
                                else if let pendingConnection { try await completeConnection(pendingConnection.kind, message: pendingConnection.message) }
                                else { try await refresh() }
                            }
                        }.disabled(busy)
                    }
                }
                if let notice { Text(L(notice)).foregroundStyle(Palette.ok) }
                if let activeErr = info?.activeError, !activeErr.isEmpty {
                    Text(L(activeErr)).foregroundStyle(Palette.warn).textSelection(.enabled)
                }
                if busy { ProgressView().controlSize(.small) }
                if intent == "login" {
                    HStack {
                        Button(L("读取当前登录账户")) {
                            perform {
                                try await ensureManaged()
                                let result: AgyAdoptResult = try await call("adopt", ["accountId": accountID])
                                try await completeAdopt(message: adoptNotice(for: result))
                            }
                        }
                        if let currentSource = source, currentSource.hostId != nil {
                            Button(L("远端浏览器授权")) { remoteLoginSource = currentSource }
                        } else {
                            Button(account == nil ? L("登录新账户") : L("登录此账户")) { error = nil; reauthID = nil; loginSheet = true }
                        }
                    }.disabled(busy || source == nil || operation != nil)
                    Text(source?.hostId != nil
                         ? L("SSH 远端机器需先通过「远端浏览器授权」登录，完成后点击「读取当前登录账户」加入切换列表。")
                         : L("「读取当前登录账户」会导入本机当前已登录的 Antigravity 账号（支持桌面客户端与 CLI）；「登录新账户」在独立环境授权新账号，不会覆盖当前账号。"))
                        .font(AppFont.secondary).foregroundStyle(.secondary)
                }
                if let info {
                    Text(L("{0} · 认证存储 {1} · {2} 个相关进程", info.version ?? (info.desktopAvailable == true ? L("桌面客户端") : L("CLI 版本未知")), info.storageLabel, info.processes.count))
                        .font(AppFont.secondary).foregroundStyle(.secondary)
                }
                if let info, info.cliAvailable == false {
                    if info.desktopAvailable == true {
                        Text(L("已检测到 Antigravity 桌面客户端。可直接读取当前登录账户、查询额度并切换已保存账户；如需独立授权新账户，可安装 agy CLI，或在桌面客户端切换登录后点击「读取当前登录账户」。"))
                            .font(AppFont.secondary).foregroundStyle(.secondary)
                    } else {
                        Text(L(info.cliError ?? "agy CLI 暂不可用")).foregroundStyle(Palette.warn).textSelection(.enabled)
                        if let binary = info.resolvedBinary { Text(L("检查的程序：") + binary).font(AppFont.secondary).textSelection(.enabled) }
                        Button(L("机器与 CLI 设置")) { model.openSettings(.init(provider: "antigravity", section: "machines")) }
                    }
                }
            }
            if !resumeSessions.isEmpty {
                Section(L("可恢复的先前会话")) {
                    ForEach(resumeSessions) { session in
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(session.command).font(.system(size: DesignTokens.fontSecondary, design: .monospaced)).textSelection(.enabled)
                                if let cwd = session.cwd, !cwd.isEmpty { Text(cwd).font(AppFont.secondary).foregroundStyle(.secondary) }
                            }
                            Spacer()
                            Button(L("复制恢复命令")) { copy(session.command, successMessage: L("已复制恢复命令")) }
                        }
                    }
                }
            }
            if let operation {
                Section(L("等待授权")) {
                    HStack(spacing: 8) {
                        ProgressView().controlSize(.small)
                        Text(L(operation.message ?? L("正在准备独立登录会话…"))).foregroundStyle(.secondary)
                    }
                    if operation.workspaceConfirmationRequired == true {
                        Text(L("CLI 正在询问是否信任临时空目录，请点击下方按钮继续。")).font(AppFont.secondary).foregroundStyle(Palette.warn)
                        Button(L("确认临时目录")) {
                            perform {
                                let updated: AgyOperation = try await loginCall("login.confirmWorkspace", ["operationId": operation.operationId])
                                self.operation = updated
                            }
                        }.buttonStyle(.aieyesPrimary).disabled(busy)
                    }
                    if let url = operation.authUrl {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(L("步骤 1：打开登录页面，在浏览器中完成 Google 授权。")).font(AppFont.secondary.weight(.medium))
                            HStack {
                                Button(L("打开登录页面")) {
                                    perform { let _: Acknowledgement = try await model.accountEngine.call("agyAuth.login.openUrl", params: ["url": url]) }
                                }
                                Button(L("复制登录链接")) { copy(url) }
                            }
                        }
                        VStack(alignment: .leading, spacing: 6) {
                            Text(L("步骤 2：若浏览器页面显示授权码，请粘贴到下方并点击「提交授权码」（或按回车键）完成登录；若浏览器自动跳转成功则无需填写。"))
                                .font(AppFont.secondary).foregroundStyle(.secondary)
                            HStack {
                                SecureField(L("粘贴浏览器返回的授权码"), text: $loginCode)
                                    .onSubmit { submitAuthorizationCode(operation) }
                                if trimmedLoginCode.isEmpty {
                                    Button(L("提交授权码")) { submitAuthorizationCode(operation) }
                                        .disabled(true)
                                } else {
                                    Button(busy ? L("提交中…") : L("提交授权码")) { submitAuthorizationCode(operation) }
                                        .buttonStyle(.aieyesPrimary)
                                        .disabled(busy)
                                }
                            }
                            if !trimmedLoginCode.isEmpty {
                                Text(L("已填入授权码，请点击「提交授权码」或按回车键提交，请勿直接关闭窗口。"))
                                    .font(AppFont.secondary).foregroundStyle(Palette.warn)
                            } else if codeSubmitted {
                                Text(L("授权码已提交，正在等待 Google 完成验证并保存账户…"))
                                    .font(AppFont.secondary).foregroundStyle(Palette.ok)
                            }
                        }
                    } else if operation.workspaceConfirmationRequired != true {
                        Text(L("正在准备独立登录会话，请稍候…")).font(AppFont.secondary).foregroundStyle(.secondary)
                    }
                    Button(L("取消登录")) {
                        perform {
                            let _: AgyOperation = try await loginCall("login.cancel", ["operationId": operation.operationId])
                            self.operation = nil; loginCode = ""; codeSubmitted = false
                        }
                    }.disabled(busy)
                    Text(L("此过程在隔离环境中运行，不会影响当前正在使用的 Antigravity 账号。")).font(AppFont.secondary).foregroundStyle(.secondary)
                }
            }
            ForEach(visibleProfiles) { profile in
                Section {
                    HStack {
                        Text(profile.name).font(AppFont.section)
                        if profile.current == true { Text(L("当前日常账户")).foregroundStyle(.secondary) }
                    }
                    Text("\(profile.identity.email) · \(profile.identity.plan.isEmpty ? L("订阅未知") : profile.identity.plan)")
                        .font(AppFont.secondary).textSelection(.enabled)
                    HStack {
                        if intent == "login" && !model.settings.accounts.contains(where: { $0.profileRefs.contains((source?.agyHomeId ?? "") + ":" + profile.id) }) {
                            Button(L("添加此账户")) {
                                perform {
                                    try await ensureManaged()
                                    let _: Acknowledgement = try await call("profiles.bind", ["profileId": profile.id, "accountId": accountID])
                                    try await completeConnection("bind", message: L("账户已添加"))
                                }
                            }
                        }
                        if intent == "login" && source?.hostId == nil {
                            Button(L("重新登录")) { error = nil; reauthID = profile.id; loginSheet = true }
                        }
                        if profile.current != true {
                            if intent == "switch" || targetAccountID != nil {
                                Button(L("切换账户")) { perform { await prepareSwitch(profile) } }
                            }
                            if intent == "login" {
                                Button(L("移除"), role: .destructive) { removeProfile = profile }
                            }
                        }
                    }.disabled(busy || operation != nil || source == nil)
                }
            }
        }.formStyle(.grouped).aieyesAccent()
        .updateOperation(L("Antigravity 账户操作"), active: flowBusy)
        .onAppear { visible = true; onBusyChanged(flowBusy) }
        .onDisappear {
            visible = false
            onBusyChanged(false)
            if let activeOp = operation {
                let opId = activeOp.operationId, sid = sourceID, aid = accountID
                Task { let _: AgyOperation? = try? await model.accountEngine.call("agyAuth.login.cancel", params: ["sourceId": sid, "accountId": aid, "operationId": opId]) }
            }
        }
        .onChange(of: flowBusy) { _, value in onBusyChanged(value) }
        .onChange(of: sources.map(\.id)) { _, _ in if source == nil && operation == nil { sourceID = "" } }
        .task {
            if sourceID.isEmpty { sourceID = initialSourceID ?? (targetAccountID == nil && intent == "login"
                    ? sources.first { $0.hostId == nil }?.id : nil) ?? sources.first?.id ?? "" }
        }
        .task(id: sourceID) {
            info = nil; prepared = nil; switchSheet = false; switchedProfileID = nil; pendingConnection = nil; pendingAdoptNotice = nil; resumeSessions = []
            if source != nil {
                perform {
                    try await refresh()
                    if intent == "switch", targetAccountID != nil,
                       let profile = visibleProfiles.first(where: { $0.current != true && account?.profileRefs.contains((source?.agyHomeId ?? "") + ":" + $0.id) == true }) {
                        await prepareSwitch(profile)
                    }
                }
            }
        }
        .task(id: operation?.operationId) {
            guard let id = operation?.operationId else { return }
            while !Task.isCancelled {
                do {
                    let result: AgyOperation = try await loginCall("login.status", ["operationId": id, "accountId": accountID])
                    if ["succeeded", "failed", "cancelled"].contains(result.status) {
                        if result.status == "succeeded" {
                            notice = result.accountArchived == true
                                ? L("登录已保存，该账户已归档，可在账户页恢复。")
                                : result.quotaEnabled == false
                                    ? L("登录成功，该账户的额度查询已暂停。")
                                    : L("登录成功，已启用此账户的额度查询。")
                            if result.accountArchived != true, result.quotaEnabled != false, result.statusWarning == nil {
                                try await completeConnection("login", message: notice ?? L("账户已添加"))
                            } else {
                                try await settingsChanged(); try await refresh()
                                if let warning = result.statusWarning { error = warning }
                            }
                        } else {
                            error = result.error ?? L("登录已结束")
                        }
                        operation = nil; loginCode = ""; codeSubmitted = false; break
                    }
                    operation = result
                } catch { self.error = error.localizedDescription }
                do { try await Task.sleep(for: .milliseconds(1200)) } catch { break }
            }
        }
        .sheet(isPresented: $switchSheet, onDismiss: { prepared = nil; switchTarget = nil; switchError = nil }) { switchConfirmation }
        .sheet(item: $remoteLoginSource, onDismiss: { perform { try await settingsChanged(); try await refresh() } }) { remote in
            AntigravityLoginView(model: model, source: remote)
        }
        .sheet(isPresented: $loginSheet) {
            VStack(alignment: .leading, spacing: 16) {
                Text(reauthID == nil ? L("添加 Antigravity 账户") : L("重新登录原账户")).font(AppFont.section)
                AccountLocation(sources: sources, sourceID: $sourceID, machineName: model.machineName, review: true)
                Text(L("点击「开始登录」后将在隔离环境中获取 Google 授权链接，不会影响当前日常账号。在浏览器完成授权后，若页面显示授权码，请粘贴并点击「提交授权码」完成登录。默认以邮箱命名，可在账户设置中修改。")).foregroundStyle(.secondary)
                if let error { ErrorNotice(message: error).foregroundStyle(Palette.warn) }
                HStack {
                    Button(L("取消")) { loginSheet = false }
                    Spacer()
                    Button(L("开始登录")) {
                        perform {
                            try await ensureManaged()
                            var params: [String: Any] = [:]
                            if let reauthID { params["profileId"] = reauthID }
                            let result: AgyOperation = try await loginCall("login.start", params)
                            loginCode = ""; codeSubmitted = false; operation = result; loginSheet = false
                        }
                    }.buttonStyle(.aieyesPrimary).disabled(source == nil)
                }.disabled(busy)
            }.padding(DesignTokens.dialogPadding).frame(width: 450).interactiveDismissDisabled(busy)
        }
        .sheet(item: $removeProfile) { profile in
            DangerConfirmation(
                title: L("移除账户档案？"),
                explanation: L("删除此位置保存的登录凭据，历史记录保留。"),
                affected: [profile.name],
                confirmLabel: L("确认移除"),
                cancel: { removeProfile = nil },
                confirm: {
                    removeProfile = nil
                    perform {
                        try await ensureManaged()
                        let _: Acknowledgement = try await call("profiles.remove", ["profileId": profile.id])
                        try await settingsChanged(); try await refresh()
                    }
                }
            )
        }
    }

    private func call<T: Decodable>(_ method: String, _ parameters: [String: Any] = [:]) async throws -> T {
        try await call(method, parameters, via: engine)
    }
    private func loginCall<T: Decodable>(_ method: String, _ parameters: [String: Any] = [:]) async throws -> T {
        try await call(method, parameters, via: model.accountEngine)
    }
    private func call<T: Decodable>(_ method: String, _ parameters: [String: Any], via client: EngineClient) async throws -> T {
        var params = parameters; params["sourceId"] = sourceID
        if params["accountId"] == nil { params["accountId"] = accountID }
        return try await client.call("agyAuth." + method, params: params)
    }
    private func refresh() async throws {
        info = try await call("profiles.inspect")
    }

    private var switchConfirmation: some View {
        let processes = prepared?.processes ?? []
        let fast = prepared != nil && processes.isEmpty
        let blocked = processes.contains { !$0.canClose }
        let activeTurns = processes.filter { $0.activeTurn == true }
        return VStack(alignment: .leading, spacing: 16) {
            Text(L("确认切换账户")).font(AppFont.title)
            Text((info?.profiles.first(where: { $0.current == true })?.name ?? L("当前登录")) + " → " + (switchTarget?.name ?? L("目标账户"))).font(AppFont.section)
            if let source { Text(source.displayName + " · " + source.path).font(AppFont.secondary).textSelection(.enabled) }
            if !fast {
                Text(L("请先保存工作。切换将更新系统登录凭据并关闭运行中的 Antigravity OAuth 进程，防止旧会话刷新覆盖新账号；使用 API Key 或 ADC 的进程会保留。")).foregroundStyle(Palette.warn)
            }
            if !activeTurns.isEmpty {
                Text(L("检测到 {0} 个正在执行任务的 agy 会话，建议等待本轮完成后再切换。", activeTurns.count)).foregroundStyle(Palette.warn)
            }
            if let switchError { ErrorNotice(message: switchError).foregroundStyle(Palette.warn).textSelection(.enabled) }
            if busy { HStack { ProgressView().controlSize(.small); Text(prepared == nil ? L("正在检查…") : L("正在切换…")) } }
            if let prepared {
                if let preserved = prepared.preservedProcesses, !preserved.isEmpty {
                    Text(L("将保留 {0} 个使用 API Key 或 ADC 的进程。", preserved.count)).foregroundStyle(.secondary)
                }
                if blocked {
                    Text(L("暂时无法切换，请先处理以下进程，再重新检查。")).foregroundStyle(Palette.warn)
                } else {
                    Text(fast ? L("没有需要关闭的 Antigravity 进程，可立即原地切换。") : L("确认后将优雅关闭以下进程，并在切换后提供会话恢复命令。"))
                }
                if !processes.isEmpty {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 10) {
                            ForEach(processes) { process in
                                VStack(alignment: .leading, spacing: 3) {
                                    HStack {
                                        Text("\(process.name) · PID \(String(process.pid))")
                                        if process.activeTurn == true { Text(L("执行中")).font(AppFont.secondary).foregroundStyle(Palette.warn) }
                                    }
                                    if let cwd = process.cwd, !cwd.isEmpty { Text(cwd).font(AppFont.secondary).foregroundStyle(.secondary) }
                                    if let parent = process.parentPid { Text(L("父进程 PID {0}", parent)).font(AppFont.secondary).foregroundStyle(.secondary) }
                                    if !process.canClose { Text(process.blockingReason ?? L("无法确认归属，请手动关闭后重新检查")).foregroundStyle(Palette.warn) }
                                }
                            }
                        }.frame(maxWidth: .infinity, alignment: .leading)
                    }.frame(maxHeight: 210)
                }
            }
            HStack {
                Button(L("取消")) { switchSheet = false }.keyboardShortcut(.cancelAction)
                Button(L("重新检查")) { if let target = switchTarget { perform { await prepareSwitch(target) } } }
                Spacer()
                Button(fast ? L("立即切换") : L("关闭并切换")) { perform { await commitSwitch() } }
                    .buttonStyle(.aieyesPrimary)
                    .disabled(prepared == nil || blocked)
            }.disabled(busy)
        }.padding(DesignTokens.dialogPadding).frame(width: DesignTokens.dialogApiWidth).interactiveDismissDisabled(busy).aieyesAccent()
    }

    private func prepareSwitch(_ profile: AgyProfile) async {
        pendingConnection = nil; switchTarget = profile; switchSourceID = sourceID; switchError = nil
        switchedProfileID = nil; prepared = nil; resumeSessions = []; switchSheet = true
        do {
            try await ensureManaged()
            let result: AgyOperation = try await call("switch.prepare", ["profileId": profile.id])
            guard switchSheet, switchSourceID == sourceID else { return }
            prepared = result
        } catch { switchError = error.localizedDescription }
    }

    private func commitSwitch() async {
        guard let prepared, let target = switchTarget, switchSourceID == sourceID else { return }
        do {
            let result: AgyOperation = try await call("switch.commit", ["operationId": prepared.operationId, "closeProcesses": true])
            guard result.status == "succeeded" else { throw ClientError.message(result.error ?? L("切换尚未完成，请重新检查")) }
            self.prepared = nil; switchedProfileID = target.id; switchSheet = false
            resumeSessions = result.resumeSessions ?? []
            switchSettingsPending = result.accountId != nil; switchWarning = result.statusWarning
            await refreshAfterSwitch(profileID: target.id)
        } catch {
            switchError = error.localizedDescription
            self.prepared = nil
        }
    }

    private func refreshAfterSwitch(profileID: String) async {
        do {
            if switchSettingsPending { try await settingsChanged(); switchSettingsPending = false }
            try await refresh()
            let current = info?.profiles.first { $0.id == profileID }?.current == true
            let updated = await model.refreshAgyAccountStatuses(sourceID: sourceID, using: engine)
            if current {
                Task { await model.reload() }
                notice = resumeSessions.isEmpty
                    ? L("Antigravity 账户已切换")
                    : L("Antigravity 账户已切换，可直接复制下方命令恢复先前会话")
                if !updated { error = L("账户已切换，设备状态刷新失败，请重试读取。") }
                else if let switchWarning { error = switchWarning }
                else { finish("switch", message: notice ?? L("账户已添加")) }
            } else {
                notice = nil; error = L("当前登录与目标账户不一致，请重新检查。")
            }
        } catch {
            notice = L("切换已提交，当前账户待确认。")
            self.error = L("状态读取失败：") + L(error.localizedDescription)
        }
    }

    private func settingsChanged() async throws {
        let saved: Settings = try await engine.call("settings.get")
        model.acceptConfiguration(saved)
    }
    private func ensureManaged() async throws {
        if source?.agyHomeId == nil {
            let _: Acknowledgement = try await call("enable")
            try await settingsChanged()
        }
    }
    private func copy(_ text: String, successMessage: String? = nil) {
        if Pasteboard.copy(text) { notice = successMessage ?? L("已复制") } else { error = L("复制失败，请重试") }
    }
    private func perform(_ action: @escaping @MainActor () async throws -> Void) {
        guard !busy else { return }; busy = true; error = nil; notice = nil
        Task { @MainActor in defer { busy = false }; do { try await action() } catch { self.error = error.localizedDescription } }
    }
}
