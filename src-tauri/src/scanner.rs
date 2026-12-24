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
}

#[derive(Default, Serialize)]
pub struct ScanResult {
    pub library_root: String,
    pub tree: Tree,
    pub assets: Vec<Asset>,
    pub untracked_dirs: Vec<Discovery>,
    pub missing_toml_dirs: Vec<String>,
    pub ignored_count: usize,
}

impl Library {
    pub fn scan(&mut self) -> Result<ScanResult> {
        let mut result = ScanResult {
            library_root: self.index.library_root.clone(),
            ignored_count: self.index.ignored.len(),
            ..Default::default()
        };
        let mut managed = Vec::new();
        let mut tree = self.walk(&self.root, "", &self.index.tree, &mut result, &mut managed)?;
        result.assets = managed
            .par_iter()
            .map(|(path, rel)| {
                metadata::read(path, rel, false)
                    .map(|d| d.asset)
                    .with_context(|| format!("读取资源失败：{rel}"))
            })
            .collect::<Result<_>>()?;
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
    ) -> Result<Tree> {
        let mut tree = Tree::default();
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
            } else if self.initial || prior.categories.contains_key(&name) {
                let empty = Tree::default();
                let old = prior.categories.get(&name).unwrap_or(&empty);
                tree.categories
                    .insert(name, self.walk(&path, &rel, old, result, managed)?);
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
                });
            }
        }
        Ok(tree)
    }
}
