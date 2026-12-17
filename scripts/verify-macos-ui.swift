import Foundation
import SwiftUI
@testable import Aieyes

@main struct VerifyMacUI {
    struct SemanticsFixture: Decodable {
        struct Panel: Decodable {
            var name: String, accounts: [AgentAccount], order: [String]
            var preference: PanelAccountPreference.Preference?, rawPreference: String?, expected: [String: [String]]
        }
        struct Windows: Decodable { var name: String, provider: String, windows: [QuotaWindow], expected: [String] }
        struct FreeQuota: Decodable { var name: String, hide: Bool?, account: AgentAccount, quotas: [Quota], expected: Bool }
        var panels: [Panel], windows: [Windows], freeQuota: [FreeQuota]
    }
    @MainActor static func main() async throws {
        func waitFor(_ description: String, _ condition: () -> Bool) async throws {
            let deadline = ProcessInfo.processInfo.systemUptime + 5
            while !condition() && ProcessInfo.processInfo.systemUptime < deadline {
                try await Task.sleep(for: .milliseconds(10))
            }
            precondition(condition(), "Timed out waiting for \(description)")
        }
        let fixture = try JSONDecoder().decode(SemanticsFixture.self, from: Data(contentsOf: URL(fileURLWithPath: "scripts/fixtures/ui-semantics.json")))
        for row in fixture.panels {
            let preference = try row.rawPreference ?? String(data: JSONEncoder().encode(row.preference), encoding: .utf8)!
            precondition(PanelAccountPreference.selections(preference, accounts: row.accounts, order: row.order) == row.expected, row.name)
        }
        for row in fixture.windows {
            let raw: [String: Any] = ["sourceId":"fixture", "accountId":"fixture", "provider":row.provider, "name":"Fixture", "updatedAt":1, "origin":"fixture", "windows":try JSONSerialization.jsonObject(with: JSONEncoder().encode(row.windows))]
            let quota = try JSONDecoder().decode(Quota.self, from: JSONSerialization.data(withJSONObject: raw))
            precondition(EstimatePresentation.windows(quota).map(\.id) == row.expected, row.name)
        }
        for row in fixture.freeQuota {
            var settings = Settings(); settings.hideFreeQuotaCards = row.hide
            precondition(settings.hidesFreeQuota(row.account, quotas: row.quotas) == row.expected, row.name)
        }
        let periods = ["5h ≈ $100.00", "7d ≈ $500.00/$600.00"]
        for alignment in [HorizontalAlignment.leading, .trailing] {
            func height(_ parts: [String], width: CGFloat) -> Int {
                let view = EstimatePeriods(parts: parts, alignment: alignment).font(.system(size: 14)).frame(width: width)
                return ImageRenderer(content: view).cgImage!.height
            }
            let single = height([periods[1]], width: 180)
            precondition(height(periods, width: 400) == single)
            let wrapped = height(periods, width: 180)
            precondition(wrapped >= single * 2 - 1 && wrapped <= single * 2 + 3, "Wrap only between 5h and 7d")
        }
        let presentation = try JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: "scripts/fixtures/estimate-presentation.json"))) as! [String: Any]
        let recordBase = presentation["record"] as! [String: Any]
        let fieldNames = ["five": "fiveHourValue", "week": "weeklyValue", "ratio": "weeklyRatioValue"]
        precondition(EstimatePresentation.creditSummary([]) == "credits 估值")
        for (status, amount, expected) in [("active", 0.0, "credits 估值（1000 credits ≈ $0.00）"), ("pending", 10.0, "credits 估值")] {
            let raw: [String: Any] = ["status":status, "valuePer1000":amount]
            let record = try JSONDecoder().decode(QuotaEstimate.self, from: JSONSerialization.data(withJSONObject: recordBase.merging(raw) { _, next in next }))
            precondition(EstimatePresentation.creditSummary([record]) == expected)
        }
        for row in presentation["cases"] as! [[String: Any]] {
            let name = row["name"] as! String
            let group = row["group"] as? String
            let quota: Quota?
            if let raw = row["quota"] as? [String: Any] {
                let base: [String: Any] = ["sourceId": "s", "accountId": "fixture", "name": "Fixture", "updatedAt": 2, "origin": "fixture"]
                quota = try JSONDecoder().decode(Quota.self, from: JSONSerialization.data(withJSONObject: base.merging(raw) { _, next in next }))
            } else { quota = nil }
            let records = try ((row["records"] as? [[String: Any]]) ?? [[:]]).map { raw in
                try JSONDecoder().decode(QuotaEstimate.self, from: JSONSerialization.data(withJSONObject: recordBase.merging(raw) { _, next in next }))
            }
            precondition(EstimatePresentation.summary(records, quota: quota, group: group) == row["summary"] as! String, name)
            let fields = EstimatePresentation.entries(records, quota: quota, group: group).map { fieldNames[$0.id]! }
            precondition(fields == row["fields"] as! [String], name)
            let visible = EstimatePresentation.visibility(quota, records: records, group: group)
            if !visible.five { precondition(!visible.help.contains("5h") && !visible.help.contains("容量倍率"), name) }
            if !visible.direct { precondition(!visible.help.contains("同期") && !visible.help.contains("周额度消耗比例"), name) }
        }
        let panelAccounts = (0..<20).map { AgentAccount(id: "a\($0)", name: "账户 \($0)", provider: "codex", quotaEnabled: true) }
        let order = panelAccounts.reversed().map(\.key)
        let defaults = PanelAccountPreference.selections("{}", accounts: panelAccounts, order: order)
        precondition(defaults["codex"] == Array(order.prefix(5)))
        let manualAll = PanelAccountPreference.encode(["codex": panelAccounts.map(\.key)])
        precondition(PanelAccountPreference.selections(manualAll, accounts: panelAccounts, order: order)["codex"]?.count == 20, "Manual panel selection is unlimited")
        let empty = PanelAccountPreference.selections("{\"codex\":[]}", accounts: panelAccounts, order: order)
        precondition(empty["codex"]?.isEmpty == true)
        let malformed = PanelAccountPreference.selections("invalid", accounts: panelAccounts, order: order)
        precondition(malformed["codex"]?.count == 5)
        let chosen = PanelAccountPreference.selections(PanelAccountPreference.encode(["codex": ["codex:a19", "codex:a19", "codex:missing", "codex:a0"]]), accounts: panelAccounts, order: order)
        precondition(chosen["codex"] == ["codex:a19", "codex:a0"])
        let archivedAccounts = panelAccounts.map { var account = $0; account.archived = true; return account }
        precondition(PanelAccountPreference.selections(PanelAccountPreference.encode(chosen), accounts: archivedAccounts, order: order)["codex"]?.isEmpty == true)
        let renamed = [AgentAccount(id: "replacement", name: "替换账户", provider: "agy", quotaEnabled: true)]
        let stale = PanelAccountPreference.encode(["agy": ["agy:removed"]])
        precondition(PanelAccountPreference.selections(stale, accounts: renamed, order: [])["agy"] == [], "An unavailable manual choice must not fall back to another account")
        precondition(PanelAccountPreference.selections(PanelAccountPreference.encode(["agy": []]), accounts: renamed, order: [])["agy"] == [])
        precondition(PanelAccountPreference.selections(PanelAccountPreference.encode(["agy": []], automatic: ["agy"]), accounts: renamed, order: [])["agy"] == ["agy:replacement"])
        let preferenceSuite = "aieyes-antigravity-" + UUID().uuidString
        let preferences = UserDefaults(suiteName: preferenceSuite)!
        defer { preferences.removePersistentDomain(forName: preferenceSuite) }
        preferences.set(PanelAccountPreference.encode(["agy": ["agy:shared"], "antigravity": ["antigravity:shared"]]), forKey: "panel.accounts.v2")
        preferences.set(false, forKey: "quota.expanded.v2.panel.agy:shared")
        let aliases = ["agy:shared": "antigravity:legacy-shared"]
        PanelAccountPreference.migrateAntigravity(aliases, defaults: preferences)
        let migrated = PanelAccountPreference.decode(preferences.string(forKey: "panel.accounts.v2")!)
        precondition(migrated.providers["agy"] == nil)
        precondition(migrated.providers["antigravity"]?.keys == ["antigravity:shared", "antigravity:legacy-shared"])
        precondition(preferences.object(forKey: "quota.expanded.v2.panel.antigravity:legacy-shared") as? Bool == false)
        let savedPreference = preferences.string(forKey: "panel.accounts.v2")
        PanelAccountPreference.migrateAntigravity(aliases, defaults: preferences)
        precondition(preferences.string(forKey: "panel.accounts.v2") == savedPreference)
        let legacyFilters = DashboardFilterPreference(provider: "codex", source: "old-source", account: "codex:old", model: "old-model", days: 30, dateRange: DashboardDateRange(kind: "custom", start: "2026-09-01", end: "2026-09-30"))
        let todayFilters = DashboardFilterPreference(provider: "codex")
        let analysisFilters = legacyFilters.normalized(for: "analysis")
        preferences.set(try JSONEncoder().encode(legacyFilters), forKey: NativePanelKey.filters.rawValue)
        for scope in ["panel", "overview"] { precondition(DashboardFilterPreference.read(scope: scope, defaults: preferences) == todayFilters) }
        precondition(DashboardFilterPreference.read(scope: "analysis", defaults: preferences) == analysisFilters)
        let panelFilters = DashboardFilterPreference(provider: "claude", days: 1)
        panelFilters.save(scope: "panel", defaults: preferences)
        precondition(DashboardFilterPreference.read(scope: "panel", defaults: preferences) == panelFilters)
        precondition(DashboardFilterPreference.read(scope: "overview", defaults: preferences) == todayFilters)
        precondition(DashboardFilterPreference.read(scope: "analysis", defaults: preferences) == analysisFilters)
        precondition(DashboardFilterPreference.read(defaults: preferences) == analysisFilters, "Legacy account restrictions are ignored in every usage scope")
        legacyFilters.save(scope: "overview", defaults: preferences)
        let storedLegacyFilters = try JSONDecoder().decode(DashboardFilterPreference.self, from: preferences.data(forKey: NativePanelKey.filters.rawValue)!)
        precondition(storedLegacyFilters == legacyFilters, "Reading legacy preferences does not overwrite them")
        precondition(legacyFilters.parameters(settings: Settings())["accountId"] == nil, "Usage queries never send an account restriction")
        let savedTodayFilters = try JSONDecoder().decode(DashboardFilterPreference.self, from: preferences.data(forKey: "dashboard.filters.v2.overview")!)
        precondition(savedTodayFilters == todayFilters, "Overview persistence drops hidden historical date, source and model restrictions")
        precondition(Format.subscription("ultra") == "Ultra")
        let legacyQuota = try JSONDecoder().decode(Quota.self, from: Data(#"{"sourceId":"s","accountId":"a","provider":"antigravity","name":"Custom","updatedAt":1,"origin":"live","windows":[]}"#.utf8))
        precondition(legacyQuota.identity == nil && legacyQuota.metadataError == nil)
        var queryQuota = legacyQuota
        queryQuota.isAvailable = false
        queryQuota.windows = [QuotaWindow(name: "5h", usedPercent: 100, windowMinutes: 300, resetsAt: nil)]
        precondition(queryQuota.queryFailure == nil, "An exhausted quota or balance is usage state, not a query failure")
        queryQuota.error = " \n "
        precondition(queryQuota.queryFailure == nil, "An empty error does not create a failure badge")
        queryQuota.error = " 连接超时\n请重试 "
        precondition(queryQuota.queryFailure == "连接超时\n请重试")
        queryQuota.error = nil
        queryQuota.metadataError = "订阅待更新"
        precondition(queryQuota.queryFailure == nil, "Metadata notes do not create a quota query failure")
        let identified = try JSONDecoder().decode(AccountDeviceStatus.self, from: Data(#"{"accountKey":"antigravity:a","sourceId":"s","machineId":"local","authenticated":true,"identityConfirmed":true,"current":true,"credential":true,"identity":{"key":"google:fixture","email":"account@example.test","subscription":"Google AI Pro","stale":false}}"#.utf8))
        precondition(identified.identitySummary == "正在使用 account@example.test · Google AI Pro")
        var mismatch = identified; mismatch.current = false
        precondition(mismatch.identitySummary?.contains("身份不一致") == true)

        let root = FileManager.default.temporaryDirectory.appendingPathComponent("aieyes-ui-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        var settings = Settings()
        settings.accounts = [AgentAccount(id: "fixture", name: "Fixture", provider: "deepseek", quotaEnabled: true)]
        settings.sources = [AgentSource(id: "fixture-source", name: "Fixture", provider: "deepseek", accountId: "fixture", path: "", enabled: false)]
        settings.sources[0].path = root.appendingPathComponent("fixture.key").path
        var dashboard = Dashboard()
        dashboard.modelOptions = ["alpha", "beta"]
        dashboard.generatedAt = 1_790_000_000; dashboard.summary.total = 123_456
        let encoder = JSONEncoder()
        try encoder.encode(settings).write(to: root.appendingPathComponent("settings.json"))
        try encoder.encode(dashboard).write(to: root.appendingPathComponent("dashboard.json"))
        let executable = root.appendingPathComponent("core.py")
        let script = #"""
#!/usr/bin/python3
import json,sys,os
root=os.environ['AIEYES_UI_FIXTURE']
for line in sys.stdin:
    req=json.loads(line); method=req['method']
    with open(root+'/calls.jsonl','a') as log: log.write(json.dumps(dict(req, fixtureOwner=os.environ.get('AIEYES_UI_REQUEST_OWNER','')))+'\n')
    response=dict(jsonrpc='2.0',id=req['id'])
    if method=='settings.get': response['result']=json.load(open(root+'/settings.json'))
    elif method in ('dashboard','dashboard.summary'):
        if os.path.exists(root+'/fail-panel-query') and (method=='dashboard.summary' or req.get('params',{}).get('days') == 1):
            response['error']=dict(message='模拟今日面板查询失败')
            print(json.dumps(response),flush=True)
            continue
        if os.path.exists(root+'/hold-dashboard'):
            import time
            open(root+'/dashboard-started','w').close()
            deadline=time.monotonic()+10
            while not os.path.exists(root+'/release-dashboard') and time.monotonic()<deadline: time.sleep(0.01)
        response['result']=json.load(open(root+'/dashboard.json'))
        if req.get('params',{}).get('model'): response['result']['summary']['total']=77
    elif method in ('sources.scan','sources.rescan'):
        if os.path.exists(root+'/stream-history'):
            import time
            revisions=json.load(open(root+'/runtime-revisions.json'))
            print(json.dumps(dict(method='runtime.changed',params=dict(revisions=revisions))),flush=True)
            open(root+'/history-announced','w').close()
            deadline=time.monotonic()+10
            while not os.path.exists(root+'/history-commit-marker') and time.monotonic()<deadline: time.sleep(.01)
            print(json.dumps(dict(method='operations.progress',params=dict(kind='runtime.changed',historyCommitted=True,revisions=revisions,requestId=req['id']))),flush=True)
            while not os.path.exists(root+'/release-history') and time.monotonic()<deadline: time.sleep(.01)
        rows=json.load(open(root+'/scan-result.json')) if os.path.exists(root+'/scan-result.json') else []
        response['result']=[r for r in rows if not req.get('params',{}).get('sourceId') or r['id']==req['params']['sourceId']]
    elif method=='settings.patch' and os.path.exists(root+'/fail-configuration'): response['error']=dict(message='模拟配置保存失败')
    elif method=='settings.patch' and os.path.exists(root+'/fail-theme'): response['error']=dict(message='模拟主题保存失败')
    elif method=='settings.patch' and req['params']['settings']['refreshSeconds'] < 5: response['error']=dict(message='刷新间隔无效')
    elif method.startswith('quotaEstimates.'):
        import time
        time.sleep(float(os.environ.get('AIEYES_UI_PROGRESS_DELAY', '0')))
        print(json.dumps(dict(jsonrpc='2.0',method='operations.progress',params=dict(stage='同步来源 · 测试来源'))),flush=True)
        release=root+'/release-'+method.replace('.', '-')
        deadline=time.monotonic()+10
        while not os.path.exists(release) and time.monotonic()<deadline: time.sleep(.01)
        assert os.path.exists(release), 'test did not acknowledge estimate progress'
        estimate=json.load(open(root+'/estimate.json'))
        dashboard=json.load(open(root+'/dashboard.json'))
        if method=='quotaEstimates.restart':
            estimate['status']='pending'
            response['error']=dict(message='模拟采样同步失败')
        else: response['result']=estimate
        dashboard['quotaEstimates']=[estimate]
        with open(root+'/dashboard.json','w') as stored: json.dump(dashboard,stored)
    elif method=='quotas.refresh': response['error']=dict(message='模拟限额连接失败')
    elif method=='accounts.status.get':
        import time
        open(root+'/account-status-started','w').close()
        deadline=time.monotonic()+10
        while os.path.exists(root+'/hold-account-status') and not os.path.exists(root+'/release-account-status') and time.monotonic()<deadline: time.sleep(.01)
        response['result']=json.load(open(root+'/account-status.json')) if os.path.exists(root+'/account-status.json') else []
    elif method=='accounts.status.refreshBatch': response['result']=[]
    elif method=='runtime.revisions': response['result']=json.load(open(root+'/runtime-revisions.json')) if os.path.exists(root+'/runtime-revisions.json') else ({'usage':1} if os.path.exists(root+'/enable-revisions') else {})
    elif method=='accounts.status.refresh': response['error']=dict(message='不应再次检查已确认的登录')
    elif method=='accounts.deployments.sync':
        if os.path.exists(root+'/hold-deployment-sync'):
            import time
            open(root+'/deployment-sync-started','w').close()
            deadline=time.monotonic()+10
            while not os.path.exists(root+'/release-deployment-sync') and time.monotonic()<deadline: time.sleep(.01)
        response['result']=dict(failedTasks=[])
    elif method=='prices.save': response['error']=dict(message='模拟价格保存失败')
    elif method=='prices.recalculate' and os.path.exists(root+'/fail-reprice'): response['error']=dict(message='模拟重算失败')
    elif method=='hosts.sample': response['error']=dict(message='模拟采样连接失败')
    elif method=='hosts.credentials.save':
        import time
        reference='ssh-fixture-'+str(time.time_ns())
        with open(root+'/'+reference,'x') as stored: stored.write(req['params']['password'])
        response['result']=dict(passwordRef=reference)
    elif method=='hosts.credentials.delete':
        os.remove(root+'/'+req['params']['passwordRef']); response['result']={}
    elif method=='network.test': response['result']=dict(testedAt=1790000000,mode='system',averageMs=73,status='ok',sites=[])
    elif method=='quotas.order.set': response['result']=req['params']['keys']
    elif method=='settings.patch':
        if os.path.exists(root+'/hold-save'):
            import time
            open(root+'/save-started','w').close()
            deadline=time.monotonic()+10
            while not os.path.exists(root+'/release-save') and time.monotonic()<deadline: time.sleep(.01)
        previous=json.load(open(root+'/settings.json'))
        req['params']['settings']['proxy']['url']=req['params']['settings']['proxy']['url'].strip()
        retained={h['id'] for h in req['params']['settings'].get('hosts',[])}
        removed={h['id']:h for h in previous.get('hosts',[]) if h['id'] not in retained}
        for source in req['params']['settings'].get('sources',[]):
            if source.get('hostId') in removed:
                source.update(machineBinding='unbound',enabled=False,lastMachineName=removed[source['hostId']]['name'])
        with open(root+'/settings.json','w') as config: json.dump(req['params']['settings'],config)
        response['result']=req['params']['settings']
    elif method in ['sources.scan','prices.list','hosts.sample']: response['result']=[]
    else: response['result']={}
    print(json.dumps(response),flush=True)
"""#
        try Data(script.utf8).write(to: executable)
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: executable.path)
        setenv("AIEYES_CORE_PATH", executable.path, 1)
        setenv("AIEYES_UI_FIXTURE", root.path, 1)
        setenv("AIEYES_DATA_DIR", root.path, 1)
        let model = AppModel(autostart: false)
        defer { model.stop() }
        await model.bootstrap()
        precondition(model.settings == settings && model.settingsDraft == settings && !model.settingsDirty)
        precondition(!model.chatgptWorkInstalled, "Older hello fixtures without installation metadata remain compatible")
        let workNotice = L("本机已安装 ChatGPT Work，会话与用量单独显示，账户和额度与 Codex 共用。")
        for (hello, expected) in [
            (#"{"chatgptWorkInstalled":true}"#, true),
            (#"{"chatgptWorkInstalled":false}"#, false),
            (#"{"chatgptWorkInstalled":true}"#, true),
            (#"{"chatgptWorkInstalled":null}"#, false),
            (#"{"chatgptWorkInstalled":true}"#, true),
            (#"{}"#, false)
        ] {
            let info = try JSONDecoder().decode(CoreInfo.self, from: Data(hello.utf8))
            try model.acceptCoreInfo(info)
            precondition(model.chatgptWorkInstalled == expected, "Runtime installation state must follow hello and clear when absent")
            let codexHeader = AccountsSettingsView(model: model, provider: "codex", editAccount: { _ in })
            precondition(codexHeader.chatgptWorkInstallationNotice == (expected ? workNotice : nil))
            for provider in [nil, "claude", "chatgpt-work"] as [String?] {
                precondition(AccountsSettingsView(model: model, provider: provider, editAccount: { _ in }).chatgptWorkInstallationNotice == nil, "The installation notice belongs only to the Codex settings header")
            }
            precondition(model.settings == settings && model.settingsDraft == settings && !model.settingsDirty, "Installation detection must not persist configuration or create accounts or sources")
            precondition(CoreContract.usageProviders.contains("chatgpt-work"))
            for scope in ["overview", "analysis"] {
                var workFilter = DashboardFilterPreference(provider: "chatgpt-work")
                workFilter.reconcile(settings: model.settings)
                precondition(workFilter.normalized(for: scope).provider == "chatgpt-work", "Work history remains selectable even when Work is not installed")
            }
        }
        var settingsOpens = 0
        model.showSettings = { settingsOpens += 1 }
        model.settingsAgent = "claude"; model.settingsTab = "prices"
        model.openSettings()
        precondition(model.settingsTab == "integrations" && model.settingsAgent == "claude")
        model.openSettings(.init(category: "sources", provider: "codex", section: "machines"))
        precondition(model.settingsTab == "integrations" && model.settingsAgent == "codex" && model.settingsSection == "machines")
        model.openSettings(.init(category: "hosts", hostID: "local"))
        precondition(model.settingsTab == "servers" && model.requestedHostID == "local" && !model.requestHostEditor)
        model.openSettings(.init(category: "servers", section: "add-host"))
        precondition(model.requestHostEditor && model.requestedHostID == nil)
        model.openSettings(.init(category: "general", section: "network"))
        precondition(model.generalPage == "network")
        model.openPricing()
        precondition(model.settingsTab == "prices" && settingsOpens == 6)
        model.openSettings()
        let previousProvider = model.provider
        model.provider = "claude"
        var managedQuota: Quota?
        model.showEstimate = { quota, _, _ in managedQuota = quota }
        await model.openEstimate(accountKey: "codex:missing-quota")
        precondition(managedQuota?.id == "codex:missing-quota" && managedQuota?.windows.isEmpty == true, "Sampling management remains available without a current quota snapshot")
        precondition(model.provider == "claude" && model.dashboard.summary.total == dashboard.summary.total, "Sampling management must preserve the overview filter and usage snapshot")
        model.provider = previousProvider; model.showEstimate = nil
        let legacyWindow = try JSONDecoder().decode(QuotaWindow.self, from: Data(#"{"id":"","name":"Claude · 7d","usedPercent":20,"windowMinutes":10080,"groupName":""}"#.utf8))
        precondition(legacyWindow.id == "Claude · 7d" && legacyWindow.groupLabel == "Claude")
        model.settingsDraft.refreshSeconds = 321
        try await model.saveQuotaOrder(["deepseek:fixture"])
        precondition(model.settingsDraft.refreshSeconds == 321 && model.settings.refreshSeconds == 300 && model.settingsDirty)
        model.discardSettingsDraft()
        precondition(model.quotaError == "模拟限额连接失败")
        precondition(model.quotaNextAttempt == nil, "Autostart-disabled models do not schedule background polls")
        func calls(_ method: String, owner: String? = nil) throws -> Int {
            try String(contentsOf: root.appendingPathComponent("calls.jsonl"), encoding: .utf8).split(separator: "\n").filter { line in
                guard let row = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any] else { return false }
                return row["method"] as? String == method && (owner == nil || row["fixtureOwner"] as? String == owner)
            }.count
        }
        let emptyAccountModel = AppModel(autostart: false)
        precondition(emptyAccountModel.settings.accounts.isEmpty)
        let discoveryChecks = try calls("accounts.status.refreshBatch")
        await emptyAccountModel.loadAccountStatuses(refresh: true, dueOnly: true)
        emptyAccountModel.stop()
        let refreshedDiscoveryChecks = try calls("accounts.status.refreshBatch")
        precondition(refreshedDiscoveryChecks > discoveryChecks, "An empty account list must still check for the first native login")
        let startupQueries = try calls("quotas.refresh")
        precondition(startupQueries == 1, "Bootstrap must attempt quotas without a manual click")
        model.tick()
        try await Task.sleep(nanoseconds: 80_000_000)
        let queriesAfterTick = try calls("quotas.refresh")
        precondition(queriesAfterTick == 1, "Failed quota reads must respect the retry deadline")
        let startupRescans = try calls("sources.rescan")
        precondition(startupRescans == 0, "Startup and scheduled refresh must not trigger full history replay")
        model.settingsDraft.refreshSeconds = 1
        precondition(model.settingsDirty && model.settings.refreshSeconds == 300)
        let rejected = await model.saveSettingsDraft()
        precondition(!rejected && model.settings.refreshSeconds == 300 && model.settingsDraft.refreshSeconds == 1)
        precondition(model.settingsMessage == "刷新间隔无效" && !model.settingsSaving)
        model.discardSettingsDraft()
        precondition(!model.settingsDirty)
        model.settingsDraft.refreshSeconds = 60
        let dashboardsBeforeSaving = try calls("dashboard")
        let quotaDeadlineBeforeSaving = model.quotaNextAttempt
        let accepted = await model.saveSettingsDraft()
        precondition(accepted && !model.settingsDirty && model.settings.refreshSeconds == 60)
        precondition(model.message != "刷新间隔无效", "Successful retry clears the previous save error")
        try await Task.sleep(nanoseconds: 30_000_000)
        let dashboardsAfterSaving = try calls("dashboard")
        precondition(dashboardsAfterSaving == dashboardsBeforeSaving && model.quotaNextAttempt == quotaDeadlineBeforeSaving, "Refresh interval saves must not reload history or reset quota polling")
        // Continuous General editing queues a later value and keeps unrelated drafts.
        model.settingsDraft.refreshSeconds = 321
        model.mappingModel = "unfinished mapping"
        try Data().write(to: root.appendingPathComponent("hold-save"))
        let savingGeneral = Task { await model.saveGeneralConfiguration() }
        while !FileManager.default.fileExists(atPath: root.appendingPathComponent("save-started").path) { try await Task.sleep(for: .milliseconds(10)) }
        precondition(model.settingsSaving)
        model.settingsDraft.refreshSeconds = 432
        model.settingsDraft.serverRefreshSeconds = 19
        let queuedGeneral = Task { await model.saveGeneralConfiguration() }
        try Data().write(to: root.appendingPathComponent("release-save"))
        await savingGeneral.value; await queuedGeneral.value
        precondition(model.settings.refreshSeconds == 432 && model.settings.serverRefreshSeconds == 19)
        precondition(model.settingsDraft.refreshSeconds == 432 && model.mappingModel == "unfinished mapping" && !model.settingsSaving)
        precondition(model.message != "已保存", "General saves use inline feedback")
        try FileManager.default.removeItem(at: root.appendingPathComponent("hold-save"))
        model.mappingModel = ""
        model.settingsDraft.refreshSeconds = 60; model.settingsDraft.serverRefreshSeconds = settings.serverRefreshSeconds
        await model.saveGeneralConfiguration()
        let beforeReverting = model.settings.refreshSeconds
        for flag in ["release-save", "save-started"] { try? FileManager.default.removeItem(at: root.appendingPathComponent(flag)) }
        try Data().write(to: root.appendingPathComponent("hold-save"))
        model.settingsDraft.refreshSeconds = beforeReverting + 1
        let saveBeforeReverting = Task { await model.saveGeneralConfiguration() }
        while !FileManager.default.fileExists(atPath: root.appendingPathComponent("save-started").path) { try await Task.sleep(for: .milliseconds(10)) }
        model.settingsDraft.refreshSeconds = beforeReverting
        let queuedReversal = Task { await model.saveGeneralConfiguration() }
        try Data().write(to: root.appendingPathComponent("release-save"))
        await saveBeforeReverting.value; await queuedReversal.value
        precondition(model.settings.refreshSeconds == beforeReverting && model.settingsDraft.refreshSeconds == beforeReverting, "Editing A to B and back to A during the save must persist the final A")
        try FileManager.default.removeItem(at: root.appendingPathComponent("hold-save"))
        model.settingsDraft.proxy.url = "  http://127.0.0.1:7890  "
        model.mappingModel = "mapping kept through normalization"
        await model.saveGeneralConfiguration()
        precondition(model.settingsDraft.proxy.url == "http://127.0.0.1:7890" && model.mappingModel == "mapping kept through normalization", "Normalized saves must complete without requeuing the submitted text")
        model.settingsDraft.proxy = settings.proxy; model.mappingModel = ""
        await model.saveGeneralConfiguration()
        await model.deploymentSyncTask?.value
        let synchronizationsBefore = try calls("accounts.deployments.sync")
        try Data().write(to: root.appendingPathComponent("hold-deployment-sync"))
        model.synchronizeAccountDeployments()
        let syncDeadline = ProcessInfo.processInfo.systemUptime + 5
        while !FileManager.default.fileExists(atPath: root.appendingPathComponent("deployment-sync-started").path) && ProcessInfo.processInfo.systemUptime < syncDeadline { try await Task.sleep(for: .milliseconds(10)) }
        precondition(FileManager.default.fileExists(atPath: root.appendingPathComponent("deployment-sync-started").path))
        model.settingsDraft.serverRefreshSeconds = 18
        await model.saveGeneralConfiguration()
        precondition(model.settings.serverRefreshSeconds == 18 && !model.settingsSaving && model.deploymentSyncTask != nil, "Saving must complete while deployment synchronization is still waiting for the remote machine")
        try Data().write(to: root.appendingPathComponent("release-deployment-sync"))
        await model.deploymentSyncTask?.value
        let synchronizationsAfter = try calls("accounts.deployments.sync")
        precondition(synchronizationsAfter == synchronizationsBefore + 2, "A configuration change during synchronization must schedule one more pass")
        try FileManager.default.removeItem(at: root.appendingPathComponent("hold-deployment-sync"))
        model.settingsDraft.serverRefreshSeconds = settings.serverRefreshSeconds
        await model.saveGeneralConfiguration()
        let dashboardReadsBeforeReload = try calls("dashboard")
        await model.reload()
        let dashboardReadsAfterReload = try calls("dashboard")
        precondition(dashboardReadsAfterReload == dashboardReadsBeforeReload + 1, "Identical visible scopes reuse one full dashboard query")
        let menuReads = try calls("dashboard.summary"); precondition(menuReads > 0, "Menu summaries use an independent lightweight request")
        let queriesBeforeEnabling = try calls("quotas.refresh")
        model.settings.accounts[0].quotaEnabled = false
        model.settingsDraft = model.settings
        model.settingsDraft.accounts[0].quotaEnabled = true
        let enabled = await model.saveSettingsDraft()
        precondition(enabled)
        try await Task.sleep(nanoseconds: 80_000_000)
        let queriesAfterEnabling = try calls("quotas.refresh")
        precondition(queriesAfterEnabling == queriesBeforeEnabling + 1, "Enabling quota queries must trigger an immediate first read")
        try Data().write(to: root.appendingPathComponent("hold-dashboard"))
        model.settingsDraft.sources[0].name = "Renamed fixture"
        let saveStarted = Date()
        let backgroundSaved = await model.saveSettingsDraft()
        precondition(backgroundSaved && !model.settingsSaving && Date().timeIntervalSince(saveStarted) < 2, "Save feedback must not await a slow dashboard")
        for _ in 0..<100 {
            if FileManager.default.fileExists(atPath: root.appendingPathComponent("dashboard-started").path) { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        precondition(FileManager.default.fileExists(atPath: root.appendingPathComponent("dashboard-started").path), "Source configuration changes must still refresh the dashboard in the background")
        try Data().write(to: root.appendingPathComponent("release-dashboard"))
        await model.reload()
        try FileManager.default.removeItem(at: root.appendingPathComponent("hold-dashboard"))
        model.setWindowVisible(true, window: "detail")
        model.setServerVisible(true, window: "detail")
        model.setWindowVisible(true, window: "panel")
        model.setServerVisible(false, window: "panel")
        precondition(model.serverTabVisible, "Agent panel must not disable a visible server detail")
        model.setWindowVisible(false, window: "detail")
        precondition(!model.serverTabVisible)
        model.setServerVisible(true, window: "panel")
        precondition(model.serverTabVisible)
        model.setWindowVisible(false, window: "panel")
        precondition(!model.serverTabVisible && !model.panelVisible)
        model.selectedModel = "alpha"
        await model.reload()
        precondition(model.dashboard.modelOptions == ["alpha", "beta"])
        var old = try JSONSerialization.jsonObject(with: encoder.encode(dashboard)) as! [String: Any]
        old.removeValue(forKey: "modelOptions")
        let decoded = try JSONDecoder().decode(Dashboard.self, from: JSONSerialization.data(withJSONObject: old))
        precondition(decoded.modelOptions == nil, "Older cores must still decode")
        // Exercise the same transaction used by HostEditor, including credential rollback.
        let beforeHostEdit = model.settings
        var host = Host(id: "fixture-host", name: "Fixture", target: "example.invalid")
        host.authMode = "password"; host.username = "fixture-user"
        let failureMarker = root.appendingPathComponent("fail-configuration")
        try Data().write(to: failureMarker)
        for password in ["fixture-password", "replacement-fixture-password"] {
            do {
                try await model.saveHostConfiguration(host, password: password, base: beforeHostEdit)
                preconditionFailure("A rejected configuration must fail the editor save")
            } catch { precondition(error.localizedDescription.contains("模拟配置保存失败")) }
            precondition(model.settings == beforeHostEdit && model.settingsDraft == beforeHostEdit)
            let leftovers = try FileManager.default.contentsOfDirectory(atPath: root.path).filter { $0.hasPrefix("ssh-fixture-") }
            precondition(leftovers.isEmpty, "A failed save must not leave a credential behind")
        }
        let failedSaves = try calls("hosts.credentials.save"), failedDeletes = try calls("hosts.credentials.delete")
        precondition(failedSaves == 2 && failedDeletes == 2)
        try FileManager.default.removeItem(at: failureMarker)
        try await model.saveHostConfiguration(host, password: "replacement-fixture-password", base: beforeHostEdit)
        let storedHost = try JSONDecoder().decode(Settings.self, from: Data(contentsOf: root.appendingPathComponent("settings.json"))).hosts[0]
        precondition(storedHost.passwordRef != nil && storedHost.authMode == "password")
        let encodedHost = String(data: try encoder.encode(storedHost), encoding: .utf8)!
        precondition(!encodedHost.contains("replacement-fixture-password"))
        let storedPassword = try String(contentsOf: root.appendingPathComponent(storedHost.passwordRef!), encoding: .utf8)
        precondition(storedPassword == "replacement-fixture-password")
        host = storedHost; host.authMode = "ssh"
        try await model.saveHostConfiguration(host, password: "ignored password input", base: model.settings)
        let savesAfterSSH = try calls("hosts.credentials.save")
        precondition(savesAfterSSH == 3 && model.settings.hosts[0].passwordRef == storedHost.passwordRef, "Switching to key login ignores the hidden password field")
        await model.testNetwork()
        precondition(model.networkTest?.label == "系统代理 · 延迟 73 ms")
        model.settingsDraft.proxy.mode = "direct"
        let proxyCommitted = await model.saveSettingsDraft()
        precondition(proxyCommitted && model.networkTest == nil)
        let previousSample = MetricSample(timestamp: Date().timeIntervalSince1970 - 5, uptime: 10, load: [0], errors: [:])
        model.hosts = [HostResult(id: "fixture-host", name: "Fixture", sample: previousSample, error: nil)]
        await model.sampleHosts()
        let failedHost = model.hosts.first { $0.id == "fixture-host" }
        precondition(failedHost?.error == "模拟采样连接失败" && failedHost?.sample?.timestamp == previousSample.timestamp)
        let samplesBeforeTick = try calls("hosts.sample")
        model.tick()
        try await Task.sleep(nanoseconds: 80_000_000)
        let samplesAfterTick = try calls("hosts.sample")
        precondition(samplesBeforeTick >= 1 && samplesAfterTick == samplesBeforeTick, "RPC failures must not retry on every 0.5s tick: \(samplesBeforeTick) -> \(samplesAfterTick)")
        let priceSaved = await model.savePrice(ModelPrice(id: "fixture/price", name: "Fixture"))
        precondition(!priceSaved && model.message == "模拟价格保存失败")
        let estimate = QuotaEstimate(id: "sample", accountKey: "codex:fixture", windowId: "seven_day", windowName: "7d", sourceIds: [], sourceNames: [], status: "active", reason: "", startedAt: 1, checkpointAt: 2, endedAt: nil, consumedPercent: 1, cost: 1, totalTokens: 100, pricedTokens: 100, weeklyValue: nil, calculationNote: "测试采样")
        try encoder.encode(estimate).write(to: root.appendingPathComponent("estimate.json"))
        model.setWindowVisible(true, window: "panel")
        var excluded = estimate; excluded.rollingExcludedReason = "缺少账户联合证据"; excluded.fiveHourValue = 999
        precondition(EstimatePresentation.canonical([excluded]).isEmpty, "Retained unverified values never become live fallbacks")
        let sampling = Task { await model.performEstimate("start", accountKey: estimate.accountKey, params: ["accountKey":estimate.accountKey]) }
        try await waitFor("start progress") { model.estimateStages[estimate.accountKey] == "同步来源 · 测试来源" }
        precondition(model.estimateBusy.contains(estimate.accountKey))
        precondition(model.estimateStages[estimate.accountKey] == "同步来源 · 测试来源")
        let duplicate = await model.performEstimate("start", accountKey: estimate.accountKey, params: [:])
        precondition(!duplicate)
        model.setWindowVisible(false, window: "panel")
        try Data().write(to: root.appendingPathComponent("release-quotaEstimates-start"))
        let started = await sampling.value
        precondition(started && model.estimateBusy.isEmpty && !model.isPinned)
        precondition(model.runningEstimates.count == 1 && model.samplingSummary.contains("额度估值正在积累样本"))
        model.selectedAccount = "deepseek:fixture"
        precondition(model.runningEstimates.count == 1, "Menu sampling badge must not depend on usage filters")
        let restarting = Task { await model.performEstimate("restart", accountKey: estimate.accountKey, params: ["id": estimate.id]) }
        try await waitFor("restart progress") { model.estimateStages[estimate.accountKey] == "同步来源 · 测试来源" }
        precondition(model.estimateStages[estimate.accountKey] == "同步来源 · 测试来源", "Actions addressed by estimate ID must route progress to the record's account")
        try Data().write(to: root.appendingPathComponent("release-quotaEstimates-restart"))
        let failedRestart = await restarting.value
        precondition(!failedRestart && model.samplingNeedsAttention && model.estimateErrors[estimate.accountKey] == "模拟采样同步失败")
        precondition(!model.panelVisible && model.estimateBusy.isEmpty)
        // Menu data is unfiltered and always today, even for an empty filtered view.
        model.settings.menuMetric = "tokens"; model.settingsDraft.menuMetric = "tokens"; model.selectedModel = "alpha"; model.range = 30
        await model.reload()
        precondition(model.dashboard.summary.total == 77 && model.menuDashboard.summary.total == 123_456)
        precondition(model.menuText == Format.compact(123_456))
        // The text-only menu metric must support the same quotas as the ring.
        let menuSettingsBefore = model.settings
        let menuFixtureBefore = try Data(contentsOf: root.appendingPathComponent("dashboard.json"))
        var menuFixture = try JSONDecoder().decode(Dashboard.self, from: menuFixtureBefore)
        model.settings.menuMetric = "quota"
        model.settings.menuQuotaRing = MenuQuotaRing(enabled: false)
        func checkMenuQuota(_ quotas: [Quota], _ expected: String) async throws {
            menuFixture.quotas = quotas
            try encoder.encode(menuFixture).write(to: root.appendingPathComponent("dashboard.json"), options: .atomic)
            await model.reload()
            precondition(model.menuText == expected, "Menu quota: expected \(expected), got \(model.menuText)")
            let status = MenuStatusStore(model: model).snapshot
            precondition(status.text == expected && status.ring == nil, "Quota text works with its ring disabled")
        }
        var menuQuota = try JSONDecoder().decode(Quota.self, from: Data(#"{"provider":"qoder-cn","sourceId":"fixture","updatedAt":1,"origin":"fixture","accountId":"credits","name":"Credits","windows":[]}"#.utf8))
        for provider in ["qoder", "qoder-cn", "kiro"] {
            menuQuota.provider = provider
            menuQuota.meters = [QuotaMeter(id: "addOnQuota", label: "Addon", used: 0, total: 2100, remaining: 2100, unit: "credits")]
            if provider != "kiro" {
                menuQuota.meters?.insert(QuotaMeter(id: "userQuota", label: "Plan", used: 0, total: 0, remaining: 0, unit: "credits"), at: 0)
            }
            let creditIndex = menuQuota.meters!.count - 1
            try await checkMenuQuota([menuQuota], "100%")
            menuQuota.meters?[creditIndex].used = 525
            menuQuota.meters?[creditIndex].remaining = 1575
            try await checkMenuQuota([menuQuota], "75%")
            menuQuota.meters?[creditIndex].used = 2100
            menuQuota.meters?[creditIndex].remaining = 0
            try await checkMenuQuota([menuQuota], "0%")
        }
        menuQuota.meters = [QuotaMeter(id: "balance", label: "Credits", used: 0, usedKnown: false, remaining: 12.5, unit: "credits")]
        try await checkMenuQuota([menuQuota], "12.50")
        menuQuota.provider = "codex"; menuQuota.meters = []
        menuQuota.windows = [QuotaWindow(name: "5h", usedPercent: 25, windowMinutes: 300, resetsAt: nil)]
        try await checkMenuQuota([menuQuota], "75%")
        var freeMenuQuota = menuQuota; freeMenuQuota.accountId = "free"; freeMenuQuota.freePlan = true; freeMenuQuota.windows[0].usedPercent = 90
        model.settings.hideFreeQuotaCards = true
        try await checkMenuQuota([freeMenuQuota, menuQuota], "75%")
        model.settings.hideFreeQuotaCards = false
        try await checkMenuQuota([freeMenuQuota, menuQuota], "10%")
        menuQuota.windows = []
        try await checkMenuQuota([menuQuota, freeMenuQuota], "")
        try await checkMenuQuota([], "")
        try menuFixtureBefore.write(to: root.appendingPathComponent("dashboard.json"), options: .atomic)
        model.settings = menuSettingsBefore
        await model.reload()
        print("Native menu quota text: Credits, exhausted/unknown totals, windows, hidden free accounts and empty data passed")
        precondition(model.dataTime == 0 && !model.statusText.contains(Format.time(dashboard.generatedAt)), "A query timestamp must not be presented as a record sync")
        let priorTime = model.dataTime
        let failures = Data(#"[{"id":"first","error":"first failed"},{"id":"second","error":"second failed"}]"#.utf8)
        try failures.write(to: root.appendingPathComponent("scan-result.json"))
        await model.scan()
        precondition(model.actionFailures.filter { $0.action == "scan" }.count == 2)
        model.dismissFailure(model.actionFailures.first { $0.action == "scan" }!)
        precondition(model.actionFailures.filter { $0.action == "scan" && !$0.dismissed }.count == 1)
        await model.reload()
        precondition(model.actionFailures.filter { $0.action == "scan" && !$0.dismissed }.count == 1, "Reloading the same result does not restore a closed error")
        await model.scan()
        precondition(model.actionFailures.filter { $0.action == "scan" && !$0.dismissed }.count == 2, "A new failed sync may show the same error again")
        precondition(model.refreshStates["scan"]?.busy == false && model.refreshStates["scan"]?.error != nil)
        precondition(model.dataTime == priorTime, "Failure must not replace the data timestamp with completion time")
        try Data("[]".utf8).write(to: root.appendingPathComponent("scan-result.json"))
        await model.retry(model.actionFailures.first { $0.itemID == "first" }!)
        precondition(model.actionFailures.filter { $0.action == "scan" }.map(\.itemID) == ["second"], "Targeted retry must preserve other failed sources")
        await model.scan()
        precondition(!model.actionFailures.contains { $0.action == "scan" } && model.refreshStates["scan"]?.succeededAt != nil)
        try Data(#"[{"id":"fork","partial":true,"issues":[{"code":"missingHistoryBase","message":"父历史缺失"}]}]"#.utf8).write(to: root.appendingPathComponent("scan-result.json"))
        await model.scan()
        precondition(!model.actionFailures.contains { $0.action == "scan" }, "Legacy fork diagnostics never become refresh failures")
        try failures.write(to: root.appendingPathComponent("scan-result.json"))
        await model.rescan()
        precondition(model.rescanFailed && model.rescanMessage?.contains("first failed") == true && !model.rescanning)
        precondition(model.actionFailures.filter { $0.action == "rescan" }.count == 2)
        try Data("[]".utf8).write(to: root.appendingPathComponent("scan-result.json"))
        await model.retry(model.actionFailures.first { $0.action == "rescan" && $0.itemID == "first" }!)
        precondition(model.actionFailures.filter { $0.action == "rescan" }.map(\.itemID) == ["second"])
        await model.rescan()
        precondition(!model.rescanFailed && model.rescanMessage == "没有可重扫的已启用数据源。" && !model.rescanning)
        precondition(!model.actionFailures.contains { $0.action == "rescan" })
        let requests = try String(contentsOf: root.appendingPathComponent("calls.jsonl"), encoding: .utf8).split(separator: "\n").compactMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any] }
        precondition(requests.contains { $0["method"] as? String == "sources.scan" && ($0["params"] as? [String: Any])?["sourceId"] as? String == "first" })
        precondition(requests.contains { $0["method"] as? String == "sources.rescan" && ($0["params"] as? [String: Any])?["sourceId"] as? String == "first" }, "Manual retry must also replay the failed source in full")
        let originalConfiguration = model.settings
        var linkedConfiguration = model.settings
        linkedConfiguration.hosts = [Host(id: "linked-host", name: "Linked", target: "example.invalid")]
        linkedConfiguration.sources[0].hostId = "linked-host"; linkedConfiguration.sources[0].enabled = true
        linkedConfiguration.accounts[0].quotaSourceId = linkedConfiguration.sources[0].id
        linkedConfiguration.agents = [AgentConfiguration(provider: "deepseek", enabled: true, machineIds: ["local", "linked-host"])]
        try await model.persistConfiguration(linkedConfiguration)
        let removal = model.removalRequest("host", id: "linked-host")!
        precondition(removal.affected == [model.settings.sources[0].name] && model.settings == linkedConfiguration && model.settingsDraft == linkedConfiguration, "Preparing or cancelling confirmation must not mutate configuration")
        try Data().write(to: failureMarker)
        await model.removeConfiguration(removal)
        precondition(model.settings == linkedConfiguration && model.settingsDraft == linkedConfiguration, "Failed removal must preserve the committed host and its connections")
        try FileManager.default.removeItem(at: failureMarker)
        await model.removeConfiguration(removal)
        precondition(model.settings.hosts.isEmpty && model.settings.sources[0].hostId == "linked-host" && model.settings.sources[0].unbound && !model.settings.sources[0].enabled)
        precondition(model.settings.agents?.first?.machineIds == ["local"])
        let persistedRemoval = try JSONDecoder().decode(Settings.self, from: Data(contentsOf: root.appendingPathComponent("settings.json")))
        precondition(persistedRemoval == model.settings && model.settingsDraft == model.settings, "Confirmed removal persists immediately")
        try await model.persistConfiguration(originalConfiguration)
        precondition(!model.settingsDirty)
        // A secondary dashboard failure must preserve all previous applied snapshots.
        let previousTotal = model.dashboard.summary.total, previousPanel = model.panelDashboard.summary.total, previousScope = model.appliedScope
        model.selectedModel = "all"; model.range = 90
        try Data().write(to: root.appendingPathComponent("fail-panel-query"))
        let failedPanel = await model.reload()
        precondition(!failedPanel && !model.dashboardPending && model.dashboardError == "模拟今日面板查询失败")
        precondition(model.dashboard.summary.total == previousTotal && model.panelDashboard.summary.total == previousPanel && model.appliedScope == previousScope)
        try FileManager.default.removeItem(at: root.appendingPathComponent("fail-panel-query"))
        await model.reload()
        precondition(model.dashboard.summary.total == 123_456 && model.panelDashboard.summary.total == 123_456 && model.dashboardError == nil)
        // Pending mapping input participates in save/reprice and survives failure.
        model.mappingModel = "half"
        let pending = ModelPrice(id: "fixture/price", name: "Pending")
        model.priceCatalog.stage(pending, key: pending.id)
        let priceWrites = try calls("prices.save")
        let savesBeforeHalf = try calls("settings.patch")
        await model.saveAndReprice()
        let priceWritesAfterHalf = try calls("prices.save")
        precondition(priceWritesAfterHalf == priceWrites && model.priceCatalog.staged[pending.id] == pending)
        model.priceCatalog.discardStaged()
        let savesAfterHalf = try calls("settings.patch")
        precondition(savesBeforeHalf == savesAfterHalf && model.mappingModel == "half" && model.settingsDirty)
        model.mappingModel = "audit-alias"; model.mappingID = "provider/model"
        try Data().write(to: root.appendingPathComponent("fail-reprice"))
        await model.saveAndReprice()
        precondition(model.settings.modelMappings["audit-alias"] == "provider/model" && model.mappingModel == "audit-alias" && model.mappingID == "provider/model")
        precondition(model.repricePending && model.settingsMessage?.contains("重算失败") == true)
        try FileManager.default.removeItem(at: root.appendingPathComponent("fail-reprice"))
        await model.saveAndReprice()
        precondition(!model.repricePending && model.mappingModel.isEmpty && model.mappingID.isEmpty && !model.settingsDirty)
        model.settingsDraft.refreshSeconds = 321
        await model.setTheme("dark")
        precondition(model.settings.appearance?.theme == "dark" && model.settingsDraft.appearance?.theme == "dark")
        precondition(model.settingsDraft.refreshSeconds == 321 && model.settings.refreshSeconds != 321)
        let savedTheme = model.settings.appearance
        try Data().write(to: root.appendingPathComponent("fail-theme"))
        await model.setTheme("light")
        precondition(model.settings.appearance == savedTheme && model.settingsDraft.appearance == savedTheme && !model.settingsSaving)
        try FileManager.default.removeItem(at: root.appendingPathComponent("fail-theme"))
        await model.setTheme("light")
        precondition(model.settings.appearance?.theme == "light" && model.settingsDraft.refreshSeconds == 321)
        for flag in ["release-save", "save-started"] { try? FileManager.default.removeItem(at: root.appendingPathComponent(flag)) }
        try Data().write(to: root.appendingPathComponent("hold-save"))
        let delayedTheme = Task { await model.setTheme("dark") }
        while !FileManager.default.fileExists(atPath: root.appendingPathComponent("save-started").path) { try await Task.sleep(for: .milliseconds(10)) }
        var newerAppearance = model.settingsDraft.appearance ?? AppearanceSettings(); newerAppearance.theme = "system"
        model.settingsDraft.appearance = newerAppearance
        try Data().write(to: root.appendingPathComponent("release-save"))
        await delayedTheme.value
        precondition(model.settings.appearance?.theme == "dark" && model.settingsDraft.appearance?.theme == "system" && model.settingsDraft.refreshSeconds == 321, "Quick theme save must preserve a newer theme edit and unrelated drafts")
        try FileManager.default.removeItem(at: root.appendingPathComponent("hold-save"))
        let agyModel = AppModel(autostart: false)
        defer { agyModel.stop() }
        var agySettings = Settings()
        agySettings.accounts = [AgentAccount(id: "a", name: "Custom", provider: "antigravity", quotaEnabled: true)]
        agySettings.sources = [AgentSource(id: "s", name: "Local", provider: "antigravity", accountId: "a", path: "fixture", enabled: true)]
        agyModel.settings = agySettings; agyModel.settingsDraft = agySettings
        agyModel.settingsDraft.refreshSeconds = 321
        var bound = agySettings; bound.accounts[0].identityKey = identified.identity?.key
        try encoder.encode(bound).write(to: root.appendingPathComponent("settings.json"))
        let staleAccountStatus = #"[{"accountKey":"antigravity:a","sourceId":"s","machineId":"local","current":null,"credential":null}]"#
        try Data(staleAccountStatus.utf8).write(to: root.appendingPathComponent("account-status.json"))
        try Data().write(to: root.appendingPathComponent("hold-account-status"))
        try? FileManager.default.removeItem(at: root.appendingPathComponent("account-status-started"))
        let oldRead = Task { await agyModel.loadAccountStatuses() }
        while !FileManager.default.fileExists(atPath: root.appendingPathComponent("account-status-started").path) { try await Task.sleep(for: .milliseconds(10)) }
        let acceptedAt = Date()
        try await agyModel.refreshAntigravityAccount(sourceID: "s", status: identified)
        precondition(Date().timeIntervalSince(acceptedAt) < 0.5, "Login acceptance must not wait for quota queries")
        precondition(agyModel.accountStatuses[0].identitySummary == identified.identitySummary)
        try Data().write(to: root.appendingPathComponent("release-account-status"))
        await oldRead.value
        precondition(agyModel.accountStatuses[0].current == true, "An older pending read must not replace the login")
        if let followUp = agyModel.antigravityRefreshTasks["s"] { await followUp.value }
        precondition(agyModel.antigravityRefreshTasks.isEmpty)
        precondition(agyModel.quotaError == "模拟限额连接失败")
        precondition(agyModel.accountStatuses[0].identity?.email == "account@example.test")
        precondition(agyModel.settings.accounts[0].identityKey == "google:fixture" && agyModel.settings.accounts[0].name == "Custom")
        precondition(agyModel.settingsDraft.refreshSeconds == 321, "Identity refresh must preserve unsaved input")
        let login = try JSONDecoder().decode(AntigravityLoginState.self, from: Data(#"{"id":"session","phase":"authenticated","message":"登录有效","authenticated":true,"identityConfirmed":true,"workspaceConfirmationRequired":false,"accountStatus":{"accountKey":"antigravity:a","sourceId":"s","machineId":"local","current":true,"credential":true}}"#.utf8))
        precondition(login.accountStatus?.current == true && login.workspaceConfirmationRequired == false)
        var historySettings = Settings()
        let historical = AgentAccount(id: "history", name: "旧账户历史", provider: "codex", quotaEnabled: false)
        historySettings.deletedAccounts = [historical]
        precondition(historySettings.filterAccounts.isEmpty)
        historySettings.historyShowDeletedAccounts = true
        precondition(historySettings.filterAccounts.map(\.key) == ["codex:history"])
        precondition(historySettings.accountFilterName(historical) == "旧账户历史（已删除）")
        model.settings = historySettings; model.settingsDraft = historySettings
        model.provider = "all"; model.selectedAccount = "codex:history"; model.selectedSource = "all"; model.selectedModel = "all"
        await model.reload()
        let lastHistoryCall = try String(contentsOf: root.appendingPathComponent("calls.jsonl"), encoding: .utf8).split(separator: "\n").compactMap {
            try JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any]
        }.last { $0["method"] as? String == "dashboard" }
        let historyParams = lastHistoryCall?["params"] as? [String: Any]
        precondition(lastHistoryCall != nil && historyParams?["accountId"] == nil && historyParams?["provider"] == nil, "Legacy account choices cannot restrict Agent usage")
        precondition(!model.appliedScope.contains("账户") && model.selectedAccount == "all")
        model.settingsDraft.historyShowDeletedAccounts = false
        let historyHidden = await model.saveSettingsDraft()
        precondition(historyHidden && model.selectedAccount == "all" && model.settings.filterAccounts.isEmpty)
        let workspace = AppModel(autostart: false)
        defer { workspace.stop() }
        workspace.settings = settings; workspace.settingsDraft = settings
        workspace.range = 30; workspace.dateRange = DashboardDateRange(kind: "custom", start: "2026-09-01", end: "2026-09-30")
        let originalAnalysis = workspace.analysisFilters
        workspace.updateFilters(DashboardFilterPreference(provider: "deepseek", account: "deepseek:fixture"), scope: "panel", resetDependents: false)
        workspace.updateFilters(DashboardFilterPreference(provider: "claude", days: 7), scope: "overview")
        precondition(workspace.analysisFilters == originalAnalysis && workspace.panelFilters.account == "all" && workspace.panelFilters.provider == "deepseek", "Agent filters stay local and account restrictions are discarded")
        var destination: String?
        workspace.showDetailPage = { destination = $0 }
        workspace.openAnalysis(from: "panel")
        precondition(destination == "analysis" && workspace.analysisFilters.account == "all" && workspace.analysisFilters.provider == "deepseek")
        precondition(workspace.analysisFilters.days == 30 && workspace.analysisFilters.dateRange == originalAnalysis.dateRange, "An explicit analysis jump carries identity and preserves analysis dates")
        precondition(workspace.overviewFilters.provider == "claude" && workspace.overviewFilters.days == 1)
        workspace.mergeConfiguration(Settings())
        precondition(workspace.panelFilters.account == "all" && workspace.analysisFilters.account == "all", "Removed accounts are reconciled in every scope")
        precondition(workspace.overviewFilters.days == 1 && workspace.analysisFilters.dateRange == originalAnalysis.dateRange)
        print("Workspace filter migration, independent scopes, analysis context and removal reconciliation passed")
        print("Deleted account history remains available while usage queries and labels ignore legacy account restrictions")
        // Calendar changes invalidate relative-date snapshots even without new usage revisions.
        // Earlier models have background revision readers. Stop them before
        // counting requests, and expose only usage so this case does not also
        // initiate an unrelated settings refresh from the shared fixture.
        model.stop(); agyModel.stop(); workspace.stop()
        try Data().write(to:root.appendingPathComponent("enable-revisions"))
        let cacheOwner = UUID().uuidString
        setenv("AIEYES_UI_REQUEST_OWNER", cacheOwner, 1)
        defer { unsetenv("AIEYES_UI_REQUEST_OWNER") }
        let calendarCache = AppModel(autostart:false)
        var calendarDate = Date(timeIntervalSince1970:1767225600)
        calendarCache.dashboardCacheNow = { calendarDate }
        let firstReads = try calls("dashboard", owner: cacheOwner)
        await calendarCache.reload()
        // The first revision response schedules a refresh after 120 ms. A slow
        // fixture process can make that refresh supersede the initial request.
        // Settle revision discovery before measuring cache reuse and expiry.
        try await Task.sleep(for: .milliseconds(250))
        await calendarCache.reload()
        let loadedReads = try calls("dashboard", owner: cacheOwner);precondition(loadedReads > firstReads, "Cold cache must read a full snapshot")
        await calendarCache.reload()
        let reusedReads = try calls("dashboard", owner: cacheOwner);precondition(reusedReads == loadedReads,"Identical revisions and day reuse the full snapshot")
        calendarDate = calendarDate.addingTimeInterval(86400)
        await calendarCache.reload()
        let nextDayReads = try calls("dashboard", owner: cacheOwner);precondition(nextDayReads == reusedReads+1,"Midnight must invalidate cached relative ranges")
        calendarCache.stop();try FileManager.default.removeItem(at:root.appendingPathComponent("enable-revisions"))
        print("Relative dashboard caches refresh on calendar-day changes without data writes")
        // A generic watcher notification may precede the same revision's committed
        // marker. Only the latter allows a refresh while the history RPC is busy.
        try Data(#"{"usage":1}"#.utf8).write(to:root.appendingPathComponent("runtime-revisions.json"))
        dashboard.summary.total = 321
        try encoder.encode(dashboard).write(to:root.appendingPathComponent("dashboard.json"))
        let progressiveHistory = AppModel(autostart:false)
        defer { progressiveHistory.stop() }
        await progressiveHistory.bootstrap()
        try await Task.sleep(for: .milliseconds(250))
        await progressiveHistory.reload()
        precondition(progressiveHistory.dashboard.summary.total == 321)
        dashboard.summary.total = 654
        try encoder.encode(dashboard).write(to:root.appendingPathComponent("dashboard.json"),options:.atomic)
        try Data(#"{"usage":2}"#.utf8).write(to:root.appendingPathComponent("runtime-revisions.json"),options:.atomic)
        try Data().write(to:root.appendingPathComponent("stream-history"))
        let historyScan = Task { await progressiveHistory.scan() }
        try await waitFor("history revision announcement") { FileManager.default.fileExists(atPath:root.appendingPathComponent("history-announced").path) }
        try await Task.sleep(for: .milliseconds(250))
        let waitedForCommit = progressiveHistory.busy && progressiveHistory.dashboard.summary.total == 321
        try Data().write(to:root.appendingPathComponent("history-commit-marker"))
        let historyDeadline = ProcessInfo.processInfo.systemUptime + 2
        while progressiveHistory.dashboard.summary.total != 654 && ProcessInfo.processInfo.systemUptime < historyDeadline {
            try await Task.sleep(for: .milliseconds(10))
        }
        let refreshedWhileBusy = progressiveHistory.busy && progressiveHistory.refreshStates["scan"]?.busy == true && progressiveHistory.dashboard.summary.total == 654
        try Data().write(to:root.appendingPathComponent("release-history"))
        await historyScan.value; progressiveHistory.stop()
        precondition(waitedForCommit && refreshedWhileBusy, "A committed history marker must refresh during the unfinished scan even if its revision was already observed")
        print("Committed history refreshes before the scan finishes, including revision notifications arriving before the commit marker")
        print("Antigravity login accepts committed identity immediately, rejects older status reads, retains identity after quota failure, and preserves drafts")
        print("Theme quick toggle saves globally, preserves unrelated drafts and retains theme after failure")
        print("Atomic filtered/today snapshots and mapping save/reprice failure recovery passed")
        print("Unfiltered menu metric, data-time semantics, per-source retry, and immediate host removal checks passed")
        print("macOS draft rollback/commit, automatic quota retry, per-window visibility, model-options compatibility, host credential transaction rollback/retry, sampling failure throttling, and price failure checks passed")
    }
}
