use super::*;
use booth::{Import, Pending};
use std::fs;
#[cfg(windows)]
use std::os::windows::fs::MetadataExt;
use tempfile::TempDir;

const ORDER: [&str; 12] = [
    "name",
    "url",
    "author",
    "published_at",
    "version",
    "cover",
    "is_adult",
    "created_at",
    "tags",
    "alias",
    "description",
    "schema_version",
];

fn fixture() -> Result<(TempDir, Store)> {
    let tmp = tempfile::tempdir()?;
    let root = tmp.path().join("资源库");
    fs::create_dir(&root)?;
    let store = Store(tmp.path().join("data"));
    fs::create_dir(&store.0)?;
    store.set_root(root.to_str().unwrap())?;
    Ok((tmp, store))
}

#[test]
fn booth_links_categories_and_local_versions() -> Result<()> {
    for url in [
        "https://booth.pm/zh-cn/items/42",
        "https://shop.booth.pm/items/42/?x=1#top",
    ] {
        assert_eq!(booth::item_id(url)?, "42");
    }
    assert_eq!(booth::item_id("https://booth.pm/items/42")?, "42");
    assert!(booth::item_id("https://notbooth.pm/items/42").is_err());
    assert_eq!(booth::category_name("3D Props")?, "3D Props");
    assert_eq!(booth::category_name("3D Models (Other)")?, "Other");
    assert_eq!(
        booth::category_name("3D Environments / World")?,
        "Environments & World"
    );
    assert_eq!(booth::category_name("3D Props")?, "3D Props");
    assert_eq!(
        booth::category_name("3D Tools & Systems")?,
        "Tools & Systems"
    );
    let detect =
        |names: &[&str]| version::detect(&names.iter().map(|s| s.to_string()).collect::<Vec<_>>());
    assert_eq!(
        detect(&["Shinano_1.02.zip", "Coat_Ver_2.0.1a.unitypackage"]),
        "2.0.1a"
    );
    assert_eq!(detect(&["[V1.5] Hair"]), "1.5");
    assert_eq!(detect(&["Shinano_1.02.zip"]), "1.02");
    assert_eq!(
        detect(&[
            "Unity2022.3.22f1 SDK3.1 4K 2026-12-23.zip",
            "Hair_101.5.rar"
        ]),
        ""
    );
    Ok(())
}

