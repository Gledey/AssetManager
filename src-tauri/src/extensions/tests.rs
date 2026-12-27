use super::{adoption, scan_policy, tasks};
use crate::{booth, tests::fixture, Library, UpdateAssetInput};
use anyhow::{ensure, Result};
use std::fs;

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
    assert!(lib
        .scan_with(scan_policy(false))?
        .tree
        .categories
        .contains_key("1234567 coat"));
    let preview = lib.scan_with(scan_policy(true))?;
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
    for regroup in [false, true] {
        let existing = lib.scan_with(scan_policy(regroup))?;
        assert_eq!(existing.assets.len(), 2);
        assert_eq!(existing.assets[0].rel_path, "1234567 coat/v1");
        assert_eq!(existing.assets[1].rel_path, "1234567 coat/v2");
        assert_eq!(existing.untracked_dirs.len(), 1);
        let loose = &existing.untracked_dirs[0];
        assert_eq!(loose.rel_path, "1234567 coat/Textures/1.png");
        assert!(!loose.is_dir);
        assert!(!dir.join("_meta.toml").exists());
        for version in ["v1", "v2"] {
            assert_eq!(
                fs::read_to_string(dir.join(version).join("_meta.toml"))?,
                "url = 'https://booth.pm/ja/items/1234567'"
            );
        }
    }
    fs::create_dir(lib.root.join("7654321 category"))?;
    lib.confirm_as_category("7654321 category")?;
    let scan = store.library()?.scan_with(scan_policy(true))?;
    assert!(scan.tree.categories["7654321 category"].explicit);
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
    let scan = lib.scan_with(scan_policy(false))?;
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
    let root = lib.scan_with(scan_policy(false))?.library_root;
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
        .scan_with(scan_policy(false))?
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
    assert_eq!(
        store.library()?.scan_with(scan_policy(false))?.assets.len(),
        3
    );
    Ok(())
}

#[test]
fn adoption_shares_details_and_image_and_preserves_local_cover() -> Result<()> {
    let (_tmp, store) = fixture()?;
    let mut lib = store.library()?;
    let root = lib.scan_with(scan_policy(false))?.library_root;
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
    let scan = lib.scan_with(scan_policy(false))?;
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
    let root = lib.scan_with(scan_policy(false))?.library_root;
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
    let result = lib.scan_with(scan_policy(false))?;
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
        let scan = lib.scan_with(scan_policy(false))?;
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
        assert_eq!(lib.scan_with(scan_policy(false))?.untracked_dirs.len(), 3);
    }
    Ok(())
}

#[test]
fn full_core_full_preserves_categories_and_task_files() -> Result<()> {
    let (_tmp, store) = fixture()?;
    let mut lib = store.library()?;
    let category = lib.create_category("", "7654321 category")?;
    let root = lib.scan_with(scan_policy(false))?.library_root;
    let row = |id: &str| adoption::Row {
        path: id.into(),
        id: id.into(),
    };
    for id in ["1234567", "2345678"] {
        fs::create_dir(lib.root.join(id))?;
    }
    let mut done = tasks::Task::start(&store, &root, vec![row("1234567")], None)?;
    done.commit(
        &mut lib,
        &row("1234567"),
        UpdateAssetInput {
            name: Some("coat".into()),
            ..Default::default()
        },
    )?;
    done.finish(&Default::default())?;
    // Task IDs use the wall clock in milliseconds.
    std::thread::sleep(std::time::Duration::from_millis(20));
    let mut paused = tasks::Task::start(&store, &root, vec![row("2345678")], None)?;
    paused.finish(&adoption::Outcome {
        cancelled: 1,
        ..Default::default()
    })?;
    lib.scan_with(scan_policy(false))?;
    let before = tasks::list(&store, &root)?;
    assert_eq!(before.len(), 2);
    assert_eq!(before[0]["status"], "已暂停");
    assert_eq!(before[1]["status"], "已完成");
    let task_files = || -> Result<std::collections::BTreeMap<_, _>> {
        let mut files = std::collections::BTreeMap::new();
        for dir in fs::read_dir(store.root_dir().join("tasks"))? {
            for entry in fs::read_dir(dir?.path())? {
                let path = entry?.path();
                files.insert(path.clone(), fs::read(path)?);
            }
        }
        Ok(files)
    };
    let bytes = task_files()?;
    assert_eq!(bytes.len(), 2);

    // Reopen from disk using Core's empty scan policy, then reopen with regroup enabled.
    let mut core = store.library()?;
    assert!(core.scan_with(())?.tree.categories[&category].explicit);
    core.create_category(&category, "new")?;
    fs::write(core.root.join("loose.zip"), b"keep")?;
    core.ignore_dirs(&["loose.zip".into()])?;
    core.update_asset(
        "1234567",
        UpdateAssetInput {
            alias: Some("edited".into()),
            ..Default::default()
        },
    )?;
    core.scan_with(())?;
    assert_eq!(task_files()?, bytes);

    let restored = store.library()?.scan_with(scan_policy(true))?;
    let old = &restored.tree.categories[&category];
    assert!(old.explicit && old.categories["new"].explicit);
    assert_eq!(restored.ignored_count, 1);
    assert_eq!(restored.assets[0].alias, "edited");
    assert_eq!(tasks::list(&store, &root)?, before);
    assert_eq!(task_files()?, bytes);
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
    let root = lib.scan_with(scan_policy(false))?.library_root;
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
    lib.scan_with(scan_policy(false))?;
    assert!(tasks::Task::start(&store, &root, vec![], Some("../invalid".into())).is_err());
    let mut j = tasks::Task::start(&store, &root, vec![], Some(id.clone()))?;
    assert_eq!(j.pending().len(), 2);
    for row in j.pending() {
        j.commit(&mut lib, &row, input())?;
    }
    j.finish(&Default::default())?;
    assert_eq!(lib.scan_with(scan_policy(false))?.assets.len(), 3);
    let changed = lib.root.join(&rows[2].path).join("_cover.png");
    fs::write(&changed, b"edited")?;
    tasks::Task::undo(&store, &mut lib, &id)?;
    let scan = lib.scan_with(scan_policy(false))?;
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
