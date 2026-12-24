//! Windows Explorer folder pictures. Paths in desktop.ini are always relative.
use crate::index_store::{atomic_write, link};
use anyhow::{ensure, Context, Result};
use std::{
    ffi::c_void,
    fs, io,
    os::windows::{ffi::OsStrExt, fs::MetadataExt},
    path::Path,
};

const READONLY: u32 = 0x01;
const HIDDEN: u32 = 0x02;
const SYSTEM: u32 = 0x04;
const NORMAL: u32 = 0x80;
const SHCNE_UPDATEITEM: i32 = 0x00002000;
const SHCNF_PATHW: u32 = 0x0005;

#[link(name = "kernel32")]
unsafe extern "system" {
    fn SetFileAttributesW(path: *const u16, attributes: u32) -> i32;
}

#[link(name = "shell32")]
unsafe extern "system" {
    fn SHChangeNotify(event: i32, flags: u32, first: *const c_void, second: *const c_void);
}

fn wide(path: &Path) -> Vec<u16> {
    path.as_os_str().encode_wide().chain([0]).collect()
}

fn attributes(path: &Path, flags: u32) -> Result<()> {
    let flags = flags & !NORMAL;
    let name = wide(path);
    // SAFETY: name is a live, null-terminated UTF-16 buffer for the duration of the call.
    if unsafe { SetFileAttributesW(name.as_ptr(), if flags == 0 { NORMAL } else { flags }) } == 0 {
        return Err(io::Error::last_os_error())
            .with_context(|| format!("无法设置属性：{}", path.display()));
    }
    Ok(())
}

fn ini_flags(path: &Path) -> Result<Option<u32>> {
    match path.symlink_metadata() {
        Ok(info) => {
            ensure!(info.is_file() && !link(&info), "desktop.ini 必须是普通文件");
            Ok(Some(info.file_attributes()))
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

fn notify(dir: &Path) {
    let name = wide(dunce::simplified(dir));
    // SAFETY: SHCNF_PATHW accepts a null-terminated UTF-16 path. UPDATEITEM needs no second path.
    unsafe {
        SHChangeNotify(
            SHCNE_UPDATEITEM,
            SHCNF_PATHW,
            name.as_ptr().cast(),
            std::ptr::null(),
        )
    };
}

pub fn sync(dir: &Path, cover: Option<&Path>) -> Result<()> {
    let ini = dir.join("desktop.ini");
    let folder = dir.metadata()?.file_attributes();
    let previous = ini_flags(&ini)?;
    if let Some(flags) = previous {
        attributes(&ini, flags & !(HIDDEN | SYSTEM | READONLY))?;
    }
    let result = (|| -> Result<()> {
        if let Some(path) = cover {
            let name = path
                .file_name()
                .and_then(|s| s.to_str())
                .context("封面文件名无效")?;
            ensure!(!name.contains(['\r', '\n']), "封面文件名无效");
            let text =
                format!("[ViewState]\r\nMode=\r\nVid=\r\nFolderType=Generic\r\nLogo=.\\{name}\r\n");
            // ASCII works for generated names. Use Unicode INI encoding for user-named images.
            let bytes = if text.is_ascii() {
                text.into_bytes()
            } else {
                std::iter::once(0xfeffu16)
                    .chain(text.encode_utf16())
                    .flat_map(u16::to_le_bytes)
                    .collect()
            };
            atomic_write(&ini, &bytes)?;
            attributes(&ini, HIDDEN | SYSTEM)?;
            attributes(dir, folder | READONLY)?;
        } else {
            if previous.is_some() {
                fs::remove_file(&ini)?;
            }
            if folder & READONLY != 0 {
                attributes(dir, folder & !READONLY)?;
            }
        }
        Ok(())
    })();
    if let Err(err) = result {
        if let Some(flags) = previous {
            let _ = attributes(&ini, flags);
        }
        return Err(err);
    }
    notify(dir);
    Ok(())
}

// Restore only the original shell settings if an adoption cannot be committed.
pub fn snapshot(dir: &Path) -> Result<impl FnOnce(&Path) -> Result<()>> {
    let ini = dir.join("desktop.ini");
    let original = ini_flags(&ini)?
        .map(|flags| fs::read(&ini).map(|bytes| (flags, bytes)))
        .transpose()?;
    let folder = dir.metadata()?.file_attributes();
    Ok(move |dir: &Path| {
        let file = dir.join("desktop.ini");
        drop(prepare_removal(dir)?);
        if let Some((flags, bytes)) = original {
            atomic_write(&file, &bytes)?;
            attributes(&file, flags)?;
        } else if file.try_exists()? {
            fs::remove_file(file)?;
        }
        attributes(dir, folder)?;
        notify(dir);
        Ok(())
    })
}

// A failed recycle must leave the original folder usable, including its Explorer attributes.
pub fn prepare_removal(dir: &Path) -> Result<impl FnOnce() -> Result<()> + '_> {
    let ini = dir.join("desktop.ini");
    let folder = dir.metadata()?.file_attributes();
    let previous = ini_flags(&ini)?;
    if let Some(flags) = previous {
        attributes(&ini, flags & !(HIDDEN | SYSTEM | READONLY))?;
    }
    if folder & READONLY != 0 {
        if let Err(err) = attributes(dir, folder & !READONLY) {
            if let Some(flags) = previous {
                let _ = attributes(&ini, flags);
            }
            return Err(err);
        }
    }
    Ok(move || {
        attributes(dir, folder)?;
        if let Some(flags) = previous {
            attributes(&ini, flags)?;
        }
        Ok(())
    })
}
