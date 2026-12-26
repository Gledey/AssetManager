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
    #[serde(skip_serializing_if = "Option::is_none")]
    primary: Option<String>,
    ids: Vec<String>,
    readme_ids: Vec<String>,
    pub(crate) product_ids: Vec<String>,
    pub(crate) archive_names: Vec<String>,
    #[serde(skip)]
    archives: usize,
    dependency_ids: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    folder_id: Option<String>,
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

    fn add(&mut self, path: &Path, remaining: &mut usize) {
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
        if self.archives < 3
            && matches!(
                lower.rsplit('.').next(),
                Some("zip" | "rar" | "7z" | "unitypackage")
            )
            && path.is_file()
        {
            self.archives += 1;
            crate::archive_clues::inspect(path, self);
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
    let mut clues = Clues::default();
    let single = paths.len() == 1;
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
        if single {
            clues.primary = path.file_name().and_then(|s| s.to_str()).map(str::to_owned);
        }
        clues.add(&path, &mut remaining);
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
                if budget == 0 || clues.names.len() >= 256 {
                    break;
                }
                let Ok(entries) = fs::read_dir(dir) else {
                    continue;
                };
                for entry in entries.take(budget.min(128)).flatten() {
                    budget -= 1;
                    if clues.names.len() >= 256 {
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
                    clues.add(&child, &mut remaining);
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

fn split_dir(root: &Path, depth: u8) -> Result<Vec<PathBuf>, String> {
    if !(1..=5).contains(&depth) {
        return Err("请选择 1 至 5 层".into());
    }
    let mut items = Vec::new();
    visit(root, depth, true, &mut items, &mut 20000)?;
    items.sort();
    if items.is_empty() {
        return Err("没有找到子文件夹、压缩包或模型文件".into());
    }
    Ok(items)
}

fn visit(
    root: &Path,
    depth: u8,
    top: bool,
    items: &mut Vec<PathBuf>,
    budget: &mut usize,
) -> Result<(), String> {
    visit_inner(root, depth, top, items, budget, false)
}

fn visit_inner(
    root: &Path,
    depth: u8,
    top: bool,
    items: &mut Vec<PathBuf>,
    budget: &mut usize,
    nested: bool,
) -> Result<(), String> {
    if !root.is_absolute()
        || !root
            .symlink_metadata()
            .is_ok_and(|m| m.is_dir() && !link(&m))
    {
        if nested {
            eprintln!("跳过变化或不可读的目录 {}", root.display());
            return Ok(());
        }
        return Err("请先选择一个普通文件夹".into());
    }
    if folder_id(root).is_some() {
        items.push(root.to_owned());
        return Ok(());
    }
    let mut children = Vec::new();
    let mut boundary = false;
    let mut packages = 0;
    let entries = match fs::read_dir(root) {
        Ok(entries) => entries,
        Err(e) if !nested => return Err(e.to_string()),
        Err(e) => {
            eprintln!("跳过不可读目录 {} {e}", root.display());
            return Ok(());
        }
    };
    for entry in entries {
        *budget = budget.checked_sub(1).ok_or("超过两万条，请选择更小范围")?;
        let path = match entry {
            Ok(e) => e.path(),
            Err(e) => {
                eprintln!("跳过目录项 {e}");
                continue;
            }
        };
        let meta = match path.symlink_metadata() {
            Ok(m) => m,
            Err(e) => {
                eprintln!("跳过 {} {e}", path.display());
                continue;
            }
        };
        let name = path.file_name().unwrap().to_string_lossy();
        if link(&meta) || name.starts_with(['.', '$']) || name == "__MACOSX" {
            continue;
        }
        let ext = path
            .extension()
            .unwrap_or_default()
            .to_string_lossy()
            .to_ascii_lowercase();
        let lower = name.to_lowercase();
        if meta.is_file() && matches!(ext.as_str(), "zip" | "7z" | "rar" | "unitypackage") {
            packages += 1;
        }
        boundary |= if meta.is_dir() {
            matches!(
                lower.as_str(),
                "assets" | "textures" | "texture" | "materials" | "prefabs" | "贴图" | "テクスチャ"
            )
        } else {
            matches!(
                ext.as_str(),
                "unitypackage" | "fbx" | "vrm" | "blend" | "prefab" | "psd" | "url"
            ) || lower.starts_with("readme")
                || lower == "_meta.toml"
                || lower.contains("利用規約")
        };
        if meta.is_dir()
            || (meta.is_file()
                && matches!(
                    ext.as_str(),
                    "zip" | "7z" | "rar" | "unitypackage" | "fbx" | "vrm" | "blend"
                ))
        {
            children.push((path, meta.is_dir()));
        }
    }
    // A bulk download directory can also contain a README or Unity packages.
    if !top && boundary && packages < 20 {
        items.push(root.to_owned());
    } else {
        for (path, dir) in children {
            if dir && depth > 1 {
                visit_inner(&path, depth - 1, false, items, budget, true)?;
            } else if !dir
                || folder_id(&path).is_some()
                || fs::read_dir(&path).is_ok_and(|mut list| list.next().is_some())
            {
                items.push(path);
            }
            if items.len() > 10000 {
                return Err("超过 10000 项，请分批选择子项".into());
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn batch_clues(paths: Vec<String>) -> Result<Vec<(Clues, String)>, String> {
    if paths.len() > 128 {
        return Err("每次读取最多 128 项".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        paths
            .into_iter()
            .map(|path| {
                let version = crate::version::detect(std::slice::from_ref(&path));
                (collect(vec![path.into()]), version)
            })
            .collect()
    })
    .await
    .map_err(|_| "读取商品线索失败".into())
}

#[tauri::command]
pub async fn split_booth_folder(
    root: PathBuf,
    depth: u8,
    automatic: Option<bool>,
) -> Result<Vec<PathBuf>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if automatic == Some(true) {
            let mut items = Vec::new();
            visit(&root, 3, false, &mut items, &mut 20000)?;
            items.sort();
            Ok(items)
        } else {
            split_dir(&root, depth)
        }
    })
    .await
    .map_err(|_| "无法列出子项")?
}

#[test]
fn numbered_directories_are_atomic() {
    let tmp = tempfile::tempdir().unwrap();
    let product = tmp.path().join("2607042 音源集");
    fs::create_dir_all(product.join("versions")).unwrap();
    fs::write(
        product.join("README.txt"),
        "https://booth.pm/ja/items/9876543",
    )
    .unwrap();
    for n in 0..22 {
        fs::write(product.join(format!("{n}.zip")), "").unwrap();
    }
    for d in 1..=5 {
        assert_eq!(split_dir(tmp.path(), d).unwrap(), vec![product.clone()]);
        assert_eq!(split_dir(&product, d).unwrap(), vec![product.clone()]);
    }
    let c = collect(vec![product]);
    assert_eq!(c.folder_id.as_deref(), Some("2607042"));
    assert_eq!(c.ids, ["2607042"]);
    for s in [
        "20261225 Holiday",
        "202601 shop",
        "251225 Holiday",
        "1234",
        "1234567890 test",
        "test 1234567",
        "1200000abc",
    ] {
        assert!(folder_id(Path::new(s)).is_none());
    }
    assert_eq!(
        folder_id(Path::new("[1234567] test")).as_deref(),
        Some("1234567")
    );
}

#[test]
fn large_package_folder_is_not_one_product() {
    let dir = tempfile::tempdir().unwrap();
    for n in 0..21 {
        fs::write(dir.path().join(format!("Product{n}.unitypackage")), "").unwrap();
    }
    let mut items = Vec::new();
    visit(dir.path(), 3, false, &mut items, &mut 20000).unwrap();
    assert_eq!(items.len(), 21);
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
        split_dir(root, 1).unwrap(),
        ["item", "model.ZIP", "sample.unitypackage"].map(|p| root.join(p))
    );
    assert!(split_dir(&root.join("model.ZIP"), 1).is_err());
    assert!(split_dir(Path::new("relative"), 1).is_err());
}

#[test]
fn nested_shops_keep_products_intact() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    for dir in ["shop/A/Textures", "shop/B", "shop/sub", ".hidden/nested"] {
        fs::create_dir_all(root.join(dir)).unwrap();
    }
    for file in [
        "shop/A/extra.zip",
        "shop/B/base.unitypackage",
        "shop/B/model.fbx",
        "shop/sub/C.zip",
    ] {
        fs::write(root.join(file), "").unwrap();
    }
    assert_eq!(split_dir(root, 1).unwrap(), [root.join("shop")]);
    assert_eq!(
        split_dir(root, 5).unwrap(),
        ["shop/A", "shop/B", "shop/sub/C.zip"].map(|s| root.join(s))
    );
    assert!(split_dir(root, 6).is_err());
    assert!(split_dir(root, 0).is_err());
    assert!(visit(root, 5, true, &mut vec![], &mut 1).is_err());
    let mut full = vec![root.to_owned(); 10000];
    assert!(visit(root, 1, true, &mut full, &mut 20000).is_err());
    let mut protected = Vec::new();
    visit(&root.join("shop/B"), 3, false, &mut protected, &mut 20000).unwrap();
    assert_eq!(protected, [root.join("shop/B")]);
}

#[test]
fn preview_files_do_not_trigger_bulk_import() {
    let tmp = tempfile::tempdir().unwrap();
    for name in ["BOOTH_202601_Dress.zip", "preview.png", "guide.pdf"] {
        fs::write(tmp.path().join(name), "").unwrap();
    }
    fs::create_dir(tmp.path().join("empty")).unwrap();
    assert_eq!(split_dir(tmp.path(), 3).unwrap().len(), 1);
    assert!(collect(vec![tmp.path().to_owned()]).ids.is_empty());
}

#[test]
#[ignore = "read-only local batch benchmark, requires ASSET_BENCH_ROOT"]
fn benchmark_batch_clues() {
    let root = PathBuf::from(std::env::var_os("ASSET_BENCH_ROOT").unwrap());
    let mut paths = Vec::new();
    visit(&root, 3, false, &mut paths, &mut 20000).unwrap();
    paths.sort();
    let rows: Vec<_> = paths
        .iter()
        .map(|p| {
            let version = crate::version::detect(&[p.to_string_lossy().into_owned()]);
            (p, collect(vec![p.clone()]), version)
        })
        .collect();
    println!("BATCH_JSON={}", serde_json::to_string(&rows).unwrap());
}
