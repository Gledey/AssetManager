use super::*;
use booth::{Import, Pending};
use std::fs;
#[cfg(windows)]
use std::os::windows::fs::MetadataExt;
use tempfile::TempDir;

#[test]
fn companion_is_only_detected_next_to_the_running_desktop() {
    let dir = TempDir::new().unwrap();
    let exe = dir.path().join("AssetManager.exe");
    assert_eq!(companion_path(&exe), None);
    let cli = dir.path().join("assetctl.exe");
    fs::write(&cli, b"").unwrap();
    assert_eq!(companion_path(&exe), None);
    fs::write(&cli, b"test").unwrap();
    assert_eq!(companion_path(&exe), Some(index_store::display(&cli)));
}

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

pub(crate) fn fixture() -> Result<(TempDir, Store)> {
    let tmp = tempfile::tempdir()?;
    let root = tmp.path().join("资源库");
    fs::create_dir(&root)?;
    let store = Store::new(tmp.path().join("data"));
    fs::create_dir(store.root_dir())?;
    store.set_root(root.to_str().unwrap())?;
    Ok((tmp, store))
}

#[test]
fn booth_links_and_local_versions() -> Result<()> {
    for url in [
        "https://booth.pm/zh-cn/items/42",
        "https://shop.booth.pm/items/42/?x=1#top",
    ] {
        assert_eq!(booth::item_id(url)?, "42");
    }
    assert_eq!(booth::item_id("https://booth.pm/items/42")?, "42");
    assert!(booth::item_id("https://notbooth.pm/items/42").is_err());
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
    lib.scan_with(())?;
    let cache = Pending::default();
    let product = cache.get_or_fetch("42", false, |_| {
        Ok(serde_json::from_value(serde_json::json!({
            "name":"外套","shop":{"name":"店铺"},"category":{"name":"3D Clothing"},
            "url":"https://shop.booth.pm/items/42","is_adult":true,
            "tags":[{"name":" 外套 "},{"name":"VRChat"},{"name":"外套"},{"name":""}],
            "images":[{"original":"https://example.com/first.png"}]
        }))?)
    })?;
    let preview = product.preview("42");
    assert_eq!(preview.tags, ["外套", "VRChat"]);
    assert_eq!(preview.booth_category, "3D Clothing");
    assert_eq!(preview.name, "外套");
    assert_eq!(preview.author, "店铺");
    assert_eq!(preview.item_id, "42");
    assert_eq!(preview.url, "https://shop.booth.pm/items/42");
    assert!(preview.has_cover && preview.is_adult && preview.published_at.is_empty());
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
    let index = store.root_dir().join("tree_index.json");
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
fn direct_meta_is_bounded_and_never_descends() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let dir = tmp.path().join("asset");
    fs::create_dir(&dir)?;
    let marker = dir.join(metadata::MARKER);
    fs::write(&marker, "\u{feff}alias = '中文备注'\ndescription = '我的简介'")?;
    let (_, info) = metadata::read_direct_meta(&dir).unwrap();
    assert_eq!(info.alias, "中文备注");
    assert_eq!(info.description, "我的简介");
    assert!(metadata::read_direct_meta(tmp.path()).is_none());
    assert!(metadata::read_direct_meta(&marker).is_none());
    fs::write(&marker, "[invalid")?;
    assert!(metadata::read_direct_meta(&dir).is_none());
    fs::write(&marker, vec![b' '; 256 * 1024 + 1])?;
    assert!(metadata::read_direct_meta(&dir).is_none());
    Ok(())
}

#[test]
fn unpack_external_directory_and_recycle_only_after_publish() -> Result<()> {
    let (tmp, store) = fixture()?;
    let mut lib = store.library()?;
    let folder = tmp.path().join("Pack_v3");
    fs::create_dir_all(folder.join("nested"))?;
    fs::write(folder.join("nested/v9.zip"), "nested")?;
    let path = folder.to_string_lossy().into_owned();
    assert_eq!(version::detect_external(std::slice::from_ref(&path)), "3");
    let input = |name: &str, sources| CreateAssetInput {
        sources,
        fields: UpdateAssetInput { name: Some(name.into()), ..Default::default() },
        ..Default::default()
    };
    let file = tmp.path().join("single.zip");
    fs::write(&file, "data")?;
    let single = file.to_string_lossy().into_owned();
    let rel = lib.create_asset(input("Single", vec![single.clone()]))?;
    assert!(lib.root.join(rel).join("single.zip").is_file());
    let rel = lib.create_asset(input("Mixed", vec![single, path.clone()]))?;
    assert!(lib.root.join(&rel).join("Pack_v3/nested/v9.zip").is_file());
    assert!(lib.root.join(rel).join("single.zip").is_file());
    let mut request = input("Unpacked", vec![path]);
    request.delete_sources = true;
    let target = lib.root.join("Unpacked");
    let result = Pending::default().create_with_recycle(
        &mut lib, request, |_, _| unreachable!(), |source| {
            assert_eq!(source, folder.canonicalize()?);
            assert!(target.join("nested/v9.zip").is_file());
            assert!(!target.join("Pack_v3").exists());
            fs::rename(source, tmp.path().join("recycled"))?;
            Ok(())
        },
    )?;
    assert!(result.source_delete_failures.is_empty());
    assert!(!folder.exists());
    Ok(())
}

