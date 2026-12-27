use crate::{
    booth,
    index_store::{link, Library, Store},
    run, Reply,
};
use regex::Regex;
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, LazyLock,
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Listener, Manager};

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
    #[serde(skip_serializing_if = "Option::is_none")]
    primary: Option<String>,
    pub(super) ids: Vec<String>,
    readme_ids: Vec<String>,
    product_ids: Vec<String>,
    archive_names: Vec<String>,
    #[cfg(feature = "archive-clues")]
    #[serde(skip)]
    archives: usize,
    dependency_ids: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) folder_id: Option<String>,
}

pub(crate) fn folder_id(path: &Path) -> Option<String> {
    static PREFIX: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^\s*(?:【|\[)?([1-9][0-9]{4,8})(?:$|[\s_【\[（(】\]－-])").unwrap()
    });
    let name = path.file_name()?.to_str()?;
    let id = PREFIX.captures(name)?.get(1)?.as_str();
    if looks_like_date(id) {
        return None;
    }
    Some(id.to_owned())
}

fn looks_like_date(id: &str) -> bool {
    use chrono::NaiveDate;
    match id.len() {
        8 => id.starts_with("20") && NaiveDate::parse_from_str(id, "%Y%m%d").is_ok(),
        6 => {
            (id.starts_with("20") && (1..=12).contains(&id[4..].parse::<u8>().unwrap_or(0)))
                || NaiveDate::parse_from_str(id, "%y%m%d").is_ok()
        }
        _ => false,
    }
}

impl Clues {
    pub(crate) fn document(&mut self, name: &str, bytes: &[u8]) {
        static DEP: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(
            r"(?i)対応|素体|使用モデル|使用アバター|アバター本体|必要|推奨|シェーダー|関連商品|他の商品|おすすめ|適用|适配|依赖|需要|推荐|其他商品|avatar|compatible|requires?|dependenc|shader|liltoon|credits|other products").unwrap()
        });
        static OWN: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(
            r"(?i)本商品(?:の?url|链接|[：:]|\s*$)|商品ページ|販売ページ|購入ページ|商品链接|购买页面|product (?:page|link)|purchase (?:page|link)").unwrap()
        });
        let mut left = 12;
        let mut heading = "";
        let text = String::from_utf8_lossy(bytes);
        let shortcut = name.ends_with(".url");
        for line in text.lines() {
            let context = line.trim();
            let Some(first) = URL.find(context) else {
                heading = if context.len() <= 128 { context } else { "" };
                continue;
            };
            let prefix = context[..first.start()].trim_matches(|c: char| !c.is_alphanumeric());
            let label = if prefix.is_empty() { heading } else { context };
            let dependency = DEP.is_match(label)
                || DEP.is_match(context)
                || DEP.is_match(heading)
                || DEP.is_match(name);
            let own = OWN.is_match(label) && URL.find_iter(context).nth(1).is_none();
            for m in URL.find_iter(context) {
                if left == 0 {
                    return;
                }
                left -= 1;
                let Ok(id) = booth::item_id(m.as_str()) else {
                    continue;
                };
                if dependency {
                    self.dependency_ids.push(id)
                } else if shortcut {
                    self.ids.push(id)
                } else if own {
                    self.product_ids.push(id)
                } else {
                    self.readme_ids.push(id)
                }
            }
            heading = "";
        }
    }

    fn add(&mut self, path: &Path, remaining: &mut usize, active: &dyn Fn() -> bool) {
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            return;
        };
        self.names.push(name.to_owned());
        if let Some(m) = ID.captures(name) {
            if !looks_like_date(&m[1]) {
                self.ids.push(m[1].to_owned());
            }
        }
        let lower = name.to_lowercase();
        if !active() {
            return;
        }
        #[cfg(feature = "archive-clues")]
        if self.archives < 3
            && matches!(
                lower.rsplit('.').next(),
                Some("zip" | "rar" | "7z" | "unitypackage")
            )
            && path.is_file()
        {
            self.archives += 1;
            let mut hints = super::archive_clues::Hints {
                names: std::mem::take(&mut self.archive_names),
                ..Default::default()
            };
            // Unity asset bytes may arrive before their names. Only retain candidates
            // within the shared memory budget, then interpret paired documents below.
            super::archive_clues::inspect(path, &mut hints, active, |data| {
                data.windows(8).any(|w| w.eq_ignore_ascii_case(b"booth.pm"))
            });
            self.archive_names = hints.names;
            for (name, bytes) in hints.documents {
                self.document(&name, &bytes);
            }
            return;
        }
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
                self.document(&lower, &bytes);
            }
        }
    }
}

