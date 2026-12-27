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