#[test]
fn preview_cache_virtual_import_and_manual_cover() -> Result<()> {
    let (_tmp, store) = fixture()?;
    let mut lib = store.library()?;
    lib.scan()?;
    let cache = Pending::default();
    let product = cache.get_or_fetch("42", false, |_| {
        Ok(serde_json::from_value(serde_json::json!({
            "name":"外套","shop":{"name":"店铺"},"category":{"name":"3D Clothing"},
            "url":"https://shop.booth.pm/items/42","is_adult":true,
            "tags":[{"name":" 外套 "},{"name":"VRChat"},{"name":"外套"},{"name":""}],
            "images":[{"original":"https://example.com/first.png"}]
        }))?)
    })?;
    let preview = product.preview(&lib, "42")?;
    assert_eq!(preview.tags, ["外套", "VRChat"]);
    assert!(
        preview.has_cover
            && preview.suggested_category == "Clothing"
            && preview.existing_category.is_none()
    );
    assert_eq!(fs::read_dir(&lib.root)?.count(), 0);
    cache.get_or_fetch("42", false, |_| panic!("不应重复请求 JSON"))?;
    let image = |url: &str, root: &std::path::Path| {
        assert_eq!(url, "https://example.com/first.png");
        booth::save_image(&b"\x89PNG\r\n\x1a\nmock"[..], root)
    };
    let sources = ["A_v1.zip", "B_v2.3.zip"]
        .map(|name| _tmp.path().join(name).to_string_lossy().into_owned());
    for path in &sources {
        fs::write(path, b"test")?;
    }
    let request = || Import {
        item_id: "42".into(),
        category: "Clothing/Female".into(),
        existing_rel_path: None,
        existing_is_dir: None,
        delete_sources: false,
        sources: sources.to_vec(),
        version_source: Some(sources[1].clone()),
    };
    let index = store.0.join("tree_index.json");
    let before = fs::read(&index)?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        let _lock = fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(&index)?;
        let err = cache.import(&mut lib, request(), image).unwrap_err();
        assert!(format!("{err:#}").contains("索引保存失败"));
        assert_eq!(fs::read_dir(&lib.root)?.count(), 0);
        assert_eq!(fs::read(&index)?, before);
    }
    let rel = cache.import(&mut lib, request(), image)?.rel_path;
    assert_eq!(rel, "Clothing/Female/外套");
    let doc = fs::read_to_string(lib.root.join(&rel).join("_meta.toml"))?
        .parse::<toml_edit::DocumentMut>()?;
    assert_eq!(doc.iter().map(|(key, _)| key).collect::<Vec<_>>(), ORDER);
    #[cfg(windows)]
    {
        let dir = lib.root.join(&rel);
        let ini = dir.join("desktop.ini");
        assert!(fs::read_to_string(&ini)?.ends_with("Logo=.\\_cover.png\r\n"));
        assert_eq!(ini.metadata()?.file_attributes() & 0x07, 0x06);
        assert_ne!(dir.metadata()?.file_attributes() & 1, 0);
    }
    assert_eq!(doc["url"].as_str(), Some("https://shop.booth.pm/items/42"));
    assert_eq!(lib.get_asset_detail(&rel)?.asset.tags, preview.tags);
    assert_eq!(doc["alias"].as_str(), Some(""));
    assert_eq!(doc["version"].as_str(), Some("2.3"));
    for path in &sources {
        let source = std::path::Path::new(path);
        let copy = lib.root.join(&rel).join(source.file_name().unwrap());
        assert_eq!(fs::read(copy)?, fs::read(source)?);
    }
    assert!(!doc.contains_key("updated_at"));
    assert!(
        store.library()?.index.tree.categories["Clothing"].categories["Female"]
            .assets
            .contains("外套")
    );
    let input = CreateAssetInput {
        booth_item_id: Some("42".into()),
        fields: UpdateAssetInput {
            name: Some("手动".into()),
            ..Default::default()
        },
        ..Default::default()
    };
    let manual = cache.create(&mut lib, input, image)?.rel_path;
    assert!(lib.root.join(manual).join("_cover.png").is_file());
    Ok(())
}