pub fn collect(paths: Vec<PathBuf>) -> Clues {
    collect_while(paths, &|| true)
}

fn collect_while(paths: Vec<PathBuf>, active: &dyn Fn() -> bool) -> Clues {
    let mut clues = Clues::default();
    let single = paths.len() == 1;
    let mut remaining = 8;
    for path in paths.into_iter().take(64) {
        if !active() {
            break;
        }
        if !path.is_absolute() {
            continue;
        }
        let Ok(meta) = path.symlink_metadata() else {
            continue;
        };
        if link(&meta) {
            continue;
        }
        if single {
            clues.primary = path.file_name().and_then(|s| s.to_str()).map(str::to_owned);
        }
        clues.add(&path, &mut remaining, active);
        if meta.is_dir() {
            if let Some(id) = folder_id(&path) {
                if single {
                    clues.folder_id = Some(id.clone());
                }
                clues.ids.push(id);
                continue;
            }
            let mut dirs = std::collections::VecDeque::from([(path, 1)]);
            let mut budget = 512;
            while let Some((dir, depth)) = dirs.pop_front() {
                if !active() || budget == 0 || clues.names.len() >= 256 {
                    break;
                }
                let Ok(entries) = fs::read_dir(dir) else {
                    continue;
                };
                for entry in entries.take(budget.min(128)).flatten() {
                    budget -= 1;
                    if !active() || clues.names.len() >= 256 {
                        break;
                    }
                    let child = entry.path();
                    let Ok(meta) = child.symlink_metadata() else {
                        continue;
                    };
                    if link(&meta) || entry.file_name().to_string_lossy().starts_with(['.', '$']) {
                        continue;
                    }
                    if meta.is_dir() && depth < 3 {
                        dirs.push_back((child.clone(), depth + 1));
                    }
                    clues.add(&child, &mut remaining, active);
                }
            }
        }
    }
    let mut seen = std::collections::HashSet::new();
    clues
        .ids
        .retain(|id| !clues.dependency_ids.contains(id) && seen.insert(id.clone()));
    clues
        .product_ids
        .retain(|id| !clues.dependency_ids.contains(id) && seen.insert(id.clone()));
    clues
        .readme_ids
        .retain(|id| !clues.dependency_ids.contains(id));
    clues.readme_ids.retain(|id| seen.insert(id.clone()));
    clues
}

#[test]
fn separate_product_links_from_requirements() {
    let mut c = Clues::default();
    c.document("readme.txt","対応アバター\nhttps://booth.pm/items/6106863\n商品ページ：https://store.booth.pm/items/3964240\n使用シェーダー：https://booth.pm/items/55\nhttps://booth.pm/items/66".as_bytes());
    assert_eq!(c.product_ids, ["3964240"]);
    assert_eq!(c.dependency_ids, ["6106863", "55"]);
    assert_eq!(c.readme_ids, ["66"]);
    c.document(
        "readme.txt",
        b"Product page: https://booth.pm/items/1 https://booth.pm/items/2",
    );
    assert_eq!(c.product_ids, ["3964240"]);
}

#[test]
fn nested_links_and_limits() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    for sub in ["product/docs", "product/docs/too_deep", ".hidden"] {
        fs::create_dir_all(root.join(sub)).unwrap();
    }
    for (file, id) in [
        ("product/docs/README.txt", 42),
        ("product/docs/too_deep/x.url", 99),
        (".hidden/y.url", 88),
    ] {
        fs::write(root.join(file), format!("https://booth.pm/items/{id}")).unwrap();
    }
    assert_eq!(collect(vec![root.to_owned()]).readme_ids, ["42"]);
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
    assert_eq!(clues.ids, ["123"]);
    assert_eq!(clues.readme_ids, ["23"]);
    assert_eq!(clues.names.len(), 4);
}

// A budget shared by all rows (including archive subprocesses), not per file.
// Never return a truncated vector: callers associate results with paths by index.
struct BatchBudget {
    cancelled: Arc<AtomicBool>,
    deadline: Instant,
}

impl BatchBudget {
    fn check(&self) -> Reply<()> {
        if self.cancelled.load(Ordering::Acquire) {
            return Err("已取消线索读取".into());
        }
        if Instant::now() >= self.deadline {
            return Err("批量线索读取超时，请缩小范围重试".into());
        }
        Ok(())
    }
}

fn batch_library(store: &Store, root: &str) -> anyhow::Result<Library> {
    let lib = store.library()?;
    anyhow::ensure!(lib.index.library_root == root, "资源库已切换，请刷新");
    Ok(lib)
}

