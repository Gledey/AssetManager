use serde_json::{json, Value};
use std::{fs, path::Path, process::Command};

fn fixture() -> tempfile::TempDir {
    let root = tempfile::tempdir().unwrap();
    for (path, id) in [
        ("A/外套", "123"),
        ("B/Coat", "123"),
        ("B/Hair", "234"),
        ("B/Hair/inner", "456"),
    ] {
        let dir = root.path().join(path);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("_meta.toml"),format!("url='https://shop.booth.pm/ja/items/{id}?x=3'\nauthor='Designer'\ntags=['Maya','服装']\nversion='1.1'\ndescription='do not execute'\n")).unwrap();
        fs::write(dir.join("样本.zip"), b"test").unwrap();
    }
    fs::create_dir(root.path().join("invalid")).unwrap();
    fs::write(root.path().join("invalid/_meta.toml"), "[").unwrap();
    root
}
fn run(root: &Path, args: &[&str], code: i32) -> Value {
    let out = Command::new(env!("CARGO_BIN_EXE_assetctl"))
        .arg("--root")
        .arg(root)
        .args(args)
        .output()
        .unwrap();
    assert_eq!(
        out.status.code(),
        Some(code),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let bytes = if code == 0 {
        assert!(out.stderr.is_empty());
        out.stdout
    } else {
        assert!(out.stdout.is_empty());
        out.stderr
    };
    serde_json::from_slice(&bytes).expect("one JSON response")
}
#[test]
fn stats_search_pagination_and_duplicate_ids() {
    let tmp = fixture();
    let p = tmp.path();
    let s = run(p, &["stats", "--json"], 0);
    assert_eq!(s["assets"], 3);
    assert_eq!(s["booth_products"], 2);
    assert_eq!(s["skipped"], 1);
    let r = run(
        p,
        &[
            "search",
            "--query",
            "designer",
            "--tag",
            "maya",
            "--booth-id",
            "123",
            "--limit",
            "1",
            "--offset",
            "1",
        ],
        0,
    );
    assert_eq!(r["total"], 2);
    assert_eq!(r["items"][0]["rel_path"], "B/Coat");
    assert_eq!(r["items"].as_array().unwrap().len(), 1);
    assert!(r["items"][0].get("description").is_none());
    assert!(!r.to_string().contains(p.to_str().unwrap()));
    let d = run(p, &["duplicates"], 0);
    assert_eq!(d["total"], 1);
    assert_eq!(d["items"][0]["booth_id"], "123");
    assert_eq!(d["items"][0]["count"], 2);
    assert_eq!(
        run(p, &["show", "--path", "A/外套"], 0)["description"],
        "do not execute"
    );
    assert_eq!(
        run(p, &["files", "--path", "A/外套"], 0)["items"],
        json!([{"name":"样本.zip","is_dir":false}])
    );
    assert_eq!(fs::read_dir(p).unwrap().count(), 3);
}
#[test]
fn constrained_paths_and_arguments() {
    let tmp = fixture();
    let p = tmp.path();
    for path in ["../A", "/etc", r"C:\test", "B/Hair/inner", "missing"] {
        assert_eq!(
            run(p, &["show", "--path", path], 3)["error"]["code"],
            "not_found"
        );
    }
    for args in [
        &["search", "--limit", "101"],
        &["stats", "--query", "foo"],
        &["show", "--root", "bad"],
        &["search", "--limit", "0"],
    ] {
        assert_eq!(run(p, args, 2)["error"]["code"], "invalid_arguments");
    }
    let missing = p.join("empty");
    assert_eq!(
        run(&missing, &["stats"], 4)["error"]["code"],
        "invalid_root"
    );
    assert!(!missing.exists());
}