#[test]
fn legacy_fields_and_move_preserve_metadata() -> Result<()> {
    let (_tmp, store) = fixture()?;
    let mut lib = store.library()?;
    let dir = lib.root.join("旧资源");
    fs::create_dir(&dir)?;
    let extra = "[[extra_urls]]\nlabel = '说明'\nurl = 'https://example.com/docs'\n";
    let created = "2024-01-01T12:00:00+08:00";
    let file = dir.join("_meta.toml");
    fs::write(&file,format!("# 手写\naliases = ['旧']\nschema_version = 1\ndescription = ''\ntags = []\ncover = 'cover.png'\nname = '旧资源'\nurl = ''\ncreated_at = '{created}'\nupdated_at = '{created}'\n\n{extra}"))?;
    fs::write(dir.join("cover.png"), b"image")?;
    let a = lib.scan()?.assets.pop().unwrap();
    assert!(
        a.author.is_empty() && a.version.is_empty() && a.published_at.is_empty() && !a.is_adult
    );
    assert!(a.alias.is_empty());
    let patch = || UpdateAssetInput {
        alias: Some("备注名".into()),
        description: Some("本地简介".into()),
        url: Some("https://booth.pm/zh-cn/items/42".into()),
        author: Some("作者".into()),
        version: Some("1.2".into()),
        is_adult: Some(true),
        published_at: Some(created.into()),
        ..Default::default()
    };
    lib.update_asset("旧资源", patch())?;
    let cache = Pending::default();
    let fetch = |_: &str| {
        Ok(serde_json::from_value(serde_json::json!({
            "name":"New", "shop":{"name":"Shop"}, "url":"https://shop.booth.pm/items/42",
            "published_at":"2025-01-01", "is_adult":false, "tags":[{"name":"新标签"}],
            "images":[{"original":"https://example.com/first.png"}]
        }))?)
    };
    let image =
        |_: &str, root: &std::path::Path| booth::save_image(&b"\x89PNG\r\n\x1a\nnew!"[..], root);
    assert_eq!(
        cache.sync(&lib, "旧资源", fetch, image)?,
        booth::SyncStatus::Updated
    );
    let text = fs::read_to_string(&file)?;
    assert!(text.contains("# 手写\naliases = ['旧']") && text.ends_with(extra));
    let doc = text.parse::<toml_edit::DocumentMut>()?;
    assert_eq!(
        doc.iter()
            .take(ORDER.len())
            .map(|(key, _)| key)
            .collect::<Vec<_>>(),
        ORDER
    );
    let a = lib.get_asset_detail("旧资源")?.asset;
    assert!(a.name == "New" && a.author == "Shop" && a.url == "https://shop.booth.pm/items/42");
    assert!(a.published_at == "2025-01-01" && !a.is_adult && a.tags == ["新标签"]);
    assert!(a.version == "1.2" && a.description == "本地简介");
    assert_eq!(a.alias, "备注名");
    assert_eq!(a.created_at, created);
    assert!(text.contains(&format!("updated_at = '{created}'")));
    assert!(serde_json::to_value(a)?.get("updated_at").is_none());
    let cover = dir.join("_cover.png");
    fs::write(&cover, b"outdated")?;
    assert_eq!(
        cache.sync(&lib, "旧资源", fetch, image)?,
        booth::SyncStatus::Updated
    );
    assert_eq!(fs::read(&cover)?, b"\x89PNG\r\n\x1a\nnew!");
    let modified = file.metadata()?.modified()?;
    assert_eq!(
        cache.sync(&lib, "旧资源", fetch, image)?,
        booth::SyncStatus::Unchanged
    );
    let parent = lib.create_category("", "新:分类")?;
    let target = format!("{parent}/子分类/末级");
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        let index = store.0.join("tree_index.json");
        let before = fs::read(&index)?;
        let _lock = fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(&index)?;
        assert!(lib.move_asset("旧资源", &target).is_err());
        assert!(file.exists() && fs::read_dir(lib.root.join(&parent))?.next().is_none());
        assert_eq!(fs::read(&index)?, before);
    }
    let rel = lib.move_asset("旧资源", &target)?;
    assert!(store
        .library()?
        .index
        .tree
        .category(&target)?
        .assets
        .contains("旧资源"));
    let after = lib.root.join(&rel).join("_meta.toml");
    assert_eq!(fs::read_to_string(&after)?, text);
    assert_eq!(after.metadata()?.modified()?, modified);
    #[cfg(windows)]
    {
        let moved = after.parent().unwrap();
        assert!(moved.join("desktop.ini").is_file());
        fs::remove_file(moved.join("_cover.png"))?;
        lib.update_asset(
            &rel,
            UpdateAssetInput {
                clear_cover: true,
                ..Default::default()
            },
        )?;
        assert!(!moved.join("desktop.ini").exists());
        assert_eq!(moved.metadata()?.file_attributes() & 1, 0);
    }
    assert!(lib.delete_category(&parent).is_err());
    Ok(())
}

