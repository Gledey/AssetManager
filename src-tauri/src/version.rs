use crate::index_store::Library;
use anyhow::Result;
use regex::Regex;
use std::{path::Path, sync::LazyLock};

static NOISE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
    r"(?i)unity\s*20\d\d\.\d+(?:\.\d+[a-z0-9]*)?|sdk\s*\d+(?:\.\d+)*|20\d{2}[-_.]\d{1,2}[-_.]\d{1,2}|\b(?:2k|4k|8k|1024|2048|4096)\b"
).unwrap()
});
static PREFIX: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)(?:^|[\s_\-(\[【「])(?:ver\.?|version|v)[_\-\s]*(\d+(?:\.\d+){0,3}(?:[-_.]?(?:alpha|beta|rc)\d*|[a-z])?)")
        .unwrap()
});
static SUFFIX: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[\s_\-](\d+\.\d+(?:\.\d+)?)$").unwrap());

// Shared by live preview, existing-folder prefill and the actual Booth import.
// A prefixed version anywhere wins over any numeric suffix.
pub fn detect(paths: &[String]) -> String {
    let mut candidates = Vec::new();
    for path in paths {
        let p = Path::new(path);
        let Some(leaf) = p.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let ext = p
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let package = matches!(ext.as_str(), "unitypackage" | "zip" | "7z" | "rar");
        let dir = p.is_dir();
        let name = if !dir
            && (package
                || matches!(
                    ext.as_str(),
                    "fbx"
                        | "blend"
                        | "vrm"
                        | "obj"
                        | "png"
                        | "jpg"
                        | "jpeg"
                        | "webp"
                        | "psd"
                        | "pdf"
                        | "txt"
                        | "json"
                        | "gz"
                        | "tar"
                        | "exe"
                        | "dll"
                        | "mp4"
                        | "wav"
                        | "mp3"
                )) {
            p.file_stem().unwrap().to_string_lossy()
        } else {
            leaf.into()
        };
        candidates.push((
            !(package || dir),
            NOISE.replace_all(&name, " ").trim().to_owned(),
        ));
    }
    candidates.sort_by_key(|(other, _)| *other);
    for (_, name) in &candidates {
        if let Some(m) = PREFIX.captures(name) {
            return m[1].to_owned();
        }
    }
    for (_, name) in &candidates {
        if let Some(m) = SUFFIX.captures(name) {
            if m[1]
                .split('.')
                .next()
                .and_then(|s| s.parse::<u32>().ok())
                .is_some_and(|major| major < 100)
            {
                return m[1].to_owned();
            }
        }
    }
    String::new()
}

pub fn detect_external(paths: &[String]) -> String {
    use crate::index_store::{junk, link};
    let [path] = paths else { return detect(paths) };
    let dir = Path::new(path);
    if !dir.is_absolute() || !dir.symlink_metadata().is_ok_and(|m| m.is_dir() && !link(&m)) {
        return detect(paths);
    }
    let mut candidates = paths.to_vec();
    if let Ok(entries) = dir.read_dir() {
        for entry in entries.flatten() {
            let name = entry.file_name();
            if !name.eq_ignore_ascii_case(crate::metadata::MARKER) && !junk(&name.to_string_lossy())
                && entry.path().symlink_metadata().is_ok_and(|m| !link(&m))
            {
                candidates.push(entry.path().to_string_lossy().into_owned());
            }
        }
    }
    candidates[1..].sort();
    detect(&candidates)
}

pub fn existing(lib: &mut Library, rel: &str) -> Result<String> {
    let items = lib.unregistered_items(rel)?;
    let mut paths = vec![lib.root.join(rel).to_string_lossy().into_owned()];
    paths.extend(
        items
            .into_iter()
            .map(|entry| lib.root.join(entry.rel_path).to_string_lossy().into_owned()),
    );
    Ok(detect(&paths))
}