#[test]
fn unpack_booth_refreshes_remote_fields_but_inherits_personal_data() -> Result<()> {
    let (tmp, store) = fixture()?;
    let mut lib = store.library()?;
    let folder = tmp.path().join("source");
    fs::create_dir(&folder)?;
    let source = folder.to_string_lossy().into_owned();
    fs::write(folder.join("file_v2.3.zip"), "body")?;
    assert_eq!(version::detect_external(std::slice::from_ref(&source)), "2.3");
    fs::rename(folder.join("file_v2.3.zip"), folder.join("file.zip"))?;
    fs::write(folder.join("_cover.jpg"), "old")?;
    fs::write(folder.join("desktop.ini"), "old ini")?;
    fs::write(folder.join("_meta.toml"), r#"name = "Old" # keep this
url = "https://booth.pm/items/42"
author = "Old"
version = "7.1"
cover = "_cover.jpg"
alias = "我的备注"
description = "个人说明"
created_at = "2021-01-01T00:00:00Z"
custom = 27
[[extra_urls]]
url = "https://example.org"
"#)?;
    let cache = Pending::default();
    cache.get_or_fetch("42", false, |_| Ok(serde_json::from_value(serde_json::json!({
        "name":"New", "shop":{"name":"Shop"}, "url":"https://booth.pm/items/42",
        "images":[{"original":"https://example.org/cover.png"}], "tags":["tag"]
    }))?))?;
    let result = cache.import(&mut lib, Import {
        item_id: "42".into(), category: String::new(), sources: vec![source],
        existing_rel_path: None, existing_is_dir: None, version_source: None, delete_sources: false,
    }, |_, root| booth::save_image(&b"\x89PNG\r\n\x1a\nfresh"[..], root))?;
    let dir = lib.root.join(&result.rel_path);
    assert!(dir.join("file.zip").is_file() && !dir.join("source").exists());
    assert!(!dir.join("_cover.jpg").exists());
    assert!(fs::read(dir.join("_cover.png"))?.ends_with(b"fresh"));
    assert_ne!(fs::read_to_string(dir.join("desktop.ini")).ok().as_deref(), Some("old ini"));
    let text = fs::read_to_string(dir.join("_meta.toml"))?;
    assert!(text.contains("# keep this"));
    let doc: toml_edit::DocumentMut = text.parse()?;
    assert_eq!(doc["custom"].as_integer(), Some(27));
    assert_eq!(doc["cover"].as_str(), Some("_cover.png"));
    let detail = lib.get_asset_detail(&result.rel_path)?;
    assert_eq!(detail.extra_urls.len(), 1);
    let a = detail.asset;
    assert_eq!(a.name, "New");
    assert_eq!(a.author, "Shop");
    assert_eq!(a.tags, ["tag"]);
    assert_eq!(a.version, "7.1");
    assert_eq!(a.alias, "我的备注");
    assert_eq!(a.description, "个人说明");
    assert_eq!(a.created_at, "2021-01-01T00:00:00Z");
    Ok(())
}

#[test]
fn fallback_cover_does_not_overwrite_a_loose_source() -> Result<()> {
    let (tmp, store) = fixture()?;
    let mut lib = store.library()?;
    let folder = tmp.path().join("Pack");
    fs::create_dir(&folder)?;
    fs::write(folder.join("_meta.toml"), "cover = 'photo.png'")?;
    fs::write(folder.join("photo.png"), "fallback")?;
    let loose = tmp.path().join("photo.png");
    fs::write(&loose, "explicit")?;
    let rel = lib.create_asset(CreateAssetInput {
        sources: vec![index_store::display(&folder), index_store::display(&loose)],
        fields: UpdateAssetInput { name: Some("Mixed".into()), ..Default::default() },
        ..Default::default()
    })?;
    let dir = lib.root.join(rel);
    assert_eq!(fs::read_to_string(dir.join("photo.png"))?, "explicit");
    assert_eq!(fs::read_to_string(dir.join("Pack/photo.png"))?, "fallback");
    Ok(())
}

#[test]
fn same_product_records_prefer_version_source_and_fill_only_gaps() -> Result<()> {
    let (tmp, store) = fixture()?;
    let mut lib = store.library()?;
    let mut sources = Vec::new();
    for (name, id) in [("A", 42), ("B", 42), ("C", 77)] {
        let folder = tmp.path().join(name);
        fs::create_dir(&folder)?;
        let extra = if name == "B" {
            "created_at = '2022-01-01T00:00:00Z'\ndescription = ''"
        } else {
            "created_at = '2020-01-01T00:00:00Z'\ndescription = 'details'"
        };
        fs::write(folder.join("_meta.toml"), format!(
            "url = 'https://booth.pm/items/{id}'\nalias = '{name}'\n{extra}\n[[extra_urls]]\nurl='same'\n[[extra_urls]]\nurl='{name}'"
        ))?;
        sources.push(folder.to_string_lossy().into_owned());
    }
    for (count, name) in [(2, "Pair"), (3, "Mixed")] {
        let rel = lib.create_asset(CreateAssetInput {
            version_source: Some(sources[1].clone()), sources: sources[..count].to_vec(),
            fields: UpdateAssetInput { name: Some(name.into()), ..Default::default() },
            ..Default::default()
        })?;
        let detail = lib.get_asset_detail(&rel)?;
        if count == 2 {
            assert_eq!(detail.asset.alias, "B");
            assert_eq!(detail.asset.description, "details");
            assert_eq!(detail.asset.created_at, "2020-01-01T00:00:00Z");
            assert_eq!(detail.extra_urls.len(), 3);
        } else {
            assert!(detail.asset.alias.is_empty() && detail.extra_urls.is_empty());
        }
    }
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
    let a = lib.scan_with(())?.assets.pop().unwrap();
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
        let index = store.root_dir().join("tree_index.json");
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
    let first = lib.scan_with(())?;
    assert!(
        first.untracked_dirs.len() == 1
            && !first.untracked_dirs[0].is_dir
            && first.assets.len() == 1
            && first.assets[0].item_count == 1
    );
    fs::remove_file(dir.join("_meta.toml"))?;
    fs::create_dir(lib.root.join("忽略"))?;
    fs::create_dir(lib.root.join("新分类"))?;
    let diff = lib.scan_with(())?;
    assert_eq!(diff.untracked_dirs.len(), 3);
    lib.ignore_dirs(&["忽略".into(), "分类/散件_v2.zip".into()])?;
    assert_eq!(lib.scan_with(())?.ignored_count, 2);
    lib.clear_ignored()?;
    assert_eq!(lib.scan_with(())?.untracked_dirs.len(), 3);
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
        let index = store.root_dir().join("tree_index.json");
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
    let next = store.library()?.scan_with(())?;
    assert!(next.untracked_dirs.is_empty() && next.tree.categories.contains_key("新分类"));
    assert_eq!(next.missing_toml_dirs, ["分类/外套"]);
    Ok(())
}

#[test]
fn core_roundtrip_preserves_explicit_and_legacy_numbered_categories() -> Result<()> {
    let (_tmp, store) = fixture()?;
    let mut lib = store.library()?;
    let explicit = "1234567 category";
    let legacy = "2345678 old";
    for dir in [explicit, legacy, "single"] {
        fs::create_dir(lib.root.join(dir))?;
        fs::write(lib.root.join(dir).join("one.zip"), "data")?;
    }
    // Neither first scan nor a later refresh may fold single packages in Core.
    let first = lib.scan_with(())?;
    assert_eq!(first.tree.categories.len(), 3);
    let index = store.root_dir().join("tree_index.json");
    let mut saved: serde_json::Value = serde_json::from_slice(&fs::read(&index)?)?;
    saved["tree"]["categories"][explicit]["explicit"] = true.into();
    assert!(saved["tree"]["categories"][legacy]
        .get("explicit")
        .is_none());
    fs::write(&index, serde_json::to_vec(&saved)?)?;
    fs::create_dir_all(lib.root.join("untracked/3456789 nested"))?;
    fs::create_dir(lib.root.join("4567890 new"))?;
    let mut current = store.library()?;
    let scan = current.scan_with(())?;
    assert!(scan.untracked_dirs.iter().all(|d| d.folder_id.is_none()));
    assert!(scan
        .untracked_dirs
        .iter()
        .any(|d| d.rel_path == "untracked"));
    assert!(scan
        .untracked_dirs
        .iter()
        .any(|d| d.rel_path == "4567890 new"));
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(&fs::read(index)?)?,
        saved
    );
    Ok(())
}