#[test]
fn scan_stops_at_assets_and_keeps_decisions() -> Result<()> {
    let (_tmp, store) = fixture()?;
    let mut lib = store.library()?;
    let dir = lib.root.join("分类/外套");
    fs::create_dir_all(dir.join("内容/内部"))?;
    fs::write(dir.join("_meta.toml"), "")?;
    fs::write(dir.join("内容/_meta.toml"), "invalid TOML")?;
    fs::write(dir.join("Thumbs.db"), "")?;
    fs::write(lib.root.join("分类/散件_v2.zip"), b"body")?;
    let first = lib.scan()?;
    assert!(
        first.untracked_dirs.len() == 1
            && !first.untracked_dirs[0].is_dir
            && first.assets.len() == 1
            && first.assets[0].item_count == 1
    );
    fs::remove_file(dir.join("_meta.toml"))?;
    fs::create_dir(lib.root.join("忽略"))?;
    fs::create_dir(lib.root.join("新分类"))?;
    let diff = lib.scan()?;
    assert_eq!(diff.untracked_dirs.len(), 3);
    lib.ignore_dirs(&["忽略".into(), "分类/散件_v2.zip".into()])?;
    assert_eq!(lib.scan()?.ignored_count, 2);
    lib.clear_ignored()?;
    assert_eq!(lib.scan()?.untracked_dirs.len(), 3);
    let input = |name: &str| CreateAssetInput {
        category_rel_path: "分类".into(),
        fields: UpdateAssetInput {
            name: Some(name.into()),
            ..Default::default()
        },
        ..Default::default()
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        let index = store.0.join("tree_index.json");
        let before = fs::read(&index)?;
        let _lock = fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(&index)?;
        assert!(lib
            .adopt_existing("分类/散件_v2.zip", input("散件"))
            .is_err());
        assert_eq!(fs::read(lib.root.join("分类/散件_v2.zip"))?, b"body");
        assert!(!lib.root.join("分类/散件").exists());
        assert_eq!(fs::read(index)?, before);
    }
    lib.adopt_existing("分类/散件_v2.zip", input("散件"))?;
    assert_eq!(fs::read(lib.root.join("分类/散件/散件_v2.zip"))?, b"body");
    assert!(lib.adopt_existing("忽略", input("散件")).is_err());
    assert!(!lib.root.join("忽略/_meta.toml").exists());
    lib.adopt_existing("忽略", input("改名"))?;
    assert!(lib.root.join("分类/改名/_meta.toml").exists());
    fs::create_dir_all(lib.root.join("分类/coat/Shinano_v1.02"))?;
    assert!(lib.unregistered_items("分类/coat")?[0].is_dir);
    lib.index.ignored.insert("分类/coat/临时".into());
    lib.adopt_existing("分类/coat", input("Coat"))?;
    let saved = store.library()?.index;
    assert!(saved.tree.categories["分类"].assets.contains("Coat"));
    assert!(saved.ignored.contains("分类/Coat/临时"));
    lib.confirm_as_category("新分类")?;
    let next = store.library()?.scan()?;
    assert!(next.untracked_dirs.is_empty() && next.tree.categories.contains_key("新分类"));
    assert_eq!(next.missing_toml_dirs, ["分类/外套"]);
    Ok(())
}

#[test]
fn product_scan_keeps_legacy_records_and_explicit_categories() -> Result<()> {
    let (_tmp, store) = fixture()?;
    let mut lib = store.library()?;
    let dir = lib.root.join("1234567 coat");
    fs::create_dir_all(dir.join("Textures"))?;
    fs::write(dir.join("Textures/1.png"), "data")?;
    let old = lib
        .index
        .tree
        .categories
        .entry("1234567 coat".into())
        .or_default();
    old.categories.entry("Textures".into()).or_default();
    lib.initial = false;
    assert!(lib.scan()?.tree.categories.contains_key("1234567 coat"));
    let preview = lib.scan_with_regroup(true)?;
    assert_eq!(preview.untracked_dirs.len(), 1);
    assert_eq!(
        preview.untracked_dirs[0].folder_id.as_deref(),
        Some("1234567")
    );
    assert!(preview.tree.categories.is_empty());
    assert!(!dir.join("_meta.toml").exists());
    for version in ["v1", "v2"] {
        fs::create_dir(dir.join(version))?;
        fs::write(
            dir.join(version).join("_meta.toml"),
            "url = 'https://booth.pm/ja/items/1234567'",
        )?;
    }
    let existing = lib.scan()?;
    assert_eq!(existing.assets.len(), 2);
    assert_eq!(existing.product_roots.len(), 2);
    assert!(existing.untracked_dirs.is_empty());
    fs::create_dir(lib.root.join("7654321 category"))?;
    lib.confirm_as_category("7654321 category")?;
    assert!(store
        .library()?
        .scan()?
        .tree
        .categories
        .contains_key("7654321 category"));
    Ok(())
}

