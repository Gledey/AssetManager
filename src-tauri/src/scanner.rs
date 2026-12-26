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

// Probe new container folders once per scan. Direct packages and asset
// subfolders take precedence over incidental numeric names deeper inside.
#[derive(Default)]
struct Probe {
    remaining: usize,
    cache: std::collections::HashMap<std::path::PathBuf, (bool, bool)>,
    regroup: bool,
}

impl Probe {
    fn inspect(&mut self, path: &Path, depth: u8) -> (bool, bool) {
        if let Some(hit) = self.cache.get(path) {
            return *hit;
        }
        let mut direct = false;
        let mut children = vec![];
        let mut numbered = false;
        let mut boundary = false;
        if depth == 0 || self.remaining == 0 {
            return (false, false);
        }
        let Ok(entries) = fs::read_dir(path) else {
            eprintln!("跳过不可读目录 {}", path.display());
            self.cache.insert(path.to_owned(), (false, false));
            return (false, false);
        };
        for entry in entries {
            if self.remaining == 0 {
                boundary = true;
                break;
            }
            self.remaining -= 1;
            let Ok(entry) = entry else {
                boundary = true;
                continue;
            };
            let child = entry.path();
            let name = entry.file_name().to_string_lossy().to_lowercase();
            if junk(&name) {
                continue;
            }
            let Ok(meta) = child.symlink_metadata() else {
                boundary = true;
                continue;
            };
            if link(&meta) {
                continue;
            }
            if meta.is_file() {
                direct = true;
                boundary |= matches!(
                    child
                        .extension()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .to_ascii_lowercase()
                        .as_str(),
                    "unitypackage" | "zip" | "rar" | "7z" | "fbx" | "blend" | "vrm"
                );
            } else if meta.is_dir() && matches!(child.join(MARKER).try_exists(), Ok(false)) {
                boundary |= matches!(
                    name.as_str(),
                    "assets" | "textures" | "materials" | "prefabs"
                );
                if crate::booth_clues::folder_id(&child).is_some() {
                    numbered = true;
                } else {
                    children.push(child);
                }
            }
        }
        let found =
            !boundary && (numbered || children.iter().any(|p| self.inspect(p, depth - 1).0));
        self.cache.insert(path.to_owned(), (found, direct));
        (found, direct)
    }
}

impl Library {
    pub fn scan(&mut self) -> Result<ScanResult> {
        self.scan_with_regroup(false)
    }

    pub fn scan_with_regroup(&mut self, regroup: bool) -> Result<ScanResult> {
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
            &mut Probe {
                remaining: 20000,
                regroup,
                ..Default::default()
            },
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
        probe: &mut Probe,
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
                || probe.inspect(&path, 3).0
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
                    probe,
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
                if (probe.regroup || !prior.categories.contains_key(&name))
                    && (id.is_some() || package)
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
                let has_direct_files = probe.inspect(&path, 3).1;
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
