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

impl Fixture {
    fn run_change(&self, op: &str, extra: &[&str]) -> String {
        let p = self.call(&[&["preview", "--operation", op][..], extra].concat(), true);
        let r = self.call(
            &[
                &[
                    "apply",
                    "--operation",
                    op,
                    "--confirm",
                    p["digest"].as_str().unwrap(),
                ][..],
                extra,
            ]
            .concat(),
            true,
        );
        assert_eq!(p["ready"], r["changed"]);
        r["batch"].as_str().unwrap().into()
    }
    fn undo(&self, batch: &str) {
        let p = self.call(&["undo-preview", "--batch", batch], true);
        self.call(
            &[
                "undo",
                "--batch",
                batch,
                "--confirm",
                p["digest"].as_str().unwrap(),
            ],
            true,
        );
        self.call(&["undo-preview", "--batch", batch], false);
    }
}
#[test]
fn durable_undo_restores_tags_moves_and_new_markers() {
    let f = Fixture::new();
    let file = f.root.join("Dress/_meta.toml");
    let bytes = fs::read(&file).unwrap();
    let batch = f.run_change("tag", &["--tags", r#"["入选"]"#]);
    let data = fs::read_to_string(&file).unwrap();
    assert!(data.contains("入选") && data.contains("custom=42"));
    f.undo(&batch);
    assert_eq!(fs::read(&file).unwrap(), bytes);
    let batch = f.run_change("classify", &[]);
    assert!(!file.exists());
    assert!(f.root.join("Clothing/Dress/data.zip").exists());
    f.undo(&batch);
    assert_eq!(fs::read(&file).unwrap(), bytes);
    assert!(!f.root.join("Clothing").exists());
    let batch = f.run_change("adopt", &[]);
    assert_eq!(f.call(&["stats"], true)["assets"], 6);
    assert_eq!(
        f.call(&["show", "--path", "123456 Coat"], true)["booth_id"],
        "123456"
    );
    f.undo(&batch);
    assert_eq!(f.call(&["stats"], true)["assets"], 3);
    assert_eq!(
        fs::read(f.root.join("123456 Coat/data.zip")).unwrap(),
        b"abc"
    );
}
#[test]
fn stale_or_absent_confirmation_and_post_edit_conflicts_cannot_overwrite() {
    let f = Fixture::new();
    let p = f.call(&["preview", "--operation", "adopt"], true);
    f.call(&["apply", "--operation", "adopt"], false);
    fs::write(f.root.join("123456 Coat/new.zip"), "changed").unwrap();
    f.call(
        &[
            "apply",
            "--operation",
            "adopt",
            "--confirm",
            p["digest"].as_str().unwrap(),
        ],
        false,
    );
    assert!(!f.root.join("123457 Set/_meta.toml").exists());
    let batch = f.run_change("adopt", &[]);
    let u = f.call(&["undo-preview", "--batch", &batch], true);
    let modified = f.root.join("Soft Shoes/_meta.toml");
    fs::write(&modified, "name='manual'").unwrap();
    f.call(
        &[
            "undo",
            "--batch",
            &batch,
            "--confirm",
            u["digest"].as_str().unwrap(),
        ],
        false,
    );
    assert_eq!(fs::read_to_string(modified).unwrap(), "name='manual'");
    assert!(f.root.join("123456 Coat/_meta.toml").exists());
    f.call(&["undo-preview", "--batch", "../bad"], false);
}

#[test]
fn free_label_match_needs_a_package_and_must_be_unique() {
    let f = Fixture::new();
    let dir = f.root.join("Motion Helper");
    fs::create_dir(&dir).unwrap();
    let cat = f.tmp.path().join("catalog.json");
    fs::write(
        &cat,
        r#"[{"id":"234567","title":"【無料】 Motion Helper"}]"#,
    )
    .unwrap();
    let args = [
        "preview",
        "--operation",
        "adopt",
        "--paths",
        r#"["Motion Helper"]"#,
    ];
    fs::write(dir.join("wrong.zip"), "data").unwrap();
    assert_eq!(f.call(&args, true)["ready"], 0);
    fs::write(dir.join("motion-helper_0_1_1.zip"), "data").unwrap();
    assert_eq!(f.call(&args, true)["ready"], 1);
    fs::write(cat,r#"[{"id":"234567","title":"【無料】 Motion Helper"},{"id":"234568","title":"【Free】 Motion Helper"}]"#).unwrap();
    assert_eq!(f.call(&args, true)["items"][0]["status"], "ambiguous");
}
