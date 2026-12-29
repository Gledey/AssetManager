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
    verified: BTreeMap<String, usize>,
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

fn unchanged(f: &File, row: &Entry) -> Result<()> {
    let meta = f.metadata()?;
    ensure!(
        meta.len() == row.size
            && meta.modified()? == row.modified
            && physical(f)? == (row.id, row.links, row.allocated),
        "文件已变化"
    );
    Ok(())
}

// Reopen and check identity before and after each bounded streaming pass.
fn stream(
    root: &Path,
    row: &Entry,
    other: Option<&Entry>,
    tick: &mut dyn FnMut(u64) -> bool,
) -> Result<[u8; 32]> {
    use sha2::{Digest, Sha256};
    use std::io::Read;
    let open = |r: &Entry| -> Result<File> {
        let f = read_file(root, &root.join(&r.path))?;
        unchanged(&f, r)?;
        Ok(f)
    };
    let mut file = open(row)?;
    let mut reference = other.map(open).transpose()?;
    let mut hash = Sha256::new();
    let len = row.size.min(512 * 1024) as usize;
    let mut buf = vec![0; len];
    let mut cmp = vec![0; if other.is_some() { len } else { 0 }];
    let mut left = row.size;
    while left > 0 {
        let n = left.min(len as u64) as usize;
        ensure!(tick(n as u64), "扫描已取消");
        file.read_exact(&mut buf[..n])?;
        if let Some(f) = reference.as_mut() {
            f.read_exact(&mut cmp[..n])?;
            ensure!(buf[..n] == cmp[..n], "内容不一致");
        } else {
            hash.update(&buf[..n]);
        }
        left -= n as u64;
    }
    unchanged(&file, row)?;
    if let (Some(f), Some(r)) = (reference, other) {
        unchanged(&f, r)?;
    }
    Ok(hash.finalize().into())
}

fn scan(root: &Path, progress: &mut Progress) -> Result<Report> {
    let root = &root.canonicalize()?;
    let mut report = inventory(root, progress)?;
    let mut sizes = HashMap::<u64, usize>::new();
    for f in &report.files {
        *sizes.entry(f.size).or_default() += 1;
    }
    let mut buckets = BTreeMap::<(u64, [u8; 32]), Vec<usize>>::new();
    let candidates = report
        .files
        .iter()
        .enumerate()
        .filter(|(_, f)| f.size > 0 && sizes[&f.size] > 1);
    let total = candidates.clone().map(|(_, f)| f.size).sum::<u64>();
    let mut done = 0;
    for (i, f) in candidates {
        let digest = stream(root, f, None, &mut |n| {
            done += n;
            progress("hash", done, total)
        });
        ensure!(progress("hash", done, total), "扫描已取消");
        match digest {
            Ok(key) => buckets.entry((f.size, key)).or_default().push(i),
            Err(_) => report.skipped += 1,
        }
    }
    let total = buckets
        .iter()
        .map(|((size, _), v)| size * (v.len() - 1) as u64)
        .sum();
    let mut done = 0;
    for ids in buckets.values().filter(|v| v.len() > 1) {
        let first = ids[0];
        let mut confirmed = vec![first];
        for &id in &ids[1..] {
            ensure!(progress("verify", done, total), "扫描已取消");
            let success = stream(
                root,
                &report.files[id],
                Some(&report.files[first]),
                &mut |n| {
                    done += n;
                    progress("verify", done, total)
                },
            )
            .is_ok();
            if success {
                confirmed.push(id)
            } else {
                report.skipped += 1;
            }
        }
        if confirmed.len() > 1 {
            report.groups.push(confirmed);
        }
    }
    // A file could have been replaced while another group was being verified.
    for group in &mut report.groups {
        let mut valid = Vec::new();
        for &id in group.iter() {
            ensure!(progress("verify", done, total), "扫描已取消");
            let row = &report.files[id];
            if read_file(root, &root.join(&row.path))
                .and_then(|f| unchanged(&f, row))
                .is_ok()
            {
                valid.push(id);
            } else {
                report.skipped += 1;
            }
        }
        *group = valid;
    }
    report.groups.retain(|g| g.len() > 1);
    ensure!(progress("verify", done, total), "扫描已取消");
    Ok(report)
}

// Limit directory reads before trusting the member count. No member is written to disk.
struct Limited(File, std::rc::Rc<std::cell::Cell<usize>>);
impl std::io::Read for Limited {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let limit = buf.len().min(self.1.get());
        let n = std::io::Read::read(&mut self.0, &mut buf[..limit])?;
        self.1.set(self.1.get() - n);
        Ok(n)
    }
}
impl std::io::Seek for Limited {
    fn seek(&mut self, pos: std::io::SeekFrom) -> std::io::Result<u64> {
        std::io::Seek::seek(&mut self.0, pos)
    }
}

