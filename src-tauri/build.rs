use std::{env, fs};

fn main() {
    // Cargo features are additive. This constraint needs a consumer, not both.
    if cfg!(feature = "name-search") && !cfg!(any(feature = "booth-batch", feature = "booth-adopt"))
    {
        panic!("name-search requires booth-batch or booth-adopt");
    }

    // Only check dist when embedding it. Plain cargo check/test use the dev URL.
    if !tauri_build::is_dev() {
        const MANIFEST: &str = "../dist/modules.txt";
        println!("cargo:rerun-if-changed={MANIFEST}");
        let frontend =
            fs::read_to_string(MANIFEST).expect("missing dist/modules.txt: run pnpm build");
        const EXTENSIONS: [&str; 9] = [
            "archive-clues",
            "archive-export",
            "batch-import",
            "booth-adopt",
            "booth-batch",
            "booth-catalog",
            "booth-picker",
            "disk-analysis",
            "name-search",
        ];
        let enabled: Vec<_> = EXTENSIONS
            .into_iter()
            .filter(|id| {
                let flag = id.replace('-', "_").to_ascii_uppercase();
                env::var_os(format!("CARGO_FEATURE_{flag}")).is_some()
            })
            .collect();
        // Project the web manifest onto the sorted, unique Rust feature list.
        let selected: Vec<_> = EXTENSIONS
            .into_iter()
            .filter(|id| frontend.trim().split(',').any(|part| part.trim() == *id))
            .collect();
        let selection = |ids: &[&str]| {
            if ids.is_empty() {
                "core".to_owned()
            } else {
                ids.join(",")
            }
        };
        assert_eq!(
            selection(&selected),
            selection(&enabled),
            "frontend/Cargo module mismatch: rebuild with pnpm desktop:build"
        );
    }
    tauri_build::build()
}
