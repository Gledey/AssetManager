use crate::{booth, index_store::link};
use regex::Regex;
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::LazyLock,
};

static URL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)https?://(?:[a-z0-9-]+\.)?booth\.pm/(?:[a-z-]+/)?items/[0-9]+\b").unwrap()
});
static ID: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)(?:^|[^a-z0-9])booth[-_ #]*(?:items?[-_ #]*)?([1-9][0-9]{0,18})(?:[^a-z0-9]|$)",
    )
    .unwrap()
});

#[derive(Default, serde::Serialize)]
pub struct Clues {
    names: Vec<String>,
    ids: Vec<String>,
}

impl Clues {
    fn add(&mut self, path: &Path, remaining: &mut usize) {
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            return;
        };
        self.names.push(name.to_owned());
        if let Some(m) = ID.captures(name) {
            self.ids.push(m[1].to_owned());
        }
        let lower = name.to_lowercase();
        if *remaining == 0
            || !(lower.ends_with(".url")
                || (lower.starts_with("readme")
                    || lower.contains("説明")
                    || lower.contains("说明"))
                    && (lower.ends_with(".txt") || lower.ends_with(".md")))
        {
            return;
        }
        *remaining -= 1;
        let mut bytes = Vec::new();
        if let Ok(file) = fs::File::open(path) {
            if file.take(64 * 1024).read_to_end(&mut bytes).is_ok() {
                self.ids.extend(
                    URL.find_iter(&String::from_utf8_lossy(&bytes))
                        .filter_map(|m| booth::item_id(m.as_str()).ok())
                        .take(12),
                );
            }
        }
    }
}

pub fn collect(paths: Vec<PathBuf>) -> Clues {
    let mut clues = Clues::default();
    let mut remaining = 8;
    for path in paths.into_iter().take(64) {
        if !path.is_absolute() {
            continue;
        }
        let Ok(meta) = path.symlink_metadata() else {
            continue;
        };
        if link(&meta) {
            continue;
        }
        clues.add(&path, &mut remaining);
        if meta.is_dir() {
            let Ok(entries) = fs::read_dir(path) else {
                continue;
            };
            for entry in entries.take(128).flatten() {
                if clues.names.len() >= 256 {
                    break;
                }
                if entry.metadata().is_ok_and(|m| !link(&m)) {
                    clues.add(&entry.path(), &mut remaining);
                }
            }
        }
    }
    clues.ids.sort();
    clues.ids.dedup();
    clues
}

#[test]
fn extracts_booth_links_and_labeled_ids_only() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("README.md"),
        "https://example.booth.pm/items/23 https://evilbooth.pm/items/44 https://booth.pm/ja/items/23").unwrap();
    fs::write(dir.path().join("Booth_123.zip"), "").unwrap();
    fs::write(
        dir.path().join("20261225.txt"),
        "https://booth.pm/ja/items/45",
    )
    .unwrap();
    let clues = collect(vec![dir.path().to_owned()]);
    assert_eq!(clues.ids, ["123", "23"]);
    assert_eq!(clues.names.len(), 4);
}

fn split_dir(root: &Path) -> Result<Vec<PathBuf>, String> {
    if !root.is_absolute()
        || !root
            .symlink_metadata()
            .is_ok_and(|m| m.is_dir() && !link(&m))
    {
        return Err("请先选择一个普通文件夹".into());
    }
    let mut items = Vec::new();
    for entry in fs::read_dir(root).map_err(|e| e.to_string())? {
        let path = entry.map_err(|e| e.to_string())?.path();
        let meta = path.symlink_metadata().map_err(|e| e.to_string())?;
        let name = path.file_name().unwrap().to_string_lossy();
        if link(&meta) || name.starts_with(['.', '$']) || name == "__MACOSX" {
            continue;
        }
        let ext = path
            .extension()
            .unwrap_or_default()
            .to_string_lossy()
            .to_ascii_lowercase();
        if meta.is_dir()
            || (meta.is_file()
                && matches!(
                    ext.as_str(),
                    "zip" | "7z" | "rar" | "unitypackage" | "fbx" | "vrm" | "blend"
                ))
        {
            items.push(path);
            if items.len() > 500 {
                return Err("超过 500 项，请分批选择子项".into());
            }
        }
    }
    items.sort();
    if items.is_empty() {
        return Err("没有找到子文件夹、压缩包或模型文件".into());
    }
    Ok(items)
}

#[tauri::command]
pub async fn split_booth_folder(root: PathBuf) -> Result<Vec<PathBuf>, String> {
    tauri::async_runtime::spawn_blocking(move || split_dir(&root))
        .await
        .map_err(|_| "无法列出子项")?
}

#[test]
fn split_only_product_level() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    fs::create_dir(root.join("item")).unwrap();
    for file in [
        "item/texture.zip",
        "model.ZIP",
        "README.txt",
        ".hidden.zip",
        "sample.unitypackage",
    ] {
        fs::write(root.join(file), "").unwrap();
    }
    assert_eq!(
        split_dir(root).unwrap(),
        ["item", "model.ZIP", "sample.unitypackage"].map(|p| root.join(p))
    );
    assert!(split_dir(&root.join("model.ZIP")).is_err());
    assert!(split_dir(Path::new("relative")).is_err());
}