#[test]
fn store_scopes_data_and_rejects_stale_libraries() -> Result<()> {
    let (tmp, store) = fixture()?;
    let base = store.root_dir();
    for id in ["my-mod_2", "_local", &"a".repeat(64)] {
        assert_eq!(
            store.extension_data_dir(id)?,
            base.join("extensions").join(id)
        );
    }
    assert!(!base.join("extensions").exists());
    for id in [
        "",
        "-bad",
        "Upper",
        "two words",
        "模块",
        "a.b",
        "../escape",
        r"a",
        "C:",
        &"a".repeat(65),
    ] {
        assert!(store.extension_data_dir(id).is_err(), "{id}");
    }
    assert_eq!(store.scoped_data_dir("tasks")?, base.join("tasks"));
    for name in [
        "",
        ".",
        "..",
        "../x",
        "a/b",
        r"a",
        "C:",
        "nul",
        "config.toml",
        "TREE_INDEX.JSON",
        "Extensions",
        "extensions.",
        "config.toml ",
    ] {
        assert!(store.scoped_data_dir(name).is_err(), "{name}");
    }
    let root = store.get_root()?.unwrap();
    store.library_for(&root)?;
    let other = tmp.path().join("另一个库");
    fs::create_dir(&other)?;
    store.set_root(other.to_str().unwrap())?;
    assert!(store.library_for(&root).is_err());
    Ok(())
}

#[test]
fn in_place_rejects_nested_assets_and_ignored_descendants() -> Result<()> {
    let (_tmp, store) = fixture()?;
    let mut lib = store.library()?;
    let outer = lib.root.join("outer");
    fs::create_dir_all(outer.join("a/b"))?;
    let nested = outer.join("a/b/_meta.toml");
    fs::write(&nested, "# keep")?;
    assert!(lib.adopt_dir_in_place("outer", Default::default()).is_err());
    assert_eq!(fs::read_to_string(&nested)?, "# keep");
    fs::remove_file(nested)?;
    lib.index.ignored.insert("outer/a/b".into());
    assert!(lib.adopt_dir_in_place("outer", Default::default()).is_err());
    assert!(!outer.join("_meta.toml").exists());
    Ok(())
}

#[test]
fn in_place_preserves_local_cover_and_explicit_version() -> Result<()> {
    let (_tmp, store) = fixture()?;
    let mut lib = store.library()?;
    let dir = lib.root.join("local");
    fs::create_dir(&dir)?;
    fs::write(dir.join("cover.png"), b"mine")?;
    let result = lib.adopt_dir_in_place(
        "local",
        UpdateAssetInput {
            version: Some("chosen".into()),
            cover_path: Some("unused.jpg".into()),
            ..Default::default()
        },
    )?;
    assert!(result.cover.is_none());
    assert_eq!(lib.get_asset_detail("local")?.asset.version, "chosen");
    lib.unadopt_dir_in_place("local", None, |_, cover| {
        assert!(cover.is_none());
        Ok(())
    })?;
    assert_eq!(fs::read(dir.join("cover.png"))?, b"mine");
    Ok(())
}

#[test]
fn in_place_verifies_before_removing_only_created_files() -> Result<()> {
    let (tmp, store) = fixture()?;
    let mut lib = store.library()?;
    let dir = lib.root.join("coat");
    fs::create_dir(&dir)?;
    fs::write(dir.join("coat_v2.3.zip"), b"original")?;
    let source = tmp.path().join("sample.PNG");
    fs::write(&source, b"image")?;
    let asset = lib.adopt_dir_in_place(
        "coat",
        UpdateAssetInput {
            cover_path: Some(source.to_string_lossy().into_owned()),
            ..Default::default()
        },
    )?;
    assert_eq!(asset.dir, dir);
    assert_eq!(asset.marker, dir.join("_meta.toml"));
    let (name, file) = asset.cover.unwrap();
    assert_eq!(name, "_cover.png");
    assert_eq!(file, dir.join(&name));
    assert_eq!(lib.scan_with(())?.assets[0].version, "2.3");
    let index = store.root_dir().join("tree_index.json");
    let before = fs::read(&index)?;
    let marker = fs::read(&asset.marker)?;
    for invalid in ["../_cover.png", "cover.png", "_cover.txt", "_cover.a.png"] {
        assert!(lib
            .unadopt_dir_in_place("coat", Some(invalid), |_, _| panic!("invalid path"))
            .is_err());
    }
    let mut called = false;
    assert!(lib
        .unadopt_dir_in_place("coat", Some(&name), |path, cover| {
            called = true;
            assert_eq!(path, asset.marker);
            assert_eq!(cover, Some(file.as_path()));
            anyhow::bail!("changed")
        })
        .is_err());
    assert!(called);
    assert_eq!(fs::read(&index)?, before);
    assert_eq!(fs::read(&asset.marker)?, marker);
    assert_eq!(fs::read(&file)?, b"image");
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        let lock =
            |path: &std::path::Path| fs::OpenOptions::new().read(true).share_mode(1).open(path);
        let locked_index = lock(&index)?;
        assert!(lib
            .unadopt_dir_in_place("coat", Some(&name), |_, _| Ok(()))
            .is_err());
        assert!(lib.index.tree.assets.contains("coat"));
        assert_eq!(fs::read(&asset.marker)?, marker);
        drop(locked_index);
        let _lock = lock(&file)?;
        assert!(lib
            .unadopt_dir_in_place("coat", Some(&name), |_, _| Ok(()))
            .is_err());
        assert_eq!(fs::read(&asset.marker)?, marker);
        assert_eq!(fs::read(&index)?, before);
        assert!(lib.index.tree.assets.contains("coat"));
    }
    lib.unadopt_dir_in_place("coat", Some(&name), |_, _| Ok(()))?;
    assert!(!asset.marker.exists() && !file.exists());
    assert!(!store.library()?.index.tree.assets.contains("coat"));
    assert_eq!(fs::read(dir.join("coat_v2.3.zip"))?, b"original");

    // Undoing an in-place adoption before the first rescan skips rewriting tree_index.json.
    let unindexed = lib.adopt_dir_in_place("coat", UpdateAssetInput::default())?;
    let saved = fs::read(&index)?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        let _lock = fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(&index)?;
        lib.unadopt_dir_in_place("coat", None, |_, _| Ok(()))?;
    }
    #[cfg(not(windows))]
    lib.unadopt_dir_in_place("coat", None, |_, _| Ok(()))?;
    assert!(!unindexed.marker.exists());
    assert_eq!(fs::read(&index)?, saved);
    Ok(())
}

