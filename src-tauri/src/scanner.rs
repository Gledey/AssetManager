use crate::{
    index_store::{join, junk, link, Library, Tree},
    metadata::{self, Asset, MARKER},
};
use anyhow::{Context, Result};
use rayon::prelude::*;
use serde::Serialize;
use std::{fs, path::Path};

#[derive(Serialize)]
pub struct Discovery {
    pub rel_path: String,
    pub is_dir: bool,
    pub has_direct_files: bool,
    pub folder_id: Option<String>,
}

#[derive(Default, Serialize)]
pub struct ScanResult {
    pub library_root: String,
    #[serde(skip)]
    legacy: Vec<(String, String, std::ops::Range<usize>)>,
    pub product_roots: std::collections::BTreeMap<String, String>,
    pub tree: Tree,
    pub assets: Vec<Asset>,
    pub untracked_dirs: Vec<Discovery>,
    pub missing_toml_dirs: Vec<String>,
    pub ignored_count: usize,
}

// A newly copied collection can contain numbered products below an unknown category.
// Look through ordinary directories only; never inspect the inside of a managed asset.
fn has_numbered_child(path: &Path, depth: u8) -> Result<bool> {
    if depth == 0 {
        return Ok(false);
    }
    for entry in fs::read_dir(path)? {
        let entry = entry?;
        let child = entry.path();
        if junk(&entry.file_name().to_string_lossy()) {
            continue;
        }
        let meta = child.symlink_metadata()?;
        if meta.is_dir()
            && !link(&meta)
            && !child.join(MARKER).try_exists()?
            && (crate::booth_clues::folder_id(&child).is_some()
                || has_numbered_child(&child, depth - 1)?)
        {
            return Ok(true);
        }
    }
    Ok(false)
}

impl Library {
    pub fn scan(&mut self) -> Result<ScanResult> {
        let mut result = ScanResult {
            library_root: self.index.library_root.clone(),
            ignored_count: self.index.ignored.len(),
            ..Default::default()
        };
        let mut managed = Vec::new();
        let mut tree = self.walk(
            &self.root,
            "",
            &self.index.tree,
            &mut result,
            &mut managed,
            false,
        )?;
        result.assets = managed
            .par_iter()
            .map(|(path, rel)| {
                metadata::read(path, rel, false)
                    .map(|d| d.asset)
                    .with_context(|| format!("读取资源失败：{rel}"))
            })
            .collect::<Result<_>>()?;
        for (root, id, range) in &result.legacy {
            if result.assets[range.clone()]
                .iter()
                .all(|a| crate::booth::item_id(&a.url).ok().as_ref() == Some(id))
            {
                let prefix = format!("{root}/");
                result
                    .untracked_dirs
                    .retain(|d| !d.rel_path.starts_with(&prefix));
                for a in &result.assets[range.clone()] {
                    result
                        .product_roots
                        .insert(a.rel_path.clone(), root.clone());
                }
            }
        }
        result.assets.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));
        result.tree = tree.clone();
        // Retain missing markers only in the persisted snapshot until explicitly resolved.
        for rel in &result.missing_toml_dirs {
            let (parent, name) = crate::index_store::split(rel);
            tree.category(parent)?.assets.insert(name.into());
        }
        self.index.tree = tree;
        self.save()?;
        self.initial = false;
        Ok(result)
    }

    fn walk(
        &self,
        dir: &Path,
        parent: &str,
        prior: &Tree,
        result: &mut ScanResult,
        managed: &mut Vec<(std::path::PathBuf, String)>,
        inside_product: bool,
    ) -> Result<Tree> {
        let mut tree = Tree {
            explicit: prior.explicit,
            ..Default::default()
        };
        for entry in fs::read_dir(dir).with_context(|| format!("无法扫描 {}", dir.display()))? {
            let entry = entry?;
            let name = entry
                .file_name()
                .into_string()
                .map_err(|_| anyhow::anyhow!("目录名编码无效"))?;
            let rel = join(parent, &name);
            if junk(&name) || self.index.ignored.contains(&rel) {
                continue;
            }
            let info = fs::symlink_metadata(entry.path())?;
            if !info.is_dir() && info.is_file() && !link(&info) {
                if !name.eq_ignore_ascii_case(MARKER) {
                    result.untracked_dirs.push(Discovery {
                        rel_path: rel,
                        is_dir: false,
                        has_direct_files: true,
                        folder_id: None,
                    });
                }
                continue;
            }
            if !info.is_dir() || link(&info) {
                continue;
            }
            let path = entry.path();
            if path.join(MARKER).try_exists()? {
                tree.assets.insert(name);
                managed.push((path, rel));
            } else if prior.assets.contains(&name) {
                result.missing_toml_dirs.push(rel);
            } else if self.initial
                || inside_product
                || prior.categories.contains_key(&name)
                || crate::booth_clues::folder_id(&path).is_some()
                || has_numbered_child(&path, 3)?
            {
                let empty = Tree::default();
                let old = prior.categories.get(&name).unwrap_or(&empty);
                let id = crate::booth_clues::folder_id(&path)
                    .filter(|_| !old.explicit && !inside_product);
                let start = result.untracked_dirs.len();
                let known = managed.len();
                let missing = result.missing_toml_dirs.len();
                // Preserve nested legacy markers and missing-marker recovery on old indexes.
                let child = self.walk(
                    &path,
                    &rel,
                    old,
                    result,
                    managed,
                    inside_product || id.is_some(),
                )?;
                let items = &result.untracked_dirs[start..];
                let package = !inside_product
                    && !old.explicit
                    && child.categories.is_empty()
                    && items
                        .iter()
                        .filter(|d| {
                            !d.is_dir
                                && matches!(
                                    Path::new(&d.rel_path)
                                        .extension()
                                        .unwrap_or_default()
                                        .to_string_lossy()
                                        .to_ascii_lowercase()
                                        .as_str(),
                                    "unitypackage" | "zip" | "7z" | "rar" | "vrm"
                                )
                        })
                        .count()
                        == 1;
                if (id.is_some() || package)
                    && known == managed.len()
                    && missing == result.missing_toml_dirs.len()
                    && !self
                        .index
                        .ignored
                        .iter()
                        .any(|p| p.starts_with(&format!("{rel}/")))
                {
                    result.untracked_dirs.truncate(start);
                    result.untracked_dirs.push(Discovery {
                        rel_path: rel,
                        is_dir: true,
                        has_direct_files: true,
                        folder_id: id,
                    });
                } else {
                    if let Some(id) = id.filter(|_| managed.len() > known) {
                        // Decide after reading metadata whether loose files belong to this ID.
                        result.legacy.push((rel.clone(), id, known..managed.len()));
                    }
                    tree.categories.insert(name, child);
                }
            } else {
                // Only ask about the outermost undecided folder. Its children may be asset content.
                let mut has_direct_files = false;
                for child in fs::read_dir(path)? {
                    let child = child?;
                    if !junk(&child.file_name().to_string_lossy()) && child.file_type()?.is_file() {
                        has_direct_files = true;
                        break;
                    }
                }
                result.untracked_dirs.push(Discovery {
                    rel_path: rel,
                    is_dir: true,
                    has_direct_files,
                    folder_id: None,
                });
            }
        }
        Ok(tree)
    }
}