fn zip_matches(
    root: &Path,
    row: &Entry,
    folder: &str,
    files: &HashMap<&str, &Entry>,
    active: &mut dyn FnMut() -> bool,
) -> Result<usize> {
    use std::io::Read;
    let file = read_file(root, &root.join(&row.path))?;
    unchanged(&file, row)?;
    let budget = std::rc::Rc::new(std::cell::Cell::new(4 << 20));
    let mut archive = zip::ZipArchive::new(Limited(file.try_clone()?, budget.clone()))?;
    ensure!(archive.len() <= 8192, "成员过多");
    budget.set(usize::MAX);
    let mut names = vec![];
    let mut total = 0u64;
    for i in 0..archive.len() {
        ensure!(active(), "已取消");
        let member = archive.by_index_raw(i)?;
        ensure!(
            !member.encrypted() && !member.is_symlink() && member.enclosed_name().is_some(),
            "不支持的成员"
        );
        if member.is_dir() {
            continue;
        }
        let path = member.name().replace('\\', "/");
        ensure!(
            path.len() <= 1024
                && !path.contains([':', '\u{fffd}'])
                && path.split('/').all(|part| !matches!(part, ".." | "." | "")),
            "无效成员"
        );
        total = total.saturating_add(member.size());
        ensure!(total <= 16 << 30, "解码上限");
        names.push((i, path, member.size()));
    }
    ensure!(total > 0, "空包");
    let prefix = names[0]
        .1
        .split_once('/')
        .map(|(first, _)| format!("{first}/"))
        .unwrap_or_default();
    let resolve = |prefix: &str| {
        names
            .iter()
            .map(|(i, path, size)| {
                let rel = format!("{folder}/{}", path.strip_prefix(prefix)?);
                let f = *files.get(rel.as_str())?;
                (f.size == *size).then_some((*i, f))
            })
            .collect::<Option<Vec<_>>>()
    };
    let pairs = resolve("")
        .or_else(|| resolve(&prefix))
        .ok_or_else(|| anyhow::anyhow!("未全部匹配"))?;
    let mut buf = vec![0; 256 * 1024];
    let mut cmp = vec![0; buf.len()];
    for (i, f) in pairs {
        let mut member = archive.by_index(i)?;
        let mut source = read_file(root, &root.join(&f.path))?;
        unchanged(&source, f)?;
        let mut left = f.size;
        while left > 0 {
            ensure!(active(), "已取消");
            let n = left.min(buf.len() as u64) as usize;
            member.read_exact(&mut buf[..n])?;
            source.read_exact(&mut cmp[..n])?;
            ensure!(buf[..n] == cmp[..n], "内容不同");
            left -= n as u64;
        }
        ensure!(member.read(&mut buf[..1])? == 0, "长度不同");
        unchanged(&source, f)?;
    }
    unchanged(&file, row)?;
    Ok(names.len())
}

fn check_archives(root: &Path, report: &mut Report, progress: &mut Progress) -> Result<()> {
    let files: HashMap<_, _> = report.files.iter().map(|f| (f.path.as_str(), f)).collect();
    let dirs: std::collections::HashSet<_> = files
        .keys()
        .flat_map(|p| p.match_indices('/').map(|(i, _)| &p[..i]))
        .collect();
    let candidates: Vec<_> = report
        .files
        .iter()
        .filter_map(|f| {
            let (folder, ext) = f.path.rsplit_once('.')?;
            (ext.eq_ignore_ascii_case("zip") && dirs.contains(folder)).then_some((f, folder))
        })
        .collect();
    let total = candidates.len() as u64;
    for (i, (row, folder)) in candidates.into_iter().enumerate() {
        let mut active = || progress("archive", i as u64, total);
        ensure!(active(), "扫描已取消");
        if let Ok(n) = zip_matches(root, row, folder, &files, &mut active) {
            report.verified.insert(row.path.clone(), n);
        }
        ensure!(active(), "扫描已取消");
    }
    Ok(())
}

