//! Per-asset file inventory for local compatibility review. Never extract or open a source.
use crate::{
    host::{with_store, Reply},
    index_store::{junk, link},
    metadata::MARKER,
};
use serde::Serialize;
use std::{
    collections::VecDeque,
    fs,
    io::Read,
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Listener};

#[derive(Default, Serialize)]
pub struct Inventory {
    files: Vec<FileHints>,
    partial: bool,
}

#[derive(Default, Serialize)]
struct FileHints {
    path: String,
    members: Vec<String>,
    notes: Vec<String>,
}

fn support_lines(data: &[u8], notes: &mut Vec<String>) {
    let Ok(text) = std::str::from_utf8(data) else {
        return;
    };
    for line in text.lines().take(500) {
        if notes.len() >= 12 {
            break;
        }
        let line = line.trim();
        if line.len() <= 384
            && [
                "対応",
                "适配",
                "支持",
                "compatible",
                "support",
                "for avatar",
                "non-avatar",
            ]
            .iter()
            .any(|word| line.to_lowercase().contains(word))
        {
            notes.push(line.to_owned());
        }
    }
}

pub(super) fn inspect(dir: &Path, cover: Option<&Path>, active: &dyn Fn() -> bool) -> Inventory {
    let mut result = Inventory::default();
    let mut queue = VecDeque::from([(dir.to_owned(), 0)]);
    let mut remaining = 2048;
    let mut documents = 12;
    #[cfg(feature = "archive-clues")]
    let mut packages = 32;
    'walk: while let Some((folder, depth)) = queue.pop_front() {
        if !active() {
            result.partial = true;
            break;
        }
        let Ok(entries) = fs::read_dir(folder) else {
            result.partial = true;
            continue;
        };
        for entry in entries {
            if remaining == 0 || !active() {
                result.partial = true;
                break 'walk;
            }
            remaining -= 1;
            let Ok(entry) = entry else {
                result.partial = true;
                continue;
            };
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_lowercase();
            if junk(&name) || name == MARKER || Some(path.as_path()) == cover {
                continue;
            }
            let Ok(meta) = path.symlink_metadata() else {
                result.partial = true;
                continue;
            };
            if link(&meta) {
                result.partial = true;
                continue;
            }
            if meta.is_dir() {
                if depth >= 10 {
                    result.partial = true;
                } else if matches!(path.join(MARKER).try_exists(), Ok(false)) {
                    queue.push_back((path, depth + 1));
                }
                continue;
            }
            if !meta.is_file() {
                continue;
            }
            let mut file = FileHints {
                path: path
                    .strip_prefix(dir)
                    .unwrap()
                    .to_string_lossy()
                    .replace('\\', "/"),
                ..Default::default()
            };
            let ext = name.rsplit('.').next().unwrap_or("");
            if documents > 0
                && matches!(ext, "txt" | "md")
                && (name.contains("readme") || name.contains("説明") || name.contains("说明"))
            {
                documents -= 1;
                let mut data = Vec::new();
                if fs::File::open(&path)
                    .and_then(|f| f.take(65536).read_to_end(&mut data))
                    .is_ok()
                {
                    support_lines(&data, &mut file.notes);
                }
            }
            #[cfg(feature = "archive-clues")]
            if matches!(ext, "zip" | "7z" | "rar" | "unitypackage") {
                if packages > 0 {
                    packages -= 1;
                    let mut hints = super::archive_clues::Hints::default();
                    super::archive_clues::inspect(&path, &mut hints, active, |data| {
                        std::str::from_utf8(data).is_ok()
                    });
                    file.members = hints.members;
                    for (_, data) in hints.documents {
                        support_lines(&data, &mut file.notes);
                    }
                } else {
                    result.partial = true;
                }
            }
            result.files.push(file);
        }
    }
    result.partial |= !active();
    result.files.sort_by(|a, b| a.path.cmp(&b.path));
    result
}

#[tauri::command]
pub async fn inspect_asset_files(
    app: AppHandle,
    root: String,
    rel_path: String,
    request_id: String,
) -> Reply<Inventory> {
    let cancelled = Arc::new(AtomicBool::new(false));
    let flag = cancelled.clone();
    let listener = app.listen("cancel-asset-files", move |event| {
        if serde_json::from_str::<String>(event.payload()).is_ok_and(|id| id == request_id) {
            flag.store(true, Ordering::Release);
        }
    });
    let handle = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let lib = with_store(&handle, |s| s.library_for(&root))?;
        let dir = lib.asset(&rel_path).map_err(|e| e.to_string())?;
        let (doc, _) = crate::metadata::read_direct_meta(&dir).ok_or("无法读取资源描述")?;
        let cover = crate::metadata::active_cover(&dir, &doc);
        let deadline = Instant::now() + Duration::from_secs(15);
        Ok(inspect(&dir, cover.as_deref(), &|| {
            !cancelled.load(Ordering::Acquire) && Instant::now() < deadline
        }))
    })
    .await;
    app.unlisten(listener);
    result.map_err(|_| "读取适配文件失败".to_owned())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn deep_installers_are_visible_within_the_entry_budget() {
        let temp = tempfile::tempdir().unwrap();
        let nested = temp.path().join("one/two/three/four/five/six/seven/eight");
        fs::create_dir_all(&nested).unwrap();
        fs::write(nested.join("Shinano.unitypackage"), "").unwrap();
        let inventory = inspect(temp.path(), None, &|| true);
        assert_eq!(inventory.files.len(), 1);
        assert!(!inventory.partial);
    }

    #[test]
    fn classify_inputs_do_not_include_markers_cover_or_nested_assets() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        fs::create_dir_all(root.join("Maya")).unwrap();
        fs::create_dir_all(root.join("nested")).unwrap();
        for file in [
            "_meta.toml",
            "cover.png",
            "Maya/Dress.fbx",
            "nested/_meta.toml",
            "nested/Other.fbx",
        ] {
            fs::write(root.join(file), "").unwrap();
        }
        fs::write(root.join("README.md"), "対応アバター: 舞夜\nprivate text").unwrap();
        let inventory = inspect(root, Some(&root.join("cover.png")), &|| true);
        assert_eq!(inventory.files.len(), 2);
        assert_eq!(inventory.files[0].path, "Maya/Dress.fbx");
        assert_eq!(inventory.files[1].notes, ["対応アバター: 舞夜"]);
        assert!(!inventory.partial);
        assert!(inspect(root, None, &|| false).partial);
        assert!(root.join("nested/Other.fbx").exists());
    }
}