#[test]
fn scan_policies_compose_in_declaration_order() {
    use scanner::{Discovery, ScanPolicy};
    use std::path::Path;
    struct A;
    struct B;
    impl ScanPolicy for A {
        const PROBE_DEPTH: u8 = 2;
        fn folder_id(&self, path: &Path) -> Option<String> {
            path.ends_with("both").then(|| "first".into())
        }
        fn boundary(&self, name: &str, _: bool) -> bool {
            name == "file"
        }
        fn regroup(&self) -> bool {
            true
        }
    }
    impl ScanPolicy for B {
        const PROBE_DEPTH: u8 = 4;
        fn folder_id(&self, _: &Path) -> Option<String> {
            Some("second".into())
        }
        fn boundary(&self, _: &str, directory: bool) -> bool {
            directory
        }
        fn single_package(&self, _: &[Discovery]) -> bool {
            true
        }
    }
    assert_eq!(<(A, B)>::PROBE_DEPTH, 4);
    assert_eq!(<(B, A)>::PROBE_DEPTH, 4);
    let policy = (A, B);
    assert_eq!(
        policy.folder_id(Path::new("both")).as_deref(),
        Some("first")
    );
    assert_eq!(
        policy.folder_id(Path::new("other")).as_deref(),
        Some("second")
    );
    assert!(policy.boundary("file", false) && policy.boundary("other", true));
    assert!(!policy.boundary("other", false));
    assert!(policy.regroup() && policy.single_package(&[]));
}

mod group_adoption {
    use super::*;

    fn input(name: &str) -> CreateAssetInput {
        CreateAssetInput {
            category_rel_path: "Wear".into(),
            fields: UpdateAssetInput {
                name: Some(name.into()),
                url: Some("https://booth.pm/items/42".into()),
                ..Default::default()
            },
            ..Default::default()
        }
    }

    #[test]
    fn single_directory_moves_without_wrapper_and_preserves_cover() -> Result<()> {
        let (_tmp, store) = fixture()?;
        let mut lib = store.library()?;
        let dir = lib.root.join("old");
        fs::create_dir(&dir)?;
        fs::write(dir.join("cover.png"), "local")?;
        fs::write(dir.join("A_v2.1.zip"), "body")?;
        let mut data = input("Dress");
        data.fields.cover_path = Some("unused.png".into());
        let rel = lib.adopt_existing_group(&["old".into()], data, None)?;
        assert_eq!(rel, "Wear/Dress");
        assert!(!dir.exists());
        assert_eq!(fs::read(lib.root.join(&rel).join("cover.png"))?, b"local");
        assert!(lib.root.join(&rel).join("A_v2.1.zip").is_file());
        assert_eq!(lib.get_asset_detail(&rel)?.asset.version, "2.1");
        Ok(())
    }

    #[test]
    fn file_and_mixed_group_move_into_one_marker_and_rollback_on_failure() -> Result<()> {
        let (_tmp, store) = fixture()?;
        let mut lib = store.library()?;
        fs::write(lib.root.join("loose.zip"), "original")?;
        lib.adopt_existing_group(&["loose.zip".into()], input("One"), None)?;
        assert!(lib.root.join("Wear/One/loose.zip").is_file());
        assert!(!lib.root.join("loose.zip").exists());
        fs::create_dir(lib.root.join("extras"))?;
        fs::write(lib.root.join("extras/file.txt"), "keep")?;
        fs::write(lib.root.join("Pack_v3.2.zip"), "pack")?;
        let rels = ["extras".into(), "Pack_v3.2.zip".into()];
        lib.index.tree.assets.insert("extras".into());
        let before = serde_json::to_vec(&lib.index)?;
        assert!(lib.adopt_existing_group(&rels, input("One"), None).is_err());
        assert_eq!(serde_json::to_vec(&lib.index)?, before);
        assert_eq!(fs::read(lib.root.join("extras/file.txt"))?, b"keep");
        assert_eq!(fs::read(lib.root.join("Pack_v3.2.zip"))?, b"pack");
        assert!(lib
            .adopt_existing_group(&rels, input("New"), Some("invalid"))
            .is_err());
        let rel = lib.adopt_existing_group(&rels, input("New"), Some("Pack_v3.2.zip"))?;
        assert_eq!(lib.get_asset_detail(&rel)?.asset.version, "3.2");
        let target = lib.root.join(rel);
        assert!(target.join("extras/file.txt").exists() && target.join("Pack_v3.2.zip").exists());
        assert!(!target.join("extras/_meta.toml").exists());
        assert!(!lib.index.tree.assets.contains("extras"));
        Ok(())
    }

    #[test]
    fn rejects_nested_marker_duplicates_and_self_targets() -> Result<()> {
        let (_tmp, store) = fixture()?;
        let mut lib = store.library()?;
        fs::create_dir_all(lib.root.join("Wear/sub"))?;
        assert!(lib
            .adopt_existing_group(&["Wear".into()], input("x"), None)
            .is_err());
        assert!(lib
            .group_sources(&["Wear".into(), "wear".into()], "", None)
            .is_err());
        fs::write(lib.root.join("Wear/sub/_meta.toml"), "keep")?;
        assert!(lib.group_sources(&["Wear".into()], "Other", None).is_err());
        Ok(())
    }
}

