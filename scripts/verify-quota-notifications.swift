// Real notification service and EngineClient, with an isolated RPC fixture and fake OS transport.
// No system permission requests or notifications are sent.
import Foundation
import UserNotifications
@testable import Aieyes

@MainActor private final class NotificationCenterFixture: QuotaNotificationCenter {
    weak var delegate: UNUserNotificationCenterDelegate?
    var authorization: UNAuthorizationStatus = .denied
    var failAdd = false
    var rejectedIDs: Set<String> = []
    var permissionReads = 0
    var attempts: [String] = []
    var delivered: [String] = []
    func authorizationStatus() async -> UNAuthorizationStatus { permissionReads += 1; return authorization }
    func requestAuthorization(options: UNAuthorizationOptions) async throws -> Bool { authorization == .authorized }
    func add(_ request: UNNotificationRequest) async throws {
        attempts.append(request.identifier)
        if failAdd || rejectedIDs.contains(request.identifier) { throw NSError(domain: "NotificationFixture", code: 1, userInfo: [NSLocalizedDescriptionKey:"Fixture delivery failed"]) }
        delivered.append(request.identifier)
    }
}

@main struct VerifyQuotaNotifications {
    @MainActor static func waitFor(_ condition: () -> Bool) async throws {
        let deadline = ProcessInfo.processInfo.systemUptime + 5
        while !condition() && ProcessInfo.processInfo.systemUptime < deadline { try await Task.sleep(for: .milliseconds(10)) }
        precondition(condition(), "Notification fixture did not finish within five seconds")
    }
    @MainActor static func main() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("aieyes-quota-notifications-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let script = directory.appendingPathComponent("core.py")
        let program = """
        #!/usr/bin/env python3
        import json,sys
        from pathlib import Path
        state=Path(__file__).with_name('state.json')
        for line in sys.stdin:
            request=json.loads(line)
            current=json.loads(state.read_text())
            method=request['method']
            if method=='runtime.revisions':
                result={'settings':current['settings'],'notifications':current['notifications']}
            elif method=='settings.get':
                result={'version':12,'sources':[{'id':'fixture','provider':'codex','accountId':'fixture','name':'Fixture','path':'/fixture','enabled':True,'quotaCommand':'','quotaPreCommand':'','codexBinary':'codex','agyBinary':'agy'}],
                        'accounts':[{'id':'fixture','provider':'codex','name':'Fixture','quotaEnabled':True}],
                        'hosts':[],'agents':[{'provider':'codex','enabled':True,'machineIds':['local']}],
                        'proxy':{'mode':'direct','url':''},'refreshSeconds':300,'serverRefreshSeconds':10,'menuMetric':'icon','modelMappings':{},
                        'quotaResetNotifications':{'unexpected':current['enabled'],'natural':current['enabled']}}
            elif method=='quotaResetNotifications.take':
                result=current['events'] if current['enabled'] else []
                current['events']=[]
                state.write_text(json.dumps(current))
            else:
                raise RuntimeError('Unexpected fixture method: '+method)
            print(json.dumps({'id':request['id'],'result':result}),flush=True)
        """
        try program.write(to: script, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions:0o700], ofItemAtPath:script.path)
        setenv("AIEYES_CORE_PATH", script.path, 1)
        setenv("AIEYES_DATA_DIR", directory.path, 1)
        setenv("AIEYES_AUTO_SCAN", "off", 1)
        UserDefaults.standard.setVolatileDomain(["aieyes.language":"zh-CN"], forName: UserDefaults.argumentDomain)

        func writeState(settings: Int, notifications: Int, enabled: Bool, prefix: String? = nil) throws {
            let events: [[String: Any]] = prefix.map { prefix in ["unexpected", "natural"].map { kind in
                ["id":prefix + "-" + kind, "provider":"codex", "name":"Fixture", "kind":kind,
                 "windows":[["name":"5h", "usedPercent":0, "expectedResetAt":Date().timeIntervalSince1970 + 60]]]
            } } ?? []
            let state: [String: Any] = ["settings":settings, "notifications":notifications, "enabled":enabled, "events":events]
            try JSONSerialization.data(withJSONObject: state).write(to: directory.appendingPathComponent("state.json"), options: .atomic)
        }

        for failure in ["denied", "send-error"] {
            try writeState(settings: 1, notifications: 1, enabled: true, prefix: failure)
            let center = NotificationCenterFixture()
            center.authorization = failure == "denied" ? .denied : .authorized
            center.failAdd = failure == "send-error"
            let service = QuotaNotificationService(center: center)
            defer { service.stop() }
            await service.refreshPermission()
            precondition(center.permissionReads == 0, "Inactive model instances must not contact the notification center")
            service.start()
            try await waitFor { service.confirmedResets == 1 && center.permissionReads >= 4 }
            precondition(service.error != nil && center.delivered.isEmpty, "Failed delivery must remain visible")
            let failedAttempts = center.attempts

            let reads = center.permissionReads
            try writeState(settings: 2, notifications: 1, enabled: false)
            service.observe(["settings":2,"notifications":1])
            try await waitFor { center.permissionReads > reads }
            center.authorization = .authorized; center.failAdd = false
            // This is the same path invoked when the app becomes active again.
            await service.resumeDelivery()
            await service.drain()
            precondition(center.attempts == failedAttempts && center.delivered.isEmpty,
                         "Restoring permission after disabling notifications must not replay old quota resets")

            // Re-enabling may deliver fresh events, never the previously consumed ones.
            try writeState(settings: 3, notifications: 2, enabled: true, prefix: "fresh")
            service.observe(["settings":3,"notifications":2])
            try await waitFor { center.delivered.count == 2 }
            await service.resumeDelivery(); await service.drain()
            precondition(center.delivered == ["fresh-unexpected", "fresh-natural"] && service.confirmedResets == 2)
            precondition(center.attempts == failedAttempts + center.delivered && service.error == nil,
                         "Each newly consumed reset is attempted once and clears the old error on success")

            // Existing server-alert retries remain independent of quota reset delivery.
            center.authorization = .denied
            await service.post(id: "server-alert", title: "Fixture", body: "Offline server")
            center.authorization = .authorized
            center.rejectedIDs = ["server-alert"]
            try writeState(settings: 3, notifications: 3, enabled: true, prefix: "alongside-server")
            service.observe(["settings":3,"notifications":3])
            try await waitFor { center.delivered.count == 4 }
            precondition(service.error != nil, "Successful quota resets must not hide a failed server alert awaiting retry")
            center.rejectedIDs = []
            await service.resumeDelivery(); await service.resumeDelivery()
            precondition(center.delivered == ["fresh-unexpected", "fresh-natural", "alongside-server-unexpected", "alongside-server-natural", "server-alert"])
            await service.test()
            precondition(center.delivered.count == 6 && service.testMessage != nil && service.error == nil)
            service.stop()
            await service.resumeDelivery()
            precondition(center.delivered.count == 6, "Stopped services cannot deliver notifications")
            print("Quota notifications: \(failure), disable/re-enable, activation, fresh events, server-alert retries and manual test passed")
        }
    }
}
