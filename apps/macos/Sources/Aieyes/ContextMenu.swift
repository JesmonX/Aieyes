import AppKit

enum NativeContextMenu {
    static func entries(pet: Bool, visible: Bool, sampling: Bool = false) -> [(String, String)] {
        var rows = [(L("打开悬浮面板"), "open-panel"), (L("打开主窗口"), "open"), (L("设置…"), "settings")]
        if pet { rows.append((L("桌宠设置"), "pet-settings")) }
        else if sampling { rows.append((L("管理采样…"), "sampling")) }
        rows += [("", "separator"), (L("检查更新"), "check-updates"), (visible ? L("隐藏桌宠") : L("显示桌宠"), "hide")]
        rows += [("", "separator"), (L("退出 Aieyes"), "quit")]
        return rows
    }
}