mod merges {
    use super::*;
    use crate::merge::{
        ConflictAction::{self, *},
        MergeRequest,
    };
    use std::path::{Path, PathBuf};

    fn setup() -> Result<(TempDir, Library, PathBuf)> {
        let (tmp, store) = fixture()?;
        let lib = store.library()?;
        let dir = lib.root.join("Dress");
        fs::create_dir(&dir)?;
        fs::write(
            dir.join("_meta.toml"),
            r#"# keep
name = "Dress"
url = "https://booth.pm/items/42"
version = "1.0" # hand edited
cover = "photo.png"
tags = ["VRChat"]
alias = "备注"
description = "简介"
[custom]
key = 42
"#,
        )?;
        fs::write(dir.join("photo.png"), "image")?;
        Ok((tmp, lib, dir))
    }

    fn file(tmp: &TempDir, rel: &str) -> Result<String> {
        let path = tmp.path().join(rel);
        fs::create_dir_all(path.parent().unwrap())?;
        fs::write(&path, rel)?;
        Ok(path.to_str().unwrap().into())
    }

    fn plan(
        lib: &mut Library,
        sources: Vec<String>,
        actions: &[ConflictAction],
    ) -> Result<MergeRequest> {
        let merge::MergeCheck::External(conflicts) =
            lib.check_merge_conflicts("Dress", "42", &sources, false)?
        else {
            unreachable!()
        };
        Ok(MergeRequest {
            root: lib.index.library_root.clone(),
            asset_rel_path: "Dress".into(),
            item_id: "42".into(),
            resolutions: conflicts
                .iter()
                .zip(actions)
                .map(|(c, a)| (c.source.clone(), *a))
                .collect(),
            sources,
            conflicts,
            version_source: None,
            delete_sources: false,
            in_library: false,
            source_stamps: vec![],
        })
    }

    fn move_plan(
        lib: &mut Library,
        paths: &[&str],
        actions: &[ConflictAction],
    ) -> Result<MergeRequest> {
        let sources = paths.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let merge::MergeCheck::Library {
            conflicts,
            source_stamps,
        } = lib.check_merge_conflicts("Dress", "42", &sources, true)?
        else {
            unreachable!()
        };
        Ok(MergeRequest {
            root: lib.index.library_root.clone(),
            item_id: "42".into(),
            asset_rel_path: "Dress".into(),
            resolutions: conflicts
                .iter()
                .zip(actions)
                .map(|(c, a)| (c.source.clone(), *a))
                .collect(),
            sources,
            conflicts,
            source_stamps,
            delete_sources: false,
            in_library: true,
            version_source: None,
        })
    }

    #[test]
    fn move_merge_checks_stamps_and_keeps_skips() -> Result<()> {
        let (tmp, mut lib, dir) = setup()?;
        let paths = ["A.zip", "B.zip", "C.zip", "D_v4.2.zip"];
        for path in paths {
            fs::write(lib.root.join(path), "new")?;
            if path != "D_v4.2.zip" {
                fs::write(dir.join(path), "old")?;
            }
        }
        assert!(move_plan(&mut lib, &["Dress"], &[]).is_err());
        let actions = [Overwrite, Skip, Rename];
        let req = move_plan(&mut lib, &paths, &actions)?;
        fs::write(lib.root.join("D_v4.2.zip"), "changed")?;
        assert!(lib.merge_into_asset(req, never).is_err());
        let mut req = move_plan(&mut lib, &paths, &actions)?;
        req.delete_sources = true;
        assert!(lib.merge_into_asset(req, never).is_err());
        let req = move_plan(&mut lib, &paths, &actions)?;
        let result = lib.merge_into_asset(req, |p| {
            fs::rename(p, tmp.path().join("recycled"))?;
            Ok(())
        })?;
        assert_eq!(fs::read(tmp.path().join("recycled"))?, b"old");
        assert_eq!(fs::read(dir.join("A.zip"))?, b"new");
        assert_eq!(result.skipped, ["B.zip"]);
        assert!(lib.root.join("B.zip").exists());
        assert_eq!(fs::read(dir.join("C (1).zip"))?, b"new");
        assert!(!lib.root.join("D_v4.2.zip").exists());
        assert_eq!(lib.get_asset_detail("Dress")?.asset.version, "4.2");
        Ok(())
    }

    fn never(_: &Path) -> Result<()> {
        panic!("unexpected recycle")
    }

    #[test]
    fn merge_protects_metadata_cover_links_and_library_boundaries() -> Result<()> {
        let (tmp, mut lib, dir) = setup()?;
        for name in [
            "_META.toml",
            "_COVER.png",
            "_cover.xyz",
            "desktop.ini",
            "PHOTO.PNG",
        ] {
            assert!(plan(&mut lib, vec![file(&tmp, name)?], &[]).is_err());
        }
        for path in [
            dir.clone(),
            tmp.path().into(),
            PathBuf::from("relative.zip"),
        ] {
            assert!(plan(&mut lib, vec![path.to_string_lossy().into_owned()], &[]).is_err());
        }
        assert!(plan(&mut lib, vec![], &[]).is_err());
        let path = file(&tmp, "ok.zip")?;
        assert!(lib
            .check_merge_conflicts("../Dress", "42", std::slice::from_ref(&path), false)
            .is_err());
        assert!(lib
            .check_merge_conflicts("Dress", "99", std::slice::from_ref(&path), false)
            .is_err());
        let alias = tmp.path().join("link.zip");
        #[cfg(windows)]
        let link = std::os::windows::fs::symlink_file;
        #[cfg(not(windows))]
        let link = std::os::unix::fs::symlink;
        match link(&path, &alias) {
            Ok(()) => {
                assert!(plan(&mut lib, vec![alias.to_str().unwrap().into()], &[]).is_err());
                link(&path, &dir.join("ok.zip"))?;
                let request = plan(&mut lib, vec![path], &[Overwrite])?;
                assert!(lib.merge_into_asset(request, never).is_err());
            }
            #[cfg(windows)]
            Err(e) if e.raw_os_error() == Some(1314) => eprintln!("symlink privilege unavailable"),
            Err(e) => return Err(e.into()),
        }
        Ok(())
    }

