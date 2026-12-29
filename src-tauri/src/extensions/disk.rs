//! Read-only library disk inventory. No unpack, import, move or deletion paths.
use crate::{
    index_store::{junk, link},
    metadata::{self, MARKER},
};
use anyhow::{ensure, Result};
use serde::Serialize;
use std::{
    collections::{BTreeMap, HashMap},
    fs::{self, File},
    path::Path,
    time::SystemTime,
};

type Id = (u64, u64);
type Progress<'a> = dyn FnMut(&str, u64, u64) -> bool + 'a;
#[derive(Serialize)]
struct Entry {
    path: String,
    size: u64,
    allocated: u64,
    links: u64,
    aliases: Vec<String>,
    protected: bool,
    #[serde(skip)]
    id: Id,
    #[serde(skip)]
    modified: SystemTime,
}

#[derive(Default, Serialize)]
pub struct Report {
    files: Vec<Entry>,
    products: BTreeMap<String, String>,
    skipped: usize,
    groups: Vec<Vec<usize>>,
}

#[cfg(windows)]
fn physical(file: &File) -> Result<(Id, u64, u64)> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::*;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    let mut standard = FILE_STANDARD_INFO::default();
    // Both calls use the same live read handle, with initialized output buffers of the specified size.
    unsafe {
        ensure!(
            GetFileInformationByHandle(file.as_raw_handle(), &mut info) != 0,
            "文件标识不可用"
        );
        ensure!(
            GetFileInformationByHandleEx(
                file.as_raw_handle(),
                FileStandardInfo,
                std::ptr::from_mut(&mut standard).cast(),
                std::mem::size_of_val(&standard) as u32
            ) != 0,
            "分配大小不可用"
        );
    }
    let index = (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow);
    ensure!(
        index != 0 && standard.AllocationSize >= 0 && info.nNumberOfLinks > 0,
        "无法确认文件身份"
    );
    Ok((
        (info.dwVolumeSerialNumber as u64, index),
        info.nNumberOfLinks as u64,
        standard.AllocationSize as u64,
    ))
}

#[cfg(unix)]
fn physical(file: &File) -> Result<(Id, u64, u64)> {
    use std::os::unix::fs::MetadataExt;
    let m = file.metadata()?;
    Ok(((m.dev(), m.ino()), m.nlink(), m.blocks() * 512))
}

fn read_file(root: &Path, path: &Path) -> Result<File> {
    let meta = path.symlink_metadata()?;
    ensure!(
        meta.is_file() && !link(&meta) && path.canonicalize()?.starts_with(root),
        "路径已变化"
    );
    let f = File::open(path)?;
    ensure!(f.metadata()?.is_file(), "非普通文件");
    Ok(f)
}

fn relative(root: &Path, p: &Path) -> Result<String> {
    let rel = p
        .strip_prefix(root)?
        .to_str()
        .ok_or_else(|| anyhow::anyhow!("路径编码不受支持"))?;
    Ok(rel.replace(std::path::MAIN_SEPARATOR, "/"))
}

fn inspect(root: &Path, path: &Path, cover: Option<&Path>) -> Result<Entry> {
    let file = read_file(root, path)?;
    let meta = file.metadata()?;
    let (id, links, allocated) = physical(&file)?;
    let name = path.file_name().unwrap().to_string_lossy().to_lowercase();
    let protected = Some(path) == cover
        || name == MARKER
        || junk(&name)
        || name.ends_with(".meta")
        || name.starts_with("_cover.")
        || name.starts_with("cover.");
    Ok(Entry {
        path: relative(root, path)?,
        size: meta.len(),
        allocated,
        id,
        modified: meta.modified()?,
        links,
        aliases: vec![],
        protected,
    })
}

fn inventory(root: &Path, progress: &mut Progress) -> Result<Report> {
    let root = &root.canonicalize()?;
    let mut out = Report::default();
    let mut ids = HashMap::<Id, usize>::new();
    let mut pending = vec![root.clone()];
    while let Some(dir) = pending.pop() {
        ensure!(
            progress("inventory", out.files.len() as u64, 0),
            "扫描已取消"
        );
        if !dir
            .symlink_metadata()
            .is_ok_and(|m| m.is_dir() && !link(&m))
            || !dir.canonicalize().is_ok_and(|p| p.starts_with(root))
        {
            out.skipped += 1;
            continue;
        }
        let entries = match fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(e) if dir == *root => return Err(e.into()),
            Err(_) => {
                out.skipped += 1;
                continue;
            }
        };
        let mut cover = None;
        if let Some((doc, meta)) = metadata::read_direct_meta(&dir) {
            cover = metadata::active_cover(&dir, &doc);
            if let (Ok(rel), Ok(id)) = (relative(root, &dir), crate::booth::item_id(&meta.url)) {
                out.products.insert(rel, id);
            }
        }
        for item in entries {
            ensure!(
                progress("inventory", out.files.len() as u64, 0),
                "扫描已取消"
            );
            let Ok(item) = item else {
                out.skipped += 1;
                continue;
            };
            let path = item.path();
            let Ok(m) = path.symlink_metadata() else {
                out.skipped += 1;
                continue;
            };
            if link(&m) || (m.is_dir() && junk(&item.file_name().to_string_lossy())) {
                out.skipped += 1;
            } else if m.is_dir() {
                pending.push(path);
            } else if m.is_file() {
                let Ok(row) = inspect(root, &path, cover.as_deref()) else {
                    out.skipped += 1;
                    continue;
                };
                if let Some(&i) = ids.get(&row.id) {
                    let existing = &mut out.files[i];
                    existing.protected |= row.protected;
                    existing.aliases.push(row.path);
                } else {
                    ids.insert(row.id, out.files.len());
                    out.files.push(row);
                }
            }
        }
    }
    out.files.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn physical_files_once_and_no_writes() {
        let t = tempfile::tempdir().unwrap();
        let root = t.path();
        fs::create_dir(root.join("A")).unwrap();
        fs::write(
            root.join("A/_meta.toml"),
            "url='https://booth.pm/items/1234567'",
        )
        .unwrap();
        fs::write(root.join("A/_cover.png"), b"cover").unwrap();
        fs::write(root.join("A/sample"), b"test").unwrap();
        fs::hard_link(root.join("A/sample"), root.join("link")).unwrap();
        fs::write(root.join("empty"), b"").unwrap();
        let inv = inventory(root, &mut |_, _, _| true).unwrap();
        assert_eq!(inv.files.len(), 4);
        assert_eq!(inv.files.iter().map(|f| f.aliases.len()).sum::<usize>(), 1);
        assert_eq!(inv.files.iter().filter(|f| f.protected).count(), 2);
        assert_eq!(inv.files.iter().filter(|f| f.size == 0).count(), 1);
        assert_eq!(inv.products["A"], "1234567");
        assert!(inv.files.iter().any(|f| f.links == 2));
        assert!(inv.skipped == 0);
        assert_eq!(fs::read(root.join("link")).unwrap(), b"test");
    }

    #[test]
    fn cancellation_never_returns_complete_report() {
        let t = tempfile::tempdir().unwrap();
        fs::write(t.path().join("demo"), b"test").unwrap();
        assert!(inventory(t.path(), &mut |_, _, _| false).is_err());
    }
}
