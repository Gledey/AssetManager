use crate::{
    host::{with_store, Reply},
    index_store::{clean, display, junk, link, split},
    metadata::{self, MARKER},
};
use anyhow::{ensure, Context, Result};
use std::{
    collections::VecDeque,
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::DialogExt;
use tempfile::NamedTempFile;
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

#[derive(Default)]
pub(crate) struct ExportHistory(Mutex<VecDeque<(String, PathBuf)>>);

impl ExportHistory {
    pub(crate) fn record(&self, request_id: String, path: PathBuf) {
        let mut history = self.0.lock().unwrap_or_else(|e| e.into_inner());
        history.retain(|(id, _)| id != &request_id);
        history.push_back((request_id, path));
        if history.len() > 64 {
            history.pop_front();
        }
    }

    pub(crate) fn lookup(&self, request_id: &str) -> Option<PathBuf> {
        let history = self.0.lock().unwrap_or_else(|e| e.into_inner());
        history.iter().find(|(id, _)| id == request_id).map(|(_, path)| path.clone())
    }
}

pub(crate) fn check_exported_file(path: &Path) -> Result<PathBuf> {
    let missing = "导出文件不存在或已被移动";
    let meta = path.symlink_metadata().context(missing)?;
    ensure!(meta.is_file() && !link(&meta), "导出文件必须为普通非链接文件");
    fs::canonicalize(path).context(missing)
}

#[cfg(windows)]
fn select_in_explorer(path: &Path) -> bool {
    use std::{ffi::c_void, os::windows::ffi::OsStrExt, ptr};

    #[link(name = "ole32")]
    extern "system" {
        fn CoInitializeEx(reserved: *mut c_void, flags: u32) -> i32;
        fn CoUninitialize();
    }
    #[link(name = "shell32")]
    extern "system" {
        fn ILCreateFromPathW(path: *const u16) -> *mut c_void;
        fn ILFree(pidl: *mut c_void);
        fn SHOpenFolderAndSelectItems(
            pidl: *const c_void,
            count: u32,
            children: *const *const c_void,
            flags: u32,
        ) -> i32;
    }

    const COINIT_APARTMENTTHREADED: u32 = 0x2;
    const RPC_E_CHANGED_MODE: i32 = 0x80010106u32 as i32;
    let wide: Vec<u16> = dunce::simplified(path)
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect();
    // SAFETY: The terminated path lives through PIDL creation. With zero children
    // the Shell selects the absolute PIDL itself. Release it before leaving COM.
    unsafe {
        let hr = CoInitializeEx(ptr::null_mut(), COINIT_APARTMENTTHREADED);
        if hr < 0 && hr != RPC_E_CHANGED_MODE {
            return false;
        }
        let pidl = ILCreateFromPathW(wide.as_ptr());
        let selected = if pidl.is_null() {
            false
        } else {
            let result = SHOpenFolderAndSelectItems(pidl, 0, ptr::null(), 0);
            ILFree(pidl);
            result >= 0
        };
        if matches!(hr, 0 | 1) {
            CoUninitialize();
        }
        selected
    }
}

#[tauri::command]
pub async fn reveal_exported_archive(app: AppHandle, request_id: String) -> Reply<()> {
    tauri::async_runtime::spawn_blocking(move || -> Result<()> {
        let path = app
            .state::<ExportHistory>()
            .lookup(&request_id)
            .context("未找到该导出记录")?;
        let path = check_exported_file(&path)?;
        #[cfg(windows)]
        if select_in_explorer(&path) {
            return Ok(());
        }
        let parent = path.parent().context("缺少导出目录")?;
        open::that(dunce::simplified(parent)).context("无法打开导出目录")
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| format!("{e:#}"))
}

fn check_destination(dir: &Path, dest: &Path) -> Result<PathBuf> {
    match dest.symlink_metadata() {
        Ok(meta) => ensure!(!link(&meta) && meta.is_file(), "目标必须是普通非链接文件"),
        Err(e) if e.kind() == io::ErrorKind::NotFound => (),
        Err(e) => return Err(e).context("无法检查压缩包保存路径"),
    }
    let parent = fs::canonicalize(dest.parent().context("缺少保存目录")?)?;
    ensure!(parent.is_dir(), "保存目录无效");
    ensure!(
        !parent.starts_with(fs::canonicalize(dir)?),
        "不能将压缩包保存到正在导出的资源目录内"
    );
    Ok(parent)
}

fn file_options(path: &Path, size: u64) -> SimpleFileOptions {
    let ext = path.extension().and_then(|s| s.to_str()).unwrap_or_default();
    let method = match ext.to_ascii_lowercase().as_str() {
        "zip" | "7z" | "rar" | "gz" | "bz2" | "xz" | "zst" | "unitypackage" | "png"
        | "jpg" | "jpeg" | "webp" | "gif" | "mp4" | "mkv" | "mov" | "webm" | "mp3"
        | "ogg" | "flac" | "aac" | "m4a" | "woff2" | "br" => CompressionMethod::Stored,
        _ => CompressionMethod::Deflated,
    };
    SimpleFileOptions::default()
        .compression_method(method)
        .large_file(size >= u32::MAX as u64)
}

pub(crate) fn write_asset_archive(dir: &Path, dest: &Path) -> Result<()> {
    let root = dir.symlink_metadata()?;
    ensure!(root.is_dir() && !link(&root), "资源目录无效或为链接");
    let marker = metadata::export_marker(dir)?;
    let parent = check_destination(dir, dest)?;
    let mut temp = NamedTempFile::new_in(&parent)?;
    let mut zip = ZipWriter::new(temp.as_file_mut());
    zip.start_file(MARKER, file_options(Path::new(MARKER), marker.len() as u64))?;
    zip.write_all(&marker)?;

    // Keep native paths for disk access and build ZIP names component by component.
    let mut pending = vec![(dir.to_owned(), String::new())];
    while let Some((folder, prefix)) = pending.pop() {
        let info = folder.symlink_metadata()?;
        ensure!(info.is_dir() && !link(&info), "目录已改变或为链接：{}", display(&folder));
        for entry in fs::read_dir(&folder)? {
            let entry = entry?;
            let name = entry.file_name().into_string().map_err(|_| {
                anyhow::anyhow!("文件名不是有效的 UTF-8：{}", display(&entry.path()))
            })?;
            let path = entry.path();
            let meta = path.symlink_metadata()?;
            ensure!(!link(&meta), "无法导出链接或目录联接：{}", display(&path));
            if junk(&name) || (prefix.is_empty() && name.eq_ignore_ascii_case(MARKER)) {
                continue;
            }
            ensure!(!name.contains(['\\', ':']), "不支持的压缩包条目名称：{name}");
            let relative = format!("{prefix}{name}");
            if meta.is_dir() {
                let child = format!("{relative}/");
                zip.add_directory(&child, SimpleFileOptions::default())?;
                pending.push((path, child));
            } else {
                ensure!(meta.is_file(), "无法导出特殊文件：{}", display(&path));
                let mut file = fs::File::open(&path)
                    .with_context(|| format!("无法打开 {}", display(&path)))?;
                zip.start_file(relative, file_options(&path, meta.len()))?;
                io::copy(&mut file, &mut zip)
                    .with_context(|| format!("无法打包 {}", display(&path)))?;
            }
        }
    }
    zip.finish()?.sync_all()?;
    // A save dialog can target a junction. Do not follow a redirected parent at publish time.
    ensure!(check_destination(dir, dest)? == parent, "保存目录已改变");
    temp.persist(parent.join(dest.file_name().context("缺少压缩包文件名")?))
        .context("保存压缩包失败")?;
    Ok(())
}

#[derive(Clone, serde::Serialize)]
struct ExportStarted<'a> {
    request_id: &'a str,
    rel_path: &'a str,
    file_name: &'a str,
}

#[tauri::command]
pub async fn export_asset_archive(
    app: AppHandle,
    rel_path: String,
    request_id: String,
) -> Reply<Option<String>> {
    let dir = with_store(&app, |s| s.library()?.asset(&rel_path))?;
    let name = clean(split(&rel_path).1).unwrap_or_else(|_| "资源".to_owned());
    tauri::async_runtime::spawn_blocking(move || -> Result<Option<String>> {
        let Some(file) = app
            .dialog()
            .file()
            .set_title("导出资源压缩包")
            .set_file_name(format!("{name}.zip"))
            .add_filter("ZIP 压缩包", &["zip"])
            .blocking_save_file()
        else {
            return Ok(None);
        };
        let mut path = file.into_path().context("请选择本地文件")?;
        if !path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("zip")) {
            path.as_mut_os_string().push(".zip");
            ensure!(
                !path.try_exists()?,
                "补全后缀后文件已存在，请明确选择目标 .zip 文件"
            );
        }
        check_destination(&dir, &path)?;
        let file_name = path.file_name().context("缺少压缩包文件名")?.to_string_lossy();
        app.emit(
            "archive-export-started",
            ExportStarted {
                request_id: &request_id,
                rel_path: &rel_path,
                file_name: &file_name,
            },
        )?;
        write_asset_archive(&dir, &path)?;
        app.state::<ExportHistory>().record(request_id, path.clone());
        Ok(Some(display(&path)))
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| format!("{e:#}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{collections::BTreeMap, io::Read};
    use tempfile::tempdir;
    use zip::ZipArchive;

    fn make_link(target: &Path, alias: &Path, is_dir: bool) -> Result<()> {
        #[cfg(unix)]
        {
            let _ = is_dir;
            std::os::unix::fs::symlink(target, alias)?;
        }
        #[cfg(windows)]
        {
            let created = if is_dir {
                std::os::windows::fs::symlink_dir(target, alias)
            } else {
                std::os::windows::fs::symlink_file(target, alias)
            };
            if let Err(e) = created {
                if e.raw_os_error() == Some(1314) {
                    let dir_target = if is_dir {
                        target.to_path_buf()
                    } else {
                        target.parent().unwrap().to_path_buf()
                    };
                    assert!(std::process::Command::new("cmd")
                        .args(["/c", "mklink", "/J"])
                        .arg(alias)
                        .arg(dir_target)
                        .output()?
                        .status
                        .success());
                } else {
                    return Err(e.into());
                }
            }
        }
        Ok(())
    }

    #[test]
    fn exports_flat_archive_with_stripped_created_at_cover_nested_empty_dirs_and_methods() -> Result<()> {
        let tmp = tempdir()?;
        let asset = tmp.path().join("1234567 雨衣");
        fs::create_dir_all(asset.join("Textures/Nested"))?;
        fs::create_dir_all(asset.join("EmptyFolder/SubEmpty"))?;
        let raw_meta = "# comment\nname = \"Raincoat\"\nurl = \"https://booth.pm/items/1234567\"\ncreated_at = \"2025-05-01T12:00:00.000+08:00\"\ncover = \"_cover.jpg\"\nalias = \"我的雨衣\"\ndescription = \"备注说明\"\ntags = [\"VRChat\"]\n\n[[extra_urls]]\nlabel = \"说明\"\nurl = \"https://example.com\"\n";
        fs::write(asset.join("_meta.toml"), raw_meta)?;
        fs::write(asset.join("_cover.jpg"), b"fake-jpeg-bytes")?;
        fs::write(asset.join("desktop.ini"), b"[ViewState]\r\nLogo=.\\_cover.jpg\r\n")?;
        fs::write(asset.join("Thumbs.db"), b"junk")?;
        fs::write(asset.join("Textures/Thumbs.db"), b"nested-junk")?;
        fs::write(asset.join("Model_v1.2.unitypackage"), b"already-compressed-payload")?;
        fs::write(asset.join("Textures/Nested/説明.txt"), "说明内容".repeat(20))?;

        let dest = tmp.path().join("out.zip");
        write_asset_archive(&asset, &dest)?;

        // Source _meta.toml must remain untouched byte-for-byte.
        assert_eq!(fs::read(asset.join("_meta.toml"))?, raw_meta.as_bytes());

        let mut archive = ZipArchive::new(fs::File::open(&dest)?)?;
        let mut entries = BTreeMap::new();
        for i in 0..archive.len() {
            let mut file = archive.by_index(i)?;
            let mut data = Vec::new();
            file.read_to_end(&mut data)?;
            entries.insert(file.name().to_owned(), (file.compression(), file.is_dir(), data));
        }

        // Flat root: never wrapped inside "1234567 雨衣/".
        assert!(entries.keys().all(|k| !k.starts_with("1234567")));
        assert!(!entries.contains_key("desktop.ini"));
        assert!(!entries.contains_key("Thumbs.db"));
        assert!(!entries.contains_key("Textures/Thumbs.db"));

        // _meta.toml has created_at removed and all other content preserved.
        let (meta_method, meta_dir, meta_bytes) = entries.get("_meta.toml").expect("_meta.toml");
        assert_eq!(*meta_method, CompressionMethod::Deflated);
        assert!(!*meta_dir);
        let meta_text = String::from_utf8(meta_bytes.clone())?;
        assert!(!meta_text.contains("created_at"));
        assert!(meta_text.contains("# comment"));
        assert!(meta_text.contains("alias = \"我的雨衣\""));
        assert!(meta_text.contains("description = \"备注说明\""));
        assert!(meta_text.contains("[[extra_urls]]"));

        // Cover and compressed formats use Stored; text uses Deflated.
        assert_eq!(entries.get("_cover.jpg").unwrap().0, CompressionMethod::Stored);
        assert_eq!(entries.get("_cover.jpg").unwrap().2, b"fake-jpeg-bytes");
        assert_eq!(
            entries.get("Model_v1.2.unitypackage").unwrap().0,
            CompressionMethod::Stored
        );
        assert_eq!(
            entries.get("Textures/Nested/説明.txt").unwrap().0,
            CompressionMethod::Deflated
        );
        assert_eq!(
            entries.get("Textures/Nested/説明.txt").unwrap().2,
            "说明内容".repeat(20).as_bytes()
        );
        assert!(entries.get("EmptyFolder/").is_some_and(|(_, is_dir, _)| *is_dir));
        assert!(entries.get("EmptyFolder/SubEmpty/").is_some_and(|(_, is_dir, _)| *is_dir));

        // Unpacking the archive produces a directory readable by Core read_direct_meta.
        let unpacked = tmp.path().join("unpacked");
        fs::create_dir(&unpacked)?;
        for (name, (_, is_dir, data)) in &entries {
            let target = unpacked.join(name);
            if *is_dir {
                fs::create_dir_all(&target)?;
            } else {
                if let Some(p) = target.parent() {
                    fs::create_dir_all(p)?;
                }
                fs::write(&target, data)?;
            }
        }
        let (_, imported) = metadata::read_direct_meta(&unpacked).expect("direct meta");
        assert_eq!(imported.url, "https://booth.pm/items/1234567");
        assert_eq!(imported.alias, "我的雨衣");
        assert_eq!(imported.created_at, "");
        assert!(imported.has_local_cover);
        Ok(())
    }

    #[test]
    fn rejects_self_destination_invalid_targets_links_and_preserves_existing_archive() -> Result<()> {
        let tmp = tempdir()?;
        let asset = tmp.path().join("asset");
        fs::create_dir_all(asset.join("sub"))?;
        fs::write(asset.join("_meta.toml"), "name = \"Asset\"\ncreated_at = \"2025-01-01T00:00:00Z\"\n")?;
        fs::write(asset.join("body.txt"), "hello")?;

        // Destination inside asset root or subdirectory is rejected.
        assert!(write_asset_archive(&asset, &asset.join("inside.zip")).is_err());
        assert!(write_asset_archive(&asset, &asset.join("sub/inside.zip")).is_err());

        // Destination that is a directory is rejected.
        let dir_dest = tmp.path().join("existing_dir");
        fs::create_dir(&dir_dest)?;
        assert!(write_asset_archive(&asset, &dir_dest).is_err());

        // Overwriting an existing ordinary .zip succeeds.
        let dest = tmp.path().join("saved.zip");
        fs::write(&dest, b"old-archive")?;
        write_asset_archive(&asset, &dest)?;
        assert_ne!(fs::read(&dest)?, b"old-archive");

        // Link inside asset fails and preserves existing destination archive untouched.
        let previous = fs::read(&dest)?;
        let outside = tmp.path().join("outside");
        fs::create_dir(&outside)?;
        fs::write(outside.join("secret.txt"), "secret")?;
        make_link(&outside, &asset.join("linked"), true)?;
        assert!(write_asset_archive(&asset, &dest).is_err());
        assert_eq!(fs::read(&dest)?, previous);
        Ok(())
    }

    #[test]
    fn export_history_bounds_size_and_promotes_updated_id() {
        let history = ExportHistory::default();
        assert!(history.lookup("missing").is_none());
        for i in 0..65 {
            history.record(format!("req-{i}"), PathBuf::from(format!("C:/out/{i}.zip")));
        }
        assert!(history.lookup("req-0").is_none());
        assert_eq!(history.lookup("req-1"), Some(PathBuf::from("C:/out/1.zip")));
        assert_eq!(history.lookup("req-64"), Some(PathBuf::from("C:/out/64.zip")));
        // Re-recording req-1 moves it to the back so the next eviction drops req-2.
        history.record("req-1".into(), PathBuf::from("C:/out/1-new.zip"));
        history.record("req-65".into(), PathBuf::from("C:/out/65.zip"));
        assert!(history.lookup("req-2").is_none());
        assert_eq!(
            history.lookup("req-1"),
            Some(PathBuf::from("C:/out/1-new.zip"))
        );
    }

    #[test]
    fn check_exported_file_accepts_regular_file_and_rejects_missing_dir_or_link() -> Result<()> {
        let tmp = tempdir()?;
        let zip = tmp.path().join("A, B 中文.zip");
        fs::write(&zip, b"zip-data")?;
        assert_eq!(check_exported_file(&zip)?, fs::canonicalize(&zip)?);

        // Missing file reports friendly error.
        let missing = tmp.path().join("gone.zip");
        assert!(check_exported_file(&missing)
            .unwrap_err()
            .to_string()
            .contains("不存在"));

        // Directory is rejected.
        let folder = tmp.path().join("folder");
        fs::create_dir(&folder)?;
        assert!(check_exported_file(&folder).is_err());

        // Link / junction is rejected.
        let linked = tmp.path().join("linked.zip");
        make_link(&zip, &linked, false)?;
        assert!(check_exported_file(&linked).is_err());
        Ok(())
    }
}