fn test_adoption(
    lib: &mut Library,
    root: &str,
    rows: Vec<adoption::Row>,
    load: impl FnMut(&str) -> Result<booth::Product>,
    image: impl FnMut(&str, &std::path::Path) -> Result<tempfile::NamedTempFile>,
    mut progress: impl FnMut(usize, usize, &str) -> Result<()>,
) -> Result<Vec<String>> {
    let scan = lib.scan()?;
    Ok(adoption::apply(
        lib,
        root,
        rows,
        load,
        image,
        |i, n, id| progress(i, n, id).is_ok(),
        |lib, row, fields| adoption::write_row(lib, root, row, fields),
        scan,
    )?
    .failures)
}

#[test]
fn adopt_in_place_rechecks_and_never_overwrites() -> Result<()> {
    let apply = |lib: &mut Library, root: &str, rows| {
        test_adoption(
            lib,
            root,
            rows,
            |_| Ok(serde_json::from_str(r#"{"name":"coat"}"#)?),
            |_, _| panic!("no image"),
            |_, _, _| Ok(()),
        )
    };
    let (_tmp, store) = fixture()?;
    let mut lib = store.library()?;
    let dir = lib.root.join("1234567 V1");
    fs::create_dir_all(dir.join("Assets"))?;
    fs::write(dir.join("Assets/data"), b"original")?;
    fs::create_dir(lib.root.join("1234567 V2"))?;
    fs::create_dir(lib.root.join("2222222 stale"))?;
    let root = lib.scan()?.library_root;
    let row = |path: &str, id: &str| adoption::Row {
        path: path.into(),
        id: id.into(),
    };
    assert!(apply(&mut lib, "other", vec![row("1234567 V1", "1234567")]).is_err());
    fs::write(
        lib.root.join("2222222 stale/_meta.toml"),
        "name = 'existing'",
    )?;
    let failures = apply(
        &mut lib,
        &root,
        vec![
            row("../outside", "1"),
            row("2222222 stale", "2222222"),
            row("1234567 V2", "9999999"),
            row("1234567 V1", "1234567"),
            row("1234567 V1", "1234567"),
        ],
    )?;
    assert_eq!(failures.len(), 4);
    assert_eq!(fs::read(dir.join("Assets/data"))?, b"original");
    assert_eq!(
        fs::read_to_string(lib.root.join("2222222 stale/_meta.toml"))?,
        "name = 'existing'"
    );
    let original = fs::read(dir.join("_meta.toml"))?;
    fs::create_dir_all(lib.root.join("new/shop/3333333 coat/Textures"))?;
    assert!(lib
        .scan()?
        .untracked_dirs
        .iter()
        .any(|d| d.rel_path == "new/shop/3333333 coat"));
    assert_eq!(
        apply(
            &mut lib,
            &root,
            vec![row("1234567 V1", "1234567"), row("1234567 V2", "1234567")]
        )?
        .len(),
        1
    );
    assert_eq!(original, fs::read(dir.join("_meta.toml"))?);
    assert_eq!(store.library()?.scan()?.assets.len(), 3);
    Ok(())
}

#[test]
fn adoption_shares_details_and_image_and_preserves_local_cover() -> Result<()> {
    let (_tmp, store) = fixture()?;
    let mut lib = store.library()?;
    let root = lib.scan()?.library_root;
    let mut rows = vec![];
    for v in 1..=3 {
        let path = format!("1234567 coat v{v}.0");
        let dir = lib.root.join(&path);
        fs::create_dir(&dir)?;
        if v == 3 {
            fs::write(dir.join("cover.png"), b"mine")?;
        }
        rows.push(adoption::Row {
            path,
            id: "1234567".into(),
        });
    }
    let mut calls = (0, 0);
    let failures = test_adoption(
        &mut lib,
        &root,
        rows,
        |id| {
            assert_eq!(id, "1234567");
            calls.0 += 1;
            Ok(serde_json::from_str(
                r#"{"name":"Coat","shop":{"name":"Shop"},"url":"https://shop.booth.pm/items/1234567","tags":["New",{"name":" New "},"VRChat"],"is_adult":true,"published_at":"2025-01-01","images":[{"original":"https://example.com/1.png"}]}"#,
            )?)
        },
        |_, dir| {
            calls.1 += 1;
            booth::save_image(&b"\x89PNG\r\n\x1a\nmock"[..], dir)
        },
        |_, _, _| Ok(()),
    )?;
    assert!(failures.is_empty(), "{failures:?}");
    assert_eq!(calls, (1, 1));
    let scan = lib.scan()?;
    assert_eq!(scan.assets.len(), 3);
    for a in scan.assets {
        assert_eq!(a.name, "Coat");
        assert_eq!(a.author, "Shop");
        assert_eq!(a.tags, ["New", "VRChat"]);
        assert_eq!(a.published_at, "2025-01-01");
        assert!(a.is_adult);
        assert_eq!(a.url, "https://shop.booth.pm/items/1234567");
        assert!(!a.version.is_empty());
        let bytes = fs::read(a.cover_path.unwrap())?;
        if a.version == "3.0" {
            assert_eq!(bytes, b"mine");
        } else {
            assert!(bytes.starts_with(b"\x89PNG"));
        }
    }
    Ok(())
}

#[test]
fn failed_details_or_cover_leave_directories_retryable() -> Result<()> {
    let (_tmp, store) = fixture()?;
    let mut lib = store.library()?;
    let root = lib.scan()?.library_root;
    let mut rows = vec![];
    for id in ["1111111", "2222222", "3333333", "4444444"] {
        fs::create_dir(lib.root.join(id))?;
        rows.push(adoption::Row {
            path: id.to_owned(),
            id: id.to_owned(),
        });
    }
    let mut seen = vec![];
    let failures = test_adoption(
        &mut lib,
        &root,
        rows,
        |id| {
            Ok(serde_json::from_str(match id {
                "1111111" => anyhow::bail!("HTTP 404"),
                "2222222" => {
                    r#"{"name":"offline","images":[{"original":"https://example.com/1.jpg"}]}"#
                }
                "3333333" => r#"{"name":"wrong","url":"https://shop.booth.pm/items/5555555"}"#,
                _ => r#"{"name":"no image","tags":["ok"]}"#,
            })?)
        },
        |_, dir| booth::save_image(&b"<html>error page"[..], dir),
        |i, n, _| {
            seen.push((i, n));
            Ok(())
        },
    )?;
    assert_eq!(seen, [(0, 4), (1, 4), (2, 4), (3, 4)]);
    assert_eq!(failures.len(), 3);
    let result = lib.scan()?;
    assert_eq!(result.assets.len(), 1);
    assert_eq!(result.assets[0].tags, ["ok"]);
    assert_eq!(result.untracked_dirs.len(), 3);
    for entry in result.untracked_dirs {
        assert_eq!(fs::read_dir(lib.root.join(entry.rel_path))?.count(), 0);
    }
    Ok(())
}

#[test]
#[ignore = "requires a public BOOTH test item with tags and an image"]
fn public_booth_details_and_cover_smoke() -> Result<()> {
    let (tmp, store) = fixture()?;
    let lib = store.library()?;
    let id = std::env::var("BOOTH_TEST_ID")?;
    ensure!(id.bytes().all(|b| b.is_ascii_digit()) && !id.is_empty());
    let product = adoption::request(|| booth::fetch(&id))?;
    let detail = product.preview(&lib, &id)?;
    assert_eq!(booth::item_id(&detail.url)?, id);
    assert!(!detail.name.is_empty() && !detail.tags.is_empty());
    let cover = adoption::request(|| booth::download(product.cover().unwrap(), tmp.path()))?;
    assert!(cover.as_file().metadata()?.len() > 12);
    assert_eq!(fs::read_dir(lib.root)?.count(), 0);
    Ok(())
}

#[test]
fn stop_and_rate_limit_skip_remaining_network_requests() -> Result<()> {
    for limited in [true, false] {
        let (_tmp, store) = fixture()?;
        let mut lib = store.library()?;
        let root = lib.index.library_root.clone();
        let mut rows = vec![];
        for id in ["1234567", "1234568", "1234569"] {
            fs::create_dir(lib.root.join(id))?;
            rows.push(adoption::Row {
                id: id.into(),
                path: id.into(),
            });
        }
        let scan = lib.scan()?;
        let mut calls = 0;
        let result = adoption::apply(
            &mut lib,
            &root,
            rows,
            |_| {
                calls += 1;
                Err(booth::HttpStatus(429).into())
            },
            |_, _| panic!(),
            |_, _, _| limited,
            |_, _, _| panic!(),
            scan,
        )?;
        assert_eq!(calls, usize::from(limited));
        assert_eq!(result.limited, if limited { 2 } else { 0 });
        assert_eq!(result.cancelled, if limited { 0 } else { 3 });
        assert_eq!(lib.scan()?.untracked_dirs.len(), 3);
    }
    Ok(())
}

#[test]
fn resume_task_and_undo_only_unchanged_outputs() -> Result<()> {
    let (_tmp, store) = fixture()?;
    let mut lib = store.library()?;
    let rows: Vec<_> = (1..=3)
        .map(|v| adoption::Row {
            path: format!("1234567 coat v{v}"),
            id: "1234567".into(),
        })
        .collect();
    for row in &rows {
        let dir = lib.root.join(&row.path);
        fs::create_dir(&dir)?;
        fs::write(dir.join("original.zip"), b"keep")?;
    }
    let local = lib.root.join(&rows[1].path).join("cover.png");
    fs::write(&local, b"mine")?;
    let root = lib.scan()?.library_root;
    let cover = booth::save_image(&b"\x89PNG\r\n\x1a\nmock"[..], _tmp.path())?;
    let input = || UpdateAssetInput {
        name: Some("coat".into()),
        url: Some("https://booth.pm/items/1234567".into()),
        cover_path: Some(cover.path().to_string_lossy().into()),
        ..Default::default()
    };
    let mut j = tasks::Task::start(&store, &root, rows.clone(), None)?;
    j.commit(&mut lib, &rows[0], input())?;
    let id = j.id.clone();
    drop(j);
    lib.scan()?;
    assert!(tasks::Task::start(&store, &root, vec![], Some("../invalid".into())).is_err());
    let mut j = tasks::Task::start(&store, &root, vec![], Some(id.clone()))?;
    assert_eq!(j.pending().len(), 2);
    for row in j.pending() {
        j.commit(&mut lib, &row, input())?;
    }
    j.finish(&Default::default())?;
    assert_eq!(lib.scan()?.assets.len(), 3);
    let changed = lib.root.join(&rows[2].path).join("_cover.png");
    fs::write(&changed, b"edited")?;
    tasks::Task::undo(&store, &mut lib, &id)?;
    let scan = lib.scan()?;
    assert_eq!(scan.assets.len(), 1);
    assert!(scan.missing_toml_dirs.is_empty());
    assert_eq!(fs::read(local)?, b"mine");
    assert_eq!(fs::read(changed)?, b"edited");
    assert!(!lib.root.join(&rows[0].path).join("_cover.png").exists());
    assert_eq!(tasks::list(&store, &root)?[0]["done"], 1);
    assert!(tasks::Task::start(&store, &root, vec![], Some(id)).is_err());
    for row in rows {
        assert_eq!(
            fs::read(lib.root.join(row.path).join("original.zip"))?,
            b"keep"
        );
    }
    Ok(())
}
