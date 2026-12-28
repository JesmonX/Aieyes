import SwiftUI

/// Native credentials are detected automatically at launch and when their files change.
@MainActor struct NativeConnectionsSection: View {
    @SurfaceModel var model: AppModel
    let provider: String, kind: String
    @State private var removing: String?
    @State private var error: String?
    @State private var confirmingRemoveAll = false
    private var rows: [NativeConnection] { (model.settings.nativeConnections ?? []).filter { row in CoreContract.sameAgent(row.provider, provider) && row.kind == kind && !model.settings.accounts.contains(where: { a in a.key == row.accountKey && a.archived == true }) } }
    @AppStorage("aieyes.language") private var interfaceLanguage = "zh-CN"
    var body: some View {
        let _ = interfaceLanguage;
        let visible = rows
        if !visible.isEmpty {
            PersistentSection(key: "settings.section.\(provider).native-\(kind)",
                              title: kind == "api" ? L("自动发现的原生 API（{0}）", visible.count) : L("已发现的原生登录凭据（{0}）", visible.count),
                              initiallyExpanded: false) {
                VStack(alignment: .leading, spacing: 10) {
                    HStack {
                        Text(L("仅从 Aieyes 列表隐藏，不会删除原机器上的凭据文件。"))
                            .font(AppFont.secondary).foregroundStyle(.secondary)
                        Spacer()
                        Button(L("全部隐藏")) { confirmingRemoveAll = true }.disabled(removing != nil)
                            .confirmationDialog(L("隐藏全部连接？"), isPresented: $confirmingRemoveAll) {
                                Button(L("全部隐藏")) { remove(visible.map(\.id)) }
                            } message: { Text(L("将隐藏 {0} 项。重新登录 Agent 后可再次自动发现。", visible.count)) }
                    }
                    ForEach(visible) { row in
                        HStack(alignment: .top) {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(row.displayName)
                                Text(model.machineName(row.machineId) + " · " + row.statusLabel + (row.accountKey == nil ? "" : L(" · 已关联账户"))).font(AppFont.secondary).foregroundStyle(.secondary)
                                if !row.clientLabel.isEmpty { Text(row.clientLabel).font(AppFont.secondary).foregroundStyle(.secondary) }
                                if !row.models.isEmpty { Text(row.models.joined(separator: "、")).font(AppFont.secondary) }
                                Text(row.configPath).font(AppFont.secondary).foregroundStyle(.secondary).textSelection(.enabled)
                                Text(L(row.note)).font(AppFont.secondary).foregroundStyle(.secondary)
                            }.frame(maxWidth: .infinity, alignment: .leading)
                            Button(L("从列表隐藏")) { remove([row.id]) }.disabled(removing != nil)
                        }
                    }
                    if let error { Text(L(error)).foregroundStyle(Palette.warn) }
                }
            }
        }
    }
    private func remove(_ ids: [String]) {
        guard removing == nil else { return }
        removing = ids.first
        Task {
            defer { removing = nil }
            do {
                let result: NativeRemovalResult = try await model.engine.call("accounts.native.remove", params: ["connectionIds":ids])
                model.acceptConfiguration(result.settings); error = nil
            } catch { self.error = error.localizedDescription }
        }
    }
}
private struct NativeRemovalResult: Decodable { var settings: Settings }
