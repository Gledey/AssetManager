#[cfg(test)]
use super::booth_clues::collect;
use super::booth_clues::folder_id;
use crate::index_store::link;
use std::{
    fs,
    path::{Path, PathBuf},
};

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
    if folder_id(root).is_some() || root.join(crate::metadata::MARKER)
        .symlink_metadata().is_ok_and(|m| m.is_file() && !link(&m))
    {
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
fn marked_directories_are_atomic() -> std::io::Result<()> {
    let tmp = tempfile::tempdir()?;
    let dir = tmp.path().join("Bundle");
    fs::create_dir(&dir)?;
    for name in ["_meta.toml", "one.zip", "two.zip"] {
        fs::write(dir.join(name), "")?;
    }
    assert_eq!(split_dir(&dir, 1).unwrap(), [dir.clone()]);
    assert_eq!(split_dir(tmp.path(), 3).unwrap(), [dir]);
    Ok(())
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

#[test]
#[ignore = "read-only compatibility benchmark, requires ASSET_BENCH_ROOT"]
fn benchmark_avatar_files() {
    use crate::metadata;
    use std::time::{Duration, Instant};

    let root = PathBuf::from(std::env::var_os("ASSET_BENCH_ROOT").unwrap());
    // Legacy records can sit below a numbered folder, unlike unregistered downloads.
    let mut paths = Vec::new();
    let mut folders = vec![root.clone()];
    while let Some(dir) = folders.pop() {
        let info = dir.symlink_metadata().unwrap();
        if link(&info) || !info.is_dir() { continue; }
        if dir.join(metadata::MARKER).try_exists().unwrap() {
            paths.push(dir);
            continue;
        }
        for entry in fs::read_dir(dir).unwrap() {
            let entry = entry.unwrap();
            if entry.file_type().unwrap().is_dir() {
                folders.push(entry.path());
            }
        }
    }
    paths.sort();
    let mut count = 0;
    for path in paths {
        let Some((doc, meta)) = metadata::read_direct_meta(&path) else { continue };
        let cover = metadata::active_cover(&path, &doc);
        let deadline = Instant::now() + Duration::from_secs(15);
        let hints = super::asset_files::inspect(&path, cover.as_deref(), &|| Instant::now() < deadline);
        let row = serde_json::json!({
            "name": meta.name, "tags": meta.tags, "url": meta.url,
            "author": meta.author, "created_at": meta.created_at, "alias": meta.alias,
            "description": meta.description,
            "rel_path": path.strip_prefix(&root).unwrap(), "inventory": hints
        });
        println!("FIT_JSON={row}");
        count += 1;
    }
    assert!(count > 0);
}
