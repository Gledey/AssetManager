//! Only this module writes. All changes are reconstructed from a fresh plan or a verified journal.
use crate::{
    asset_format::MARKER,
    plan::{self, bounded, checked, directory, hash, missing, stamp, Change},
    Error, Options,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::BTreeSet,
    fs::{self, File},
    io::Write,
    path::{Path, PathBuf},
    time::SystemTime,
};
use tempfile::NamedTempFile;

#[derive(Serialize, Deserialize)]
struct Batch {
    root: PathBuf,
    created: SystemTime,
    actions: Vec<Change>,
    folders: BTreeSet<String>,
    summary: Value,
}

fn history(root: &Path, opts: &Options) -> Result<PathBuf, Error> {
    let h = crate::catalog::root(opts.history.as_ref().ok_or(Error::History)?)
        .map_err(|_| Error::History)?;
    if h.starts_with(root) || root.starts_with(&h) {
        return Err(Error::History);
    }
    Ok(h)
}

fn lock(dir: &Path) -> Result<File, Error> {
    let path = dir.join("assetctl.lock");
    if !missing(&path) {
        bounded(&path, 0).map_err(|_| Error::History)?;
    }
    let f = File::options()
        .write(true)
        .create(true)
        .truncate(false)
        .open(&path)
        .map_err(|_| Error::History)?;
    f.try_lock().map_err(|_| Error::History)?;
    Ok(f)
}
fn atomic(path: &Path, data: &[u8], replace: bool) -> Result<(), Error> {
    let mut t =
        NamedTempFile::new_in(path.parent().ok_or(Error::Conflict)?).map_err(|_| Error::Read)?;
    t.write_all(data)
        .and_then(|_| t.as_file().sync_all())
        .map_err(|_| Error::Read)?;
    if replace {
        t.persist(path)
    } else {
        t.persist_noclobber(path)
    }
    .map_err(|_| Error::Conflict)?;
    Ok(())
}

fn safe_target(root: &Path, c: &Change) -> Result<PathBuf, Error> {
    let dest = c.dest.as_ref().ok_or(Error::Conflict)?;
    let (cat, name) = dest.split_once('/').ok_or(Error::Conflict)?;
    if Some(name) != c.path.rsplit('/').next()
        || name.contains(['\\', '/', ':'])
        || name.ends_with(['.', ' '])
        || name.is_empty()
        || !valid_cat(cat)
    {
        return Err(Error::Conflict);
    }
    let parent = root.join(cat);
    if !missing(&parent) && (!directory(&parent) || !missing(&parent.join(MARKER))) {
        return Err(Error::Conflict);
    }
    Ok(parent.join(name))
}
fn valid_cat(cat: &str) -> bool {
    !cat.is_empty()
        && cat
            .chars()
            .all(|c| c.is_ascii_alphabetic() || c == '3' || c == ' ' || c == '&')
        && !cat.ends_with(' ')
}

// Check all paths before touching the first item, and recheck each at its turn.
fn verify(root: &Path, c: &Change, applied: bool) -> Result<(), Error> {
    let (dir, text) = if let Some(dest) = &c.dest {
        let target = safe_target(root, c)?;
        let source = root.join(&c.path);
        if applied {
            if let Some((parent, _)) = c.path.rsplit_once('/') {
                let path = checked(root, parent)?;
                if !missing(&path.join(MARKER)) {
                    return Err(Error::Conflict);
                }
            }
            if !missing(&source) {
                return Err(Error::Conflict);
            }
            (checked(root, dest)?, &c.before)
        } else {
            if !missing(&target) {
                return Err(Error::Conflict);
            }
            (checked(root, &c.path)?, &c.before)
        }
    } else {
        (
            checked(root, &c.path)?,
            if applied { &c.after } else { &c.before },
        )
    };
    let file = dir.join(MARKER);
    match text {
        Some(s) if bounded(&file, 1024 * 1024)? == *s => {}
        None if missing(&file) => {}
        _ => return Err(Error::Conflict),
    }
    if !c.stamp.is_empty() && stamp(&dir)? != c.stamp {
        return Err(Error::Conflict);
    }
    Ok(())
}