    #[cfg(windows)]
    #[test]
    fn merge_rejects_junctions_without_symlink_privilege() -> Result<()> {
        let (tmp, mut lib, dir) = setup()?;
        for parent in [tmp.path(), dir.as_path()] {
            fs::create_dir(parent.join("real"))?;
            let status = std::process::Command::new("cmd.exe")
                .current_dir(parent)
                .args(["/D", "/C", "mklink", "/J", "junction", "real"])
                .output()?;
            ensure!(status.status.success(), "无法创建测试联接");
        }
        assert!(plan(
            &mut lib,
            vec![tmp.path().join("junction").to_string_lossy().into_owned()],
            &[]
        )
        .is_err());
        fs::write(tmp.path().join("real/_meta.toml"), "alias='linked'")?;
        assert!(metadata::read_direct_meta(&tmp.path().join("junction")).is_none());
        let junction = lib.root.join("alias");
        assert!(std::process::Command::new("cmd.exe")
            .args(["/D", "/C", "mklink", "/J"])
            .arg(&junction)
            .arg(&dir)
            .output()?
            .status
            .success());
        assert!(move_plan(&mut lib, &["alias"], &[]).is_err());
        assert!(lib.group_sources(&["alias".into()], "", None).is_err());
        let source = file(&tmp, "incoming/junction")?;
        let request = plan(&mut lib, vec![source], &[Overwrite])?;
        assert!(lib.merge_into_asset(request, never).is_err());
        assert!(dir.join("real").is_dir());
        Ok(())
    }

    #[test]
    fn unpack_merge_resolves_children_and_keeps_parent_on_skip() -> Result<()> {
        let (tmp, mut lib, dir) = setup()?;
        let folder = tmp.path().join("Pack");
        let marker = dir.join("_meta.toml");
        let original = fs::read_to_string(&marker)?.replace("备注", "").replace("简介", "");
        fs::write(&marker, &original)?;
        for name in ["a.zip", "b.zip", "c_v9.zip"] {
            file(&tmp, &format!("Pack/{name}"))?;
            fs::write(dir.join(name), "old")?;
        }
        fs::write(folder.join("_meta.toml"), "alias='other'\ndescription='other'")?;
        fs::write(folder.join("_cover.png"), "other")?;
        fs::write(folder.join("photo.png"), "other")?;
        let mut req = plan(&mut lib, vec![folder.to_string_lossy().into_owned()],
            &[Overwrite, Rename, Skip])?;
        assert_eq!(req.conflicts.len(), 3);
        assert_eq!(Path::new(&req.conflicts[0].source).file_name().unwrap(), "a.zip");
        req.delete_sources = true;
        let result = lib.merge_into_asset(req, |p| {
            assert_eq!(p, dir.join("a.zip"));
            fs::rename(p, tmp.path().join("old"))?;
            Ok(())
        })?;
        assert_eq!(result.skipped.len(), 1);
        assert!(folder.join("c_v9.zip").is_file());
        assert_eq!(fs::read_to_string(dir.join("a.zip"))?, "Pack/a.zip");
        assert!(dir.join("b (1).zip").is_file());
        assert_eq!(fs::read_to_string(dir.join("c_v9.zip"))?, "old");
        assert_eq!(fs::read_to_string(marker)?, original);
        assert_eq!(fs::read_to_string(dir.join("photo.png"))?, "image");
        assert!(!dir.join("_cover.png").exists());
        Ok(())
    }

    #[test]
    fn marked_external_merge_preserves_target_bytes_even_with_new_version() -> Result<()> {
        for mixed in [false, true] {
            let (tmp, mut lib, dir) = setup()?;
            let marker = fs::read(dir.join("_meta.toml"))?;
            let cover = fs::read(dir.join("photo.png"))?;
            let folder = tmp.path().join("Pack_v9.0");
            fs::create_dir(&folder)?;
            fs::write(folder.join("_meta.toml"), "version = '9.0'")?;
            fs::write(folder.join("_cover.jpg"), "source cover")?;
            fs::write(folder.join("model_v9.0.zip"), "new")?;
            let mut sources = vec![folder.to_string_lossy().into_owned()];
            if mixed {
                sources.push(file(&tmp, "extra_v8.zip")?);
            }
            let request = plan(&mut lib, sources, &[])?;
            lib.merge_into_asset(request, never)?;
            let body = if mixed { "Pack_v9.0/model_v9.0.zip" } else { "model_v9.0.zip" };
            assert_eq!(fs::read_to_string(dir.join(body))?, "new");
            assert_eq!(fs::read(dir.join("_meta.toml"))?, marker);
            assert_eq!(fs::read(dir.join("photo.png"))?, cover);
            assert!(!dir.join("_cover.jpg").exists());
        }
        Ok(())
    }

    #[test]
    fn unpack_merge_recycles_whole_folder_and_detects_version() -> Result<()> {
        let (tmp, mut lib, dir) = setup()?;
        let folder = tmp.path().join("Pack_v4");
        let source = folder.to_string_lossy().into_owned();
        fs::create_dir(&folder)?;
        assert!(plan(&mut lib, vec![source.clone()], &[]).is_err());
        file(&tmp, "Pack_v4/model.zip")?;
        let mut req = plan(&mut lib, vec![source.clone()], &[])?;
        req.version_source = Some(source);
        req.delete_sources = true;
        let result = lib.merge_into_asset(req, |path| {
            assert_eq!(path, folder.canonicalize()?);
            fs::rename(path, tmp.path().join("recycled"))?;
            Ok(())
        })?;
        assert!(result.source_delete_failures.is_empty() && !folder.exists());
        assert!(dir.join("model.zip").is_file());
        assert_eq!(lib.get_asset_detail("Dress")?.asset.version, "4");
        Ok(())
    }

    #[test]
    fn merge_only_updates_a_detected_version() -> Result<()> {
        let (tmp, mut lib, dir) = setup()?;
        let marker = dir.join("_meta.toml");
        let original = fs::read_to_string(&marker)?;
        file(&tmp, "Textures/map.png")?;
        let sources = vec![
            tmp.path().join("Textures").to_str().unwrap().into(),
            file(&tmp, "base.zip")?,
        ];
        let request = plan(&mut lib, sources, &[])?;
        let result = lib.merge_into_asset(request, never)?;
        assert_eq!(result.added, ["Textures", "base.zip"]);
        assert!(dir.join("Textures/map.png").is_file());
        assert_eq!(fs::read_to_string(&marker)?, original);
        let mut req = plan(
            &mut lib,
            vec![file(&tmp, "A_v2.zip")?, file(&tmp, "B_v3.1.zip")?],
            &[],
        )?;
        req.version_source = Some(req.sources[1].clone());
        lib.merge_into_asset(req, never)?;
        assert_eq!(fs::read_to_string(&marker)?, original.replace("1.0", "3.1"));
        assert_eq!(fs::read_to_string(dir.join("photo.png"))?, "image");
        Ok(())
    }

