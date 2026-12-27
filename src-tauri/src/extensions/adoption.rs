use super::booth_clues;
use crate::{
    booth,
    index_store::{link, Library},
    metadata::{self, UpdateAssetInput, MARKER},
    version,
};
use anyhow::{ensure, Context, Result};
use std::{collections::HashSet, fs, path::Path};

#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub struct Row {
    pub path: String,
    pub id: String,
}

// Retry a transient transport or server failure once. Never retry rate limits.
pub fn request<T>(mut send: impl FnMut() -> Result<T>) -> Result<T> {
    match send() {
        Err(e)
            if e.downcast_ref::<booth::HttpStatus>()
                .is_some_and(|s| s.0 >= 500)
                || e.downcast_ref::<reqwest::Error>().is_some_and(|err| {
                    err.is_connect()
                        || err.is_timeout()
                        || err.is_body()
                        || err.status().is_some_and(|status| status.is_server_error())
                }) =>
        {
            std::thread::sleep(std::time::Duration::from_secs(2));
            send()
        }
        result => result,
    }
}

fn rate_limited(e: &anyhow::Error) -> bool {
    e.downcast_ref::<booth::HttpStatus>()
        .is_some_and(|s| s.0 == 429)
}

fn check_contents(dir: &Path, numbered: bool) -> Result<()> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let info = entry.path().symlink_metadata()?;
        ensure!(!link(&info), "含链接，需手动核对");
        ensure!(
            !entry.file_name().eq_ignore_ascii_case(MARKER),
            "目录内已有资源"
        );
        if info.is_dir() {
            ensure!(numbered, "无编号的多层目录需手动核对");
            check_contents(&entry.path(), true)?;
        }
    }
    Ok(())
}

fn validate(lib: &mut Library, row: &Row) -> Result<std::path::PathBuf> {
    let dir = lib.pending(&row.path)?;
    ensure!(dir.is_dir(), "只支持原地纳管目录");
    let prefix = booth_clues::folder_id(&dir);
    ensure!(
        prefix.as_ref().is_none_or(|id| id == &row.id),
        "编号与目录不一致"
    );
    ensure!(
        !row.id.is_empty()
            && row.id.len() <= 19
            && row.id.bytes().all(|c| c.is_ascii_digit())
            && !row.id.starts_with('0'),
        "商品编号无效"
    );
    ensure!(
        !lib.index
            .ignored
            .iter()
            .any(|p| p.starts_with(&format!("{}/", row.path))),
        "包含已忽略项"
    );
    check_contents(&dir, prefix.is_some())?;
    Ok(dir)
}

// Load once per ID. Keep the temporary image alive until all versions have committed.
#[derive(serde::Serialize, Default, Debug)]
pub struct Outcome {
    pub failures: Vec<String>,
    pub limited: usize,
    pub cancelled: usize,
}

#[cfg(test)]
pub fn write_row(lib: &mut Library, root: &str, row: &Row, fields: UpdateAssetInput) -> Result<()> {
    write_recorded(lib, root, row, fields).map(|_| ())
}
pub fn write_recorded(
    lib: &mut Library,
    root: &str,
    row: &Row,
    mut fields: UpdateAssetInput,
) -> Result<Option<String>> {
    ensure!(root == lib.index.library_root, "资源库已切换");
    let dir = validate(lib, row)?;
    if metadata::has_local_cover(&dir) {
        fields.cover_path = None;
    }
    fields.version = Some(version::existing(lib, &row.path)?);
    let cover = fields
        .cover_path
        .as_deref()
        .and_then(|p| metadata::image_ext(Path::new(p)))
        .map(|ext| format!("_cover.{ext}"));
    metadata::write(&dir, &fields, true)?;
    Ok(cover)
}

pub fn apply(
    lib: &mut Library,
    root: &str,
    rows: Vec<Row>,
    mut load: impl FnMut(&str) -> Result<booth::Product>,
    mut image: impl FnMut(&str, &Path) -> Result<tempfile::NamedTempFile>,
    mut progress: impl FnMut(usize, usize, &str) -> bool,
    mut commit: impl FnMut(&mut Library, &Row, UpdateAssetInput) -> Result<()>,
    scan: crate::scanner::ScanResult,
) -> Result<Outcome> {
    ensure!(root == lib.index.library_root, "资源库已切换，请刷新");
    ensure!(!rows.is_empty() && rows.len() <= 10000, "批量纳管数量无效");
    let mut outcome = Outcome::default();
    let mut pending: HashSet<_> = scan
        .untracked_dirs
        .iter()
        .filter(|d| d.is_dir)
        .map(|d| d.rel_path.as_str())
        .collect();
    let mut failures = vec![];
    let mut groups = std::collections::BTreeMap::<String, Vec<Row>>::new();
    for row in rows {
        if !pending.contains(row.path.as_str()) {
            failures.push(format!("{} · 已纳管、已忽略或目录已变化，请刷新", row.path));
        } else if let Err(e) = validate(lib, &row) {
            failures.push(format!("{} · {e:#}", row.path));
        } else {
            pending.remove(row.path.as_str());
            groups.entry(row.id.clone()).or_default().push(row);
        }
    }
    let total = groups.len();
    let mut limited = false;
    for (i, (id, items)) in groups.into_iter().enumerate() {
        if limited {
            outcome.limited += items.len();
            continue;
        }
        if outcome.cancelled > 0 || !progress(i, total, &id) {
            outcome.cancelled += items.len();
            continue;
        }
        let latest = load(&id).and_then(|p| {
            let fields = p.preview(lib, &id)?;
            ensure!(
                booth::item_id(&fields.url)? == id && !fields.name.trim().is_empty(),
                "BOOTH 商品信息不匹配"
            );
            Ok((fields, p))
        });
        let (latest, product) = match latest {
            Ok(data) => data,
            Err(e) => {
                limited = rate_limited(&e);
                failures.extend(items.iter().map(|row| format!("{} · {e:#}", row.path)));
                continue;
            }
        };
        let mut cover = None;
        for row in items {
            let result = (|| -> Result<()> {
                let dir = validate(lib, &row)?;
                let mut fields = UpdateAssetInput {
                    name: Some(latest.name.clone()),
                    author: Some(latest.author.clone()),
                    url: Some(latest.url.clone()),
                    published_at: Some(latest.published_at.clone()),
                    tags: Some(latest.tags.clone()),
                    is_adult: Some(latest.is_adult),
                    ..Default::default()
                };
                if let Some(url) = product.cover().filter(|_| !metadata::has_local_cover(&dir)) {
                    let file = cover.get_or_insert_with(|| {
                        let result = image(url, &std::env::temp_dir()).context("封面下载失败");
                        limited = result.as_ref().is_err_and(rate_limited);
                        result
                    });
                    let file = file.as_ref().map_err(|e| anyhow::anyhow!("{e:#}"))?;
                    let dir = validate(lib, &row)?;
                    if !metadata::has_local_cover(&dir) {
                        fields.cover_path = Some(file.path().to_string_lossy().into_owned());
                    }
                }
                commit(lib, &row, fields)
            })();
            if let Err(e) = result {
                failures.push(format!("{} · {e:#}", row.path));
            }
        }
    }
    outcome.failures = failures;
    Ok(outcome)
}