fn transition(root: &Path, c: &Change, undo: bool) -> Result<(), Error> {
    verify(root, c, undo)?;
    let source = root.join(&c.path);
    if c.dest.is_some() {
        let target = safe_target(root, c)?;
        if undo {
            fs::rename(target, source)
        } else {
            fs::rename(source, target)
        }
        .map_err(|_| Error::Conflict)?;
    } else {
        let file = source.join(MARKER);
        let to = if undo { &c.before } else { &c.after };
        if let Some(data) = to {
            atomic(&file, data.as_bytes(), c.before.is_some() || undo)?
        } else if undo && c.after.is_some() {
            fs::remove_file(file).map_err(|_| Error::Conflict)?
        } else {
            return Err(Error::Conflict);
        }
    }
    Ok(())
}
fn cleanup(root: &Path, folders: &BTreeSet<String>) {
    for name in folders {
        if valid_cat(name) && directory(&root.join(name)) {
            // Never recurse or remove a directory that now contains other files.
            let _ = fs::remove_dir(root.join(name));
        }
    }
}

fn commit(b: &Batch, h: &Path, id: &str, undo: bool, indices: &[usize]) -> Result<Value, Error> {
    let root = &b.root;
    for &i in indices {
        verify(root, &b.actions[i], undo)?
    }
    let mut created = BTreeSet::new();
    let mut completed = vec![];
    let result = (|| {
        if !undo {
            for name in &b.folders {
                if !valid_cat(name) {
                    return Err(Error::Conflict);
                }
                fs::create_dir(root.join(name)).map_err(|_| Error::Conflict)?;
                created.insert(name.clone());
            }
        }
        for &i in indices {
            transition(root, &b.actions[i], undo)?;
            completed.push(i);
        }
        let state = if undo { "undone" } else { "applied" };
        atomic(&h.join(format!("{id}.{state}")), b"", false)?;
        if undo {
            cleanup(root, &b.folders)
        }
        Ok(json!({"batch":id,"status":state,"changed":indices.len()}))
    })();
    if let Err(e) = result {
        let mut partial = false;
        for i in completed.into_iter().rev() {
            partial |= transition(root, &b.actions[i], !undo).is_err();
        }
        if !undo {
            cleanup(root, &created)
        }
        if partial {
            return Err(Error::Partial(id.to_owned()));
        }
        return Err(e);
    }
    result
}

fn load(h: &Path, root: &Path, id: &str) -> Result<Batch, Error> {
    if id.len() != 64
        || !id.bytes().all(|b| b.is_ascii_hexdigit())
        || !missing(&h.join(format!("{id}.undone")))
    {
        return Err(Error::History);
    }
    let data =
        bounded(&h.join(format!("{id}.json")), 20 * 1024 * 1024).map_err(|_| Error::History)?;
    if hash(data.as_bytes()) != id {
        return Err(Error::History);
    }
    let batch: Batch = serde_json::from_str(&data).map_err(|_| Error::History)?;
    if batch.root != root
        || batch.actions.iter().any(|c| {
            c.path
                .split('/')
                .any(|p| p.is_empty() || p.ends_with(['.', ' ']) || p.contains(['\\', ':', '\0']))
        })
    {
        return Err(Error::History);
    }
    Ok(batch)
}

fn inverse(b: &Batch, id: &str, applied: bool) -> Result<(Value, Vec<usize>), Error> {
    let mut indices = vec![];
    let mut items = vec![];
    for (i, c) in b.actions.iter().enumerate().rev() {
        if verify(&b.root, c, true).is_err() {
            if !applied && verify(&b.root, c, false).is_ok() {
                continue;
            }
            return Err(Error::Conflict);
        }
        indices.push(i);
        let action = if let Some(dest) = &c.dest {
            json!({"path":dest,"restore_path":c.path})
        } else if c.before.is_none() {
            json!({"path":c.path,"remove_created_marker":true})
        } else {
            let row = b.summary["items"]
                .as_array()
                .and_then(|rows| rows.iter().find(|r| r["path"] == c.path))
                .ok_or(Error::History)?;
            json!({"path":c.path,"restore_tags":row["before"]})
        };
        items.push(action);
    }
    if indices.is_empty() {
        return Err(Error::History);
    }
    let mut preview = json!({"operation":"undo","batch":id,"ready":indices.len(),"items":items});
    preview["digest"] = json!(hash(preview.to_string().as_bytes()));
    Ok((preview, indices))
}