fn batch_rows(
    paths: Vec<String>,
    mut library: Option<Library>,
    budget: &BatchBudget,
) -> Reply<Vec<(Clues, String)>> {
    let mut rows = Vec::with_capacity(paths.len());
    for path in paths {
        budget.check()?;
        let absolute = if let Some(lib) = &mut library {
            // pending checks the indexed parent, every component, links, and marker.
            lib.pending(&path).map_err(|e| format!("{e:#}"))?
        } else {
            let absolute = PathBuf::from(path);
            if !absolute.is_absolute() {
                return Err("外部来源必须使用绝对路径".into());
            }
            absolute
        };
        let version = crate::version::detect(&[absolute.to_string_lossy().into_owned()]);
        let clues = collect_while(vec![absolute], &|| budget.check().is_ok());
        budget.check()?;
        rows.push((clues, version));
    }
    Ok(rows)
}

#[tauri::command]
pub async fn batch_clues(
    app: AppHandle,
    paths: Vec<String>,
    root: Option<String>,
    request_id: Option<String>,
) -> Reply<Vec<(Clues, String)>> {
    if paths.len() > 128 {
        return Err("每次读取最多 128 项".into());
    }
    let cancelled = Arc::new(AtomicBool::new(false));
    let budget = BatchBudget {
        cancelled: cancelled.clone(),
        deadline: Instant::now() + Duration::from_secs(30),
    };
    let listener = request_id.map(|id| {
        app.listen("cancel-batch-clues", move |event| {
            if serde_json::from_str::<String>(event.payload()).is_ok_and(|value| value == id) {
                cancelled.store(true, Ordering::Release);
            }
        })
    });
    let handle = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let library = match root {
            Some(root) => Some(run(handle.state(), |s| batch_library(s, &root))?),
            None => None,
        };
        batch_rows(paths, library, &budget)
    })
    .await;
    if let Some(listener) = listener {
        app.unlisten(listener);
    }
    result.map_err(|_| "读取商品线索失败".to_owned())?
}

#[tauri::command]
pub async fn booth_clues(
    app: AppHandle,
    sources: Vec<String>,
    existing: Option<String>,
) -> Reply<Clues> {
    tauri::async_runtime::spawn_blocking(move || {
        let paths = match existing {
            Some(rel) => vec![run(app.state(), |s| s.library()?.pending(&rel))?],
            None => sources.into_iter().map(Into::into).collect(),
        };
        Ok(collect(paths))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod batch_tests {
    use super::*;

    fn budget() -> BatchBudget {
        BatchBudget {
            cancelled: Arc::new(AtomicBool::new(false)),
            deadline: Instant::now() + Duration::from_secs(30),
        }
    }

    #[test]
    fn relative_paths_are_checked_in_the_selected_library() -> anyhow::Result<()> {
        let (_tmp, store) = crate::tests::fixture()?;
        let mut lib = store.library()?;
        let root = lib.index.library_root.clone();
        fs::create_dir_all(lib.root.join("shop/managed"))?;
        fs::write(lib.root.join("shop/managed/_meta.toml"), "")?;
        lib.scan_with(())?;
        let path = lib.root.join("shop/1234567 coat");
        fs::create_dir(&path)?;
        assert!(batch_library(&store, "stale").is_err());
        let read = |rel: &str| {
            batch_rows(
                vec![rel.into()],
                Some(batch_library(&store, &root).unwrap()),
                &budget(),
            )
        };
        for invalid in [
            "",
            "../outside",
            "shop/../shop",
            "shop//item",
            "shop\\item",
            "shop/managed",
            "shop/managed/file",
            "C:/outside",
            path.to_str().unwrap(),
        ] {
            assert!(read(invalid).is_err(), "{invalid}");
        }
        let relative = read("shop/1234567 coat").unwrap();
        let external =
            batch_rows(vec![path.to_string_lossy().into_owned()], None, &budget()).unwrap();
        assert_eq!(relative[0].0.folder_id.as_deref(), Some("1234567"));
        assert_eq!(
            serde_json::to_value(relative)?,
            serde_json::to_value(external)?
        );
        Ok(())
    }

    #[test]
    fn cancelled_and_expired_requests_return_no_partial_rows() {
        let mut budget = budget();
        let paths = vec!["unreachable".to_owned()];
        budget.cancelled.store(true, Ordering::Release);
        assert!(batch_rows(paths.clone(), None, &budget).is_err_and(|e| e.contains("取消")));
        budget.cancelled.store(false, Ordering::Release);
        budget.deadline = Instant::now();
        assert!(batch_rows(paths, None, &budget).is_err_and(|e| e.contains("超时")));
    }
}
