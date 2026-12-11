use aieyes_core::{models::Settings, store::Store};
use serde_json::json;

#[test]
fn interface_style_defaults_roundtrips_and_rejects_unknown_values() {
    // Settings saved before the field existed read as the default style.
    let mut settings: Settings = serde_json::from_value(json!({
        "appearance": {"theme": "dark", "accent": "teal", "chartPalette": "nord"}
    }))
    .unwrap();
    assert_eq!(settings.appearance.style, "default");
    let temp = tempfile::tempdir().unwrap();
    let store = Store::open(temp.path()).unwrap();
    for style in ["default", "glass", "hud", "console", "vitals"] {
        settings.appearance.style = style.into();
        store.save_settings(&settings).unwrap();
        let saved = store.settings().unwrap();
        assert_eq!(saved.appearance.style, style);
        assert_eq!(saved.appearance.theme, "dark");
        assert_eq!(saved.appearance.chart_palette, "nord");
    }
    assert_eq!(
        serde_json::to_value(&settings.appearance).unwrap()["style"],
        "vitals"
    );
    settings.appearance.style = "editorial".into();
    assert!(store.save_settings(&settings).is_err());
    assert_eq!(store.settings().unwrap().appearance.style, "vitals");
}
