use crate::{
    booth_clues,
    index_store::{link, Library},
    metadata::{self, UpdateAssetInput, MARKER},
    version,
};
use anyhow::{ensure, Result};
use std::{collections::HashSet, fs, path::Path};

#[derive(serde::Deserialize)]
pub struct Row {
    pub path: String,
    pub id: String,
    pub title: String,
    pub shop: String,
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

// Revalidate under the store lock. No source copying, renaming or deletion.
// Each marker commits independently, so a refresh recovers interrupted batches.
pub fn apply(lib: &mut Library, root: &str, rows: Vec<Row>) -> Result<Vec<String>> {
    ensure!(root == lib.index.library_root, "资源库已切换，请刷新");
    ensure!(!rows.is_empty() && rows.len() <= 10000, "批量纳管数量无效");
    let scan = lib.scan()?;
    let mut pending: HashSet<_> = scan
        .untracked_dirs
        .iter()
        .filter(|d| d.is_dir)
        .map(|d| d.rel_path.as_str())
        .collect();
    let mut failures = vec![];
    for row in rows {
        let result = (|| -> Result<()> {
            ensure!(
                pending.remove(row.path.as_str()),
                "已纳管、已忽略或目录已变化，请刷新"
            );
            let dir = lib.pending(&row.path)?;
            ensure!(dir.is_dir(), "只支持原地纳管目录");
            ensure!(
                !lib.index
                    .ignored
                    .iter()
                    .any(|p| p.starts_with(&format!("{}/", row.path))),
                "包含已忽略项"
            );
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
                !row.title.trim().is_empty() && row.title.len() <= 4096 && row.shop.len() <= 4096,
                "商品信息无效"
            );
            check_contents(&dir, prefix.is_some())?;
            let fields = UpdateAssetInput {
                name: Some(row.title),
                author: Some(row.shop),
                url: Some(format!("https://booth.pm/ja/items/{}", row.id)),
                version: Some(version::existing(lib, &row.path)?),
                ..Default::default()
            };
            metadata::write(&dir, &fields, true)
        })();
        if let Err(e) = result {
            failures.push(format!("{} · {e:#}", row.path));
        }
    }
    Ok(failures)
}
