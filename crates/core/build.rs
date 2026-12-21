// Ship the pinned AGY adapter with the core helper on every platform.
use std::{env, fs, path::PathBuf};

fn main() {
    println!("cargo:rerun-if-changed=assets/agy");
    let mut names = vec![
        "bridge.cjs".to_string(),
        "desktop.cjs".into(),
        "desktop-runtime.cjs".into(),
        "siwc-store.cjs".into(),
        "siwc-helper.cjs".into(),
        "vendor/LICENSE".into(),
    ];
    for entry in fs::read_dir("assets/agy/vendor").unwrap() {
        let path = entry.unwrap().path();
        if path.extension().is_some_and(|x| x == "cjs") {
            names.push(format!(
                "vendor/{}",
                path.file_name().unwrap().to_str().unwrap()
            ));
        }
    }
    names.sort();
    let mut source = String::from("&[\n");
    for name in names {
        source.push_str(&format!("({name:?}, include_bytes!(concat!(env!(\"CARGO_MANIFEST_DIR\"), \"/assets/agy/{name}\")) as &[u8]),\n"));
    }
    source.push(']');
    fs::write(
        PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("agy.rs"),
        source,
    )
    .unwrap();
}
