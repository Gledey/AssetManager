//! Shared by the desktop app and assetctl. No library state or write operations.
use anyhow::{bail, ensure, Context, Result};
use std::fs;
use toml_edit::{DocumentMut, Item, Value};
use url::Url;

pub const MARKER: &str = "_meta.toml";

pub fn item_id(input: &str) -> Result<String> {
    let invalid = "请输入有效的 Booth 商品链接，例如 https://booth.pm/zh-cn/items/<商品ID>";
    let url = Url::parse(input.trim()).context(invalid)?;
    let host = url.host_str().context(invalid)?;
    ensure!(
        matches!(url.scheme(), "https" | "http")
            && (host == "booth.pm" || host.ends_with(".booth.pm")),
        invalid
    );
    let parts: Vec<_> = url.path().trim_matches('/').split('/').collect();
    let id = match parts.as_slice() {
        ["items", id] => *id,
        [locale, "items", id]
            if !locale.is_empty()
                && locale.chars().all(|c| c.is_ascii_alphabetic() || c == '-') =>
        {
            *id
        }
        _ => bail!(invalid),
    };
    ensure!(
        !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit()),
        invalid
    );
    Ok(id.into())
}

pub fn junk(name: &str) -> bool {
    [
        ".git",
        "Thumbs.db",
        "desktop.ini",
        "$RECYCLE.BIN",
        "System Volume Information",
    ]
    .iter()
    .any(|s| name.eq_ignore_ascii_case(s))
}

pub fn link(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    meta.is_symlink()
}

pub fn string(doc: &DocumentMut, key: &str) -> Option<String> {
    doc.get(key)?.as_str().map(str::to_owned)
}

pub fn list(doc: &DocumentMut, key: &str) -> Vec<String> {
    doc.get(key)
        .and_then(Item::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_owned)
        .collect()
}
