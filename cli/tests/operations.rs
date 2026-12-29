use serde_json::{json, Value};
use std::{fs, path::PathBuf, process::Command};

struct Fixture {
    tmp: tempfile::TempDir,
    root: PathBuf,
}
impl Fixture {
    fn new() -> Self {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("library");
        fs::create_dir(&root).unwrap();
        fs::create_dir(tmp.path().join("history")).unwrap();
        for folder in [
            "Dress",
            "Short Hair",
            "123456 Coat",
            "123457 Set",
            "Unclear",
            "Other/123458 Dup",
            "123458 Dup",
            "123459 Bundle/Child",
            "Soft Shoes",
        ] {
            let path = root.join(folder);
            fs::create_dir_all(&path).unwrap();
            fs::write(path.join("data.zip"), "abc").unwrap();
        }
        for name in ["Dress", "Short Hair", "123459 Bundle/Child"] {
            fs::write(
                root.join(name).join("_meta.toml"),
                format!("# comment\nname = '{name}'\ntags = ['VRChat']\ncustom=42\n"),
            )
            .unwrap();
        }
        fs::write(
            tmp.path().join("catalog.json"),
            json!([
   {"id":"123456","title":"Coat","shop":"S"},{"id":"123457","title":"Set","shop":"S"},
   {"id":"123458","title":"Dup","shop":"S"},{"id":"123459","title":"Bundle","shop":"S"},
   {"id":"123460","title":"Sneakers","shop":"S","aliases":["Soft Shoes"]}])
            .to_string(),
        )
        .unwrap();
        Self { tmp, root }
    }
    fn call(&self, args: &[&str], ok: bool) -> Value {
        let out = Command::new(env!("CARGO_BIN_EXE_assetctl"))
            .arg("--root")
            .arg(&self.root)
            .arg("--catalog")
            .arg(self.tmp.path().join("catalog.json"))
            .arg("--history")
            .arg(self.tmp.path().join("history"))
            .args(args)
            .output()
            .unwrap();
        assert_eq!(
            out.status.success(),
            ok,
            "{:?}: {}",
            args,
            String::from_utf8_lossy(&out.stderr)
        );
        serde_json::from_slice(if ok { &out.stdout } else { &out.stderr }).unwrap()
    }
}
#[test]
fn dry_run_reports_conflicts_and_skips_containers() {
    let f = Fixture::new();
    let r = f.call(&["preview", "--operation", "adopt"], true);
    assert_eq!(r["ready"], 3);
    assert_eq!(r["total"], 6);
    assert!(!r.to_string().contains("123459 Bundle"));
    assert!(r.to_string().contains("duplicate"));
    assert!(!f.root.join("123456 Coat/_meta.toml").exists());
    assert_eq!(
        f.call(&["preview", "--operation", "classify"], true)["ready"],
        2
    );
    let t = f.call(
        &[
            "preview",
            "--operation",
            "tag",
            "--tags",
            r#"["VRChat","入选","入选"]"#,
        ],
        true,
    );
    assert_eq!(t["ready"], 3);
    assert_eq!(t["items"][0]["after"], json!(["VRChat", "入选"]));
    let check = f.call(&["preview", "--operation", "recognize"], true);
    assert_eq!(check["total"], 9);
    assert_eq!(check["ready"], 0);
    assert!(check.to_string().contains("123460"));
    assert_eq!(
        fs::read_dir(f.tmp.path().join("history")).unwrap().count(),
        0
    );
    assert!(!f.root.join("Clothing").exists());
    f.call(
        &[
            "preview",
            "--operation",
            "tag",
            "--paths",
            r#"["../outside"]"#,
            "--tags",
            r#"["x"]"#,
        ],
        false,
    );
}
