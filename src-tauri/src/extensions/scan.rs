use super::booth_clues;
use crate::{
    booth,
    scanner::{Discovery, ScanPolicy, ScanResult},
};
use std::{ops::Range, path::Path};

pub(crate) fn scan_policy(regroup: bool) -> impl ScanPolicy {
    Products {
        regroup,
        legacy: Vec::new(),
    }
}

struct Products {
    regroup: bool,
    legacy: Vec<(String, String, Range<usize>)>,
}

impl ScanPolicy for Products {
    const PROBE_DEPTH: u8 = 3;

    fn folder_id(&self, path: &Path) -> Option<String> {
        booth_clues::folder_id(path)
    }

    fn boundary(&self, name: &str, directory: bool) -> bool {
        if directory {
            matches!(name, "assets" | "textures" | "materials" | "prefabs")
        } else {
            matches!(
                name.rsplit_once('.').map(|(_, ext)| ext),
                Some("unitypackage" | "zip" | "rar" | "7z" | "fbx" | "blend" | "vrm")
            )
        }
    }

    fn regroup(&self) -> bool {
        self.regroup
    }

    fn single_package(&self, items: &[Discovery]) -> bool {
        items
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
            == 1
    }

    fn record(&mut self, root: String, id: String, range: Range<usize>) {
        self.legacy.push((root, id, range));
    }

    fn finish(self, result: &mut ScanResult) {
        for (root, id, range) in &self.legacy {
            if result.assets[range.clone()]
                .iter()
                .all(|a| booth::item_id(&a.url).ok().as_ref() == Some(id))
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
    }
}