#[tauri::command]
pub async fn analyze_disk(
    app: tauri::AppHandle,
    root: String,
    request_id: String,
    deep: bool,
    progress: tauri::ipc::Channel<(String, u64, u64)>,
) -> crate::host::Reply<Report> {
    use std::{
        sync::{
            atomic::{AtomicBool, Ordering},
            Arc,
        },
        time::{Duration, Instant},
    };
    use tauri::Listener;
    let cancelled = Arc::new(AtomicBool::new(false));
    let flag = cancelled.clone();
    let listener = app.listen("cancel-disk-analysis", move |e| {
        if serde_json::from_str::<String>(e.payload()).is_ok_and(|id| id == request_id) {
            flag.store(true, Ordering::Release);
        }
    });
    let handle = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || -> crate::host::Reply<Report> {
        let library = crate::host::with_store(&handle, |s| s.library_for(&root))?;
        let mut last = Instant::now();
        let mut phase = String::new();
        let mut report_progress = |stage: &str, done: u64, total: u64| {
            if last.elapsed() >= Duration::from_millis(140) || phase != stage {
                phase = stage.to_owned();
                last = Instant::now();
                if progress.send((phase.clone(), done, total)).is_err() {
                    cancelled.store(true, Ordering::Release);
                }
            }
            !cancelled.load(Ordering::Acquire)
        };
        let mut report = scan(&library.root, &mut report_progress).map_err(|e| e.to_string())?;
        if deep {
            check_archives(&library.root, &mut report, &mut report_progress)
                .map_err(|e| e.to_string())?;
        }
        crate::host::with_store(&handle, |s| s.library_for(&root).map(|_| ()))?;
        Ok(report)
    })
    .await;
    app.unlisten(listener);
    result.map_err(|_| "磁盘分析未完成".to_owned())?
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

#[cfg(test)]
mod comparisons {
    use super::*;
    #[test]
    fn exact_only_nonempty_independent_and_unchanged() {
        let t = tempfile::tempdir().unwrap();
        let root = t.path();
        for (name, bytes) in [
            ("z", "same"),
            ("other", "size"),
            ("a.txt", "same"),
            ("b.zip", "same"),
            ("empty", ""),
            ("empty2", ""),
        ] {
            fs::write(root.join(name), bytes).unwrap();
        }
        fs::hard_link(root.join("z"), root.join("link")).unwrap();
        let report = scan(root, &mut |_, _, _| true).unwrap();
        assert_eq!(report.groups.len(), 1);
        assert_eq!(report.groups[0].len(), 3);
        assert!(report.groups[0]
            .iter()
            .all(|&i| report.files[i].size == 4 && report.files[i].path != "other"));
        assert!(scan(root, &mut |phase, _, _| phase != "hash").is_err());
        assert!(scan(root, &mut |phase, _, _| phase != "verify").is_err());
        let mut changed = false;
        let report = scan(root, &mut |phase, _, _| {
            if phase == "verify" && !changed {
                fs::write(root.join("b.zip"), "changed").unwrap();
                changed = true;
            }
            true
        })
        .unwrap();
        assert!(changed && report.skipped > 0);
        assert!(report
            .groups
            .iter()
            .flatten()
            .all(|&i| report.files[i].path != "b.zip"));
    }

    #[test]
    #[ignore = "read-only library benchmark, requires ASSET_BENCH_ROOT"]
    fn benchmark_disk() {
        let root = std::path::PathBuf::from(std::env::var_os("ASSET_BENCH_ROOT").unwrap());
        let mut report = scan(&root, &mut |_, _, _| true).unwrap();
        check_archives(
            &root.canonicalize().unwrap(),
            &mut report,
            &mut |_, _, _| true,
        )
        .unwrap();
        println!("DISK_JSON={}", serde_json::to_string(&report).unwrap());
    }
}

#[test]
fn zip_check_requires_all_members_and_same_bytes() {
    use std::io::Write;
    let t = tempfile::tempdir().unwrap();
    let root = t.path().canonicalize().unwrap();
    let mut writer = zip::ZipWriter::new(File::create(root.join("a.zip")).unwrap());
    for name in ["wrapper/x", "wrapper/y"] {
        writer
            .start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        writer.write_all(b"same").unwrap();
    }
    writer.finish().unwrap();
    fs::create_dir(root.join("a")).unwrap();
    fs::write(root.join("a/x"), b"same").unwrap();
    for (content, expected) in [("size", 0), ("same", 1)] {
        fs::write(root.join("a/y"), content).unwrap();
        let mut r = inventory(&root, &mut |_, _, _| true).unwrap();
        check_archives(&root, &mut r, &mut |_, _, _| true).unwrap();
        assert_eq!(r.verified.len(), expected);
        assert!(check_archives(&root, &mut r, &mut |_, _, _| false).is_err());
    }
}