    #[test]
    fn merge_numbers_files_dotfiles_folders_and_incoming_duplicates() -> Result<()> {
        let (tmp, mut lib, dir) = setup()?;
        for n in ["FOO.ZIP", "v2.0", ".env"] {
            fs::write(dir.join(n), "old")?;
        }
        file(&tmp, "v2.0/nested")?;
        let sources = vec![
            file(&tmp, "a/foo.zip")?,
            file(&tmp, "b/foo.zip")?,
            file(&tmp, ".env")?,
            tmp.path().join("v2.0").to_str().unwrap().into(),
            file(&tmp, "a/Test")?,
            file(&tmp, "b/TEST")?,
        ];
        let req = plan(&mut lib, sources, &[Rename; 5])?;
        assert_eq!(req.conflicts[0].existing_name, "FOO.ZIP");
        assert!(req.conflicts[3].incoming_is_dir);
        assert!(req.conflicts[4].existing_stamp.is_none());
        let merged = lib.merge_into_asset(req, never)?;
        assert_eq!(merged.renamed.len(), 5);
        for n in [
            "foo (1).zip",
            "foo (2).zip",
            ".env (1)",
            "v2.0 (1)/nested",
            "Test",
            "TEST (1)",
        ] {
            assert!(dir.join(n).is_file(), "{n}");
        }
        assert_eq!(fs::read_to_string(dir.join("FOO.ZIP"))?, "old");
        Ok(())
    }

    #[test]
    fn merge_skip_never_recycles_or_changes_selected_version() -> Result<()> {
        let (tmp, mut lib, dir) = setup()?;
        let old = dir.join("Item_v9.zip");
        fs::write(&old, "old")?;
        let skipped = file(&tmp, "Item_v9.zip")?;
        let added = file(&tmp, "Item_v8.zip")?;
        let mut req = plan(&mut lib, vec![skipped.clone(), added.clone()], &[Skip])?;
        req.version_source = Some(skipped.clone());
        req.delete_sources = true;
        let result = lib.merge_into_asset(req, |path| {
            assert_eq!(path, fs::canonicalize(&added)?);
            ensure!(dir.join("Item_v8.zip").is_file());
            fs::rename(path, tmp.path().join("recycled"))?;
            Ok(())
        })?;
        assert!(result.source_delete_failures.is_empty());
        assert_eq!(result.skipped, [skipped.clone()]);
        assert!(Path::new(&skipped).exists() && !Path::new(&added).exists());
        assert_eq!(fs::read_to_string(old)?, "old");
        assert_eq!(lib.get_asset_detail("Dress")?.asset.version, "1.0");
        Ok(())
    }

    #[test]
    fn merge_rejects_stale_or_missing_resolutions_before_any_write() -> Result<()> {
        let (tmp, mut lib, dir) = setup()?;
        let sources = vec![file(&tmp, "first")?, file(&tmp, "second")?];
        let stale = plan(&mut lib, sources.clone(), &[])?;
        fs::write(dir.join("second"), "old")?;
        assert!(lib.merge_into_asset(stale, never).is_err());
        let request = plan(&mut lib, sources.clone(), &[])?;
        assert!(lib.merge_into_asset(request, never).is_err());
        let changed = plan(&mut lib, sources, &[Overwrite])?;
        fs::write(dir.join("second"), "newer")?;
        assert!(lib.merge_into_asset(changed, never).is_err());
        assert!(!dir.join("first").exists());
        assert_eq!(fs::read_to_string(dir.join("second"))?, "newer");
        Ok(())
    }

    #[test]
    fn merge_stages_before_recycling_and_reports_source_changes() -> Result<()> {
        let (tmp, mut lib, dir) = setup()?;
        let old = dir.join("Pack");
        fs::create_dir(&old)?;
        fs::write(old.join("old"), "original")?;
        let source = file(&tmp, "pack")?;
        let mut req = plan(&mut lib, vec![source.clone()], &[Overwrite])?;
        req.delete_sources = true;
        let result = lib.merge_into_asset(req, |path| {
            assert_eq!(path, old);
            fs::rename(path, tmp.path().join("recycled"))?;
            fs::write(&source, "changed during commit")?;
            Ok(())
        })?;
        assert_eq!(result.overwritten, ["Pack"]);
        assert_eq!(fs::read_to_string(old)?, "pack");
        assert_eq!(
            fs::read_to_string(tmp.path().join("recycled/old"))?,
            "original"
        );
        assert_eq!(result.source_delete_failures.len(), 1);
        assert_eq!(fs::read_to_string(source)?, "changed during commit");
        Ok(())
    }

    #[test]
    fn merge_requires_recycle_and_never_clobbers_an_occupied_path() -> Result<()> {
        let (tmp, mut lib, dir) = setup()?;
        let name = "locked.zip";
        let old = dir.join(name);
        fs::write(&old, "old")?;
        let input = file(&tmp, name)?;
        for moved in [false, true] {
            let mut request = plan(&mut lib, vec![input.clone()], &[Overwrite])?;
            request.delete_sources = true;
            assert!(lib
                .merge_into_asset(request, |path| {
                    assert_eq!(path, old);
                    ensure!(moved, "回收失败");
                    fs::rename(path, tmp.path().join("saved"))?;
                    fs::write(path, "occupied")?;
                    Ok(())
                })
                .is_err());
            assert_eq!(
                fs::read_to_string(&old)?,
                if moved { "occupied" } else { "old" }
            );
            assert!(Path::new(&input).is_file());
        }
        Ok(())
    }

    #[test]
    fn merge_same_batch_overwrite_and_failed_source_recycle() -> Result<()> {
        let (tmp, mut lib, dir) = setup()?;
        let first = file(&tmp, "a/Dress_v2.zip")?;
        let last = file(&tmp, "b/Dress_v2.zip")?;
        let mut req = plan(&mut lib, vec![first.clone(), last.clone()], &[Overwrite])?;
        req.delete_sources = true;
        let saved = tmp.path().join("old");
        let result = lib.merge_into_asset(req, |path| {
            if path == dir.join("Dress_v2.zip") {
                fs::rename(path, &saved)?;
                Ok(())
            } else {
                assert_eq!(path, fs::canonicalize(&last)?);
                anyhow::bail!("test recycle failure")
            }
        })?;
        assert_eq!(fs::read_to_string(saved)?, "a/Dress_v2.zip");
        assert_eq!(
            fs::read_to_string(dir.join("Dress_v2.zip"))?,
            "b/Dress_v2.zip"
        );
        assert_eq!(result.source_delete_failures.len(), 1);
        assert!(Path::new(&first).exists() && Path::new(&last).exists());
        assert_eq!(lib.get_asset_detail("Dress")?.asset.version, "2");
        Ok(())
    }