pub fn execute(
    root: &Path,
    opts: &Options,
    cmd: &str,
    args: &Value,
    approve: impl FnOnce(&Value) -> bool,
) -> Result<Value, Error> {
    let mut args = args.as_object().ok_or(Error::Args)?.clone();
    let confirm = args.remove("confirm");
    let check = |p: &Value| -> Result<(), Error> {
        if p["ready"] == 0
            || confirm.as_ref().and_then(Value::as_str) != p["digest"].as_str()
            || !approve(p)
        {
            return Err(Error::Confirm);
        }
        Ok(())
    };
    if cmd == "preview" && confirm.is_none() {
        return Ok(plan::build(root, opts, &Value::Object(args))?.preview);
    }
    let h = history(root, opts)?;
    match cmd {
        "apply" => {
            let args = Value::Object(args);
            let p = plan::build(root, opts, &args)?;
            check(&p.preview)?;
            let _guard = lock(&h)?;
            let fresh = plan::build(root, opts, &args)?;
            if fresh.preview != p.preview {
                return Err(Error::Conflict);
            }
            let folders = fresh
                .changes
                .iter()
                .filter_map(|c| {
                    c.dest
                        .as_ref()?
                        .split_once('/')
                        .map(|(cat, _)| cat.to_owned())
                })
                .filter(|cat| missing(&root.join(cat)))
                .collect();
            let b = Batch {
                root: root.to_owned(),
                created: SystemTime::now(),
                actions: fresh.changes,
                folders,
                summary: fresh.preview,
            };
            let data = serde_json::to_vec(&b).map_err(|_| Error::History)?;
            if data.len() > 20 * 1024 * 1024 {
                return Err(Error::Large);
            }
            let id = hash(&data);
            atomic(&h.join(format!("{id}.json")), &data, false)?;
            commit(
                &b,
                &h,
                &id,
                false,
                &(0..b.actions.len()).collect::<Vec<_>>(),
            )
        }
        "undo-preview" | "undo" if args.len() == 1 => {
            let id = args
                .get("batch")
                .and_then(Value::as_str)
                .ok_or(Error::Args)?;
            let b = load(&h, root, id)?;
            let committed = || !missing(&h.join(format!("{id}.applied")));
            let (preview, indices) = inverse(&b, id, committed())?;
            if cmd == "undo-preview" {
                return Ok(preview);
            }
            check(&preview)?;
            let _guard = lock(&h)?;
            let b = load(&h, root, id)?;
            if inverse(&b, id, committed())?.0 != preview {
                return Err(Error::Conflict);
            }
            commit(&b, &h, id, true, &indices)
        }
        _ => Err(Error::Args),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn failed_commit_restores_completed_writes() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("lib");
        fs::create_dir_all(root.join("item")).unwrap();
        let file = root.join("item").join(MARKER);
        fs::write(&file, "before").unwrap();
        let b = Batch {
            root,
            created: SystemTime::now(),
            folders: BTreeSet::new(),
            summary: Value::Null,
            actions: vec![Change {
                path: "item".into(),
                dest: None,
                before: Some("before".into()),
                after: Some("after".into()),
                stamp: String::new(),
            }],
        };
        // Trigger an error writing the completion record after the metadata is replaced.
        fs::write(dir.path().join("test.applied"), "existing").unwrap();
        assert!(commit(&b, dir.path(), "test", false, &[0]).is_err());
        assert_eq!(fs::read_to_string(file).unwrap(), "before");
    }
}

#[cfg(test)]
#[test]
fn rejection_after_correct_digest_leaves_both_directories_untouched() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("library");
    let history = temp.path().join("history");
    fs::create_dir_all(root.join("a")).unwrap();
    fs::create_dir(&history).unwrap();
    let file = root.join("a").join(MARKER);
    fs::write(&file, "name='A'").unwrap();
    let root = root.canonicalize().unwrap();
    let opts = Options {
        history: Some(history.clone()),
        writes: true,
        ..Default::default()
    };
    let mut args = json!({"operation":"tag","tags":["Pending"]});
    args["confirm"] = plan::build(&root, &opts, &args).unwrap().preview["digest"].clone();
    let mut prompted = false;
    let result = execute(&root, &opts, "apply", &args, |_| {
        prompted = true;
        false
    });
    assert!(prompted && matches!(result, Err(Error::Confirm)));
    assert_eq!(fs::read_to_string(file).unwrap(), "name='A'");
    assert_eq!(fs::read_dir(&history).unwrap().count(), 0);
    let bad = Options {
        history: Some(root.join("a")),
        ..Default::default()
    };
    assert!(matches!(
        execute(&root, &bad, "apply", &args, |_| true),
        Err(Error::History)
    ));
}
