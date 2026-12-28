//! Native pet and tray adapters consume the same action definitions.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Entry {
    pub label: &'static str,
    pub action: &'static str,
    pub enabled: bool,
}
pub(crate) fn entries(pet: bool, visible: bool, can_hide: bool, sampling: bool) -> Vec<Entry> {
    let mut rows = Vec::new();
    let mut add = |label, action, enabled| {
        rows.push(Entry {
            label: crate::localization::label(label),
            action,
            enabled,
        })
    };
    add("打开悬浮面板", "open-panel", true);
    add("打开主窗口", "open", true);
    add("设置…", "settings", true);
    if pet {
        add("桌宠设置", "pet-settings", true);
    } else if sampling {
        add("管理采样…", "sampling", true);
    }
    add("", "separator", true);
    add("检查更新", "check-updates", true);
    add(
        if visible && !can_hide {
            "隐藏桌宠（无系统托盘）"
        } else if visible {
            "隐藏桌宠"
        } else {
            "显示桌宠"
        },
        // A queued click on the pet must never toggle it back on. The tray
        // still needs its toggle to restore the pet from tray-only mode.
        if pet && visible { "hide-ball" } else { "hide" },
        !visible || can_hide,
    );
    add("", "separator", true);
    add("退出 Aieyes", "quit", true);
    rows
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn menus_follow_native_mac_entries_and_visibility() {
        let pet = entries(true, true, true, false);
        assert_eq!(
            pet.iter().map(|e| e.action).collect::<Vec<_>>(),
            [
                "open-panel",
                "open",
                "settings",
                "pet-settings",
                "separator",
                "check-updates",
                "hide-ball",
                "separator",
                "quit"
            ]
        );
        let pet_without_tray = entries(true, true, false, false);
        assert!(
            !pet_without_tray
                .iter()
                .find(|e| e.action == "hide-ball")
                .unwrap()
                .enabled
        );
        assert!(pet_without_tray.last().unwrap().enabled);
        assert_eq!(entries(false, true, true, false)[5].action, "hide");
        assert_eq!(entries(true, false, false, false)[6].action, "hide");
        let tray = entries(false, false, false, true);
        assert_eq!(&tray[..2], &pet[..2]);
        assert_eq!(tray[3].action, "sampling");
        assert_eq!(pet_without_tray[6].label, "隐藏桌宠（无系统托盘）");
        assert_eq!(
            tray.iter().find(|e| e.action == "hide").unwrap().label,
            "显示桌宠"
        );
        assert!(
            !entries(false, true, true, false)
                .iter()
                .any(|e| e.action == "sampling")
        );
    }
}