    #[cfg(windows)]
    #[test]
    fn merge_copy_failure_keeps_all_old_entries() -> Result<()> {
        use std::os::windows::fs::OpenOptionsExt;
        let (tmp, mut lib, dir) = setup()?;
        fs::write(dir.join("first"), "original")?;
        let locked = file(&tmp, "locked")?;
        let req = plan(
            &mut lib,
            vec![file(&tmp, "first")?, locked.clone()],
            &[Overwrite],
        )?;
        let _lock = fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&locked)?;
        assert!(lib.merge_into_asset(req, never).is_err());
        assert_eq!(fs::read_to_string(dir.join("first"))?, "original");
        assert!(!dir.join("locked").exists());
        Ok(())
    }
}

#[test]
fn export_marker_strips_created_at_losslessly_and_reimport_assigns_fresh_timestamp() -> Result<()> {
    let tmp = TempDir::new()?;
    let source = tmp.path().join("source");
    fs::create_dir(&source)?;
    let original = "\u{feff}# header comment\nname = \"Raincoat\" # keep inline\nurl = \"https://booth.pm/items/12345\"\nauthor = \"Maker\"\nversion = \"2.0\"\ncover = \"_cover.jpg\"\nis_adult = false\ncreated_at = \"2025-01-02T03:04:05.000+08:00\"\ntags = [\"VRChat\", \"Clothing\"]\nalias = \"雨衣\"\ndescription = \"用户简介\"\nschema_version = 1\n\n[[extra_urls]]\nlabel = \"文档\"\nurl = \"https://example.com/doc\"\n\n[custom]\nkeep = 7\n";
    fs::write(source.join("_meta.toml"), original)?;
    fs::write(source.join("_cover.jpg"), "cover-bytes")?;

    let exported = metadata::export_marker(&source)?;
    assert_eq!(fs::read(source.join("_meta.toml"))?, original.as_bytes());
    let text = String::from_utf8(exported)?;
    assert!(!text.contains("created_at"));
    assert!(text.contains("# header comment"));
    assert!(text.contains("# keep inline"));
    assert!(text.contains("alias = \"雨衣\""));
    assert!(text.contains("description = \"用户简介\""));
    assert!(text.contains("[[extra_urls]]"));
    assert!(text.contains("keep = 7"));

    // Importing an unpacked exported folder back should inherit personal fields and create a new created_at.
    let reimport = tmp.path().join("reimport");
    fs::create_dir(&reimport)?;
    fs::write(reimport.join("_meta.toml"), &text)?;
    fs::write(reimport.join("_cover.jpg"), "cover-bytes")?;
    let (base, imported) = metadata::read_direct_meta(&reimport).expect("exported meta readable");
    assert_eq!(imported.created_at, "");
    assert_eq!(imported.alias, "雨衣");
    assert_eq!(imported.description, "用户简介");
    assert!(imported.has_local_cover);

    let dest = tmp.path().join("imported");
    fs::create_dir(&dest)?;
    fs::write(dest.join("_cover.jpg"), "cover-bytes")?;
    metadata::write_with_base(
        &dest,
        &UpdateAssetInput {
            name: Some("Raincoat".into()),
            url: Some("https://booth.pm/items/12345".into()),
            ..Default::default()
        },
        true,
        Some(base),
    )?;
    let detail = metadata::read(&dest, "imported", true)?;
    assert!(!detail.asset.created_at.is_empty());
    assert_ne!(detail.asset.created_at, "2025-01-02T03:04:05.000+08:00");
    assert_eq!(detail.asset.alias, "雨衣");
    assert_eq!(detail.asset.description, "用户简介");
    assert_eq!(detail.extra_urls.len(), 1);
    Ok(())
}

#[test]
fn read_script_text_accepts_bounded_utf8_and_rejects_binary_links_or_oversized() -> Result<()> {
    let tmp = TempDir::new()?;
    let valid = tmp.path().join("rules.txt");
    fs::write(&valid, "\u{feff}# comment\n* => Other\n")?;
    assert_eq!(crate::read_script_text(&valid)?, "# comment\n* => Other\n");

    let exact = tmp.path().join("exact.txt");
    fs::write(&exact, vec![b'a'; 256 * 1024])?;
    assert_eq!(crate::read_script_text(&exact)?.len(), 256 * 1024);

    let too_big = tmp.path().join("big.txt");
    fs::write(&too_big, vec![b'a'; 256 * 1024 + 1])?;
    assert!(crate::read_script_text(&too_big)
        .unwrap_err()
        .to_string()
        .contains("256 KB"));

    let binary = tmp.path().join("bin.dat");
    fs::write(&binary, b"abc\0def")?;
    assert!(crate::read_script_text(&binary)
        .unwrap_err()
        .to_string()
        .contains("二进制"));

    let bad_utf8 = tmp.path().join("gbk.txt");
    fs::write(&bad_utf8, [0xff, 0xfe, 0x61])?;
    assert!(crate::read_script_text(&bad_utf8)
        .unwrap_err()
        .to_string()
        .contains("UTF-8"));

    assert!(crate::read_script_text(tmp.path()).is_err());
    assert!(crate::read_script_text(std::path::Path::new("")).is_err());

    let alias = tmp.path().join("alias.txt");
    #[cfg(unix)]
    std::os::unix::fs::symlink(&valid, &alias)?;
    #[cfg(windows)]
    if let Err(e) = std::os::windows::fs::symlink_file(&valid, &alias) {
        if e.raw_os_error() == Some(1314) {
            assert!(std::process::Command::new("cmd")
                .args(["/c", "mklink", "/J"])
                .arg(&alias)
                .arg(tmp.path())
                .output()?
                .status
                .success());
        } else {
            return Err(e.into());
        }
    }
    assert!(crate::read_script_text(&alias).is_err());
    Ok(())
}
