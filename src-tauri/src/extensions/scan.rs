use super::booth_clues;
use crate::scanner::{Discovery, ScanPolicy};
use std::path::Path;

pub(crate) fn scan_policy(regroup: bool) -> impl ScanPolicy {
    Products { regroup }
}

struct Products {
    regroup: bool,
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
}
