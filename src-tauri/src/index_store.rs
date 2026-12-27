use crate::metadata::MARKER;
use anyhow::{bail, ensure, Context, Result};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::Write,
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;
use toml_edit::{value, DocumentMut};

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
pub struct Tree {
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub explicit: bool,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub categories: BTreeMap<String, Tree>,
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub assets: BTreeSet<String>,
}

impl Tree {
    pub fn category(&mut self, rel: &str) -> Result<&mut Self> {
        let mut node = self;
        for part in rel.split('/').filter(|s| !s.is_empty()) {
            node = node
                .categories
                .get_mut(part)
                .context("分类不存在，请刷新")?;
        }
        Ok(node)
    }
}

#[derive(Serialize, Deserialize)]
pub struct Index {
    pub schema_version: u8,
    pub library_root: String,
    pub tree: Tree,
    #[serde(default)]
    pub ignored: BTreeSet<String>,
}

pub struct Store(PathBuf);

pub struct Library {
    pub root: PathBuf,
    pub index: Index,
    pub initial: bool,
    file: PathBuf,
}

pub fn atomic_write(path: &Path, bytes: &[u8]) -> Result<()> {
    let mut temp = NamedTempFile::new_in(path.parent().context("无父目录")?)?;
    temp.write_all(bytes)?;
    temp.as_file().sync_all()?;
    temp.persist(path)
        .with_context(|| format!("写入失败，请检查文件占用和权限：{}", path.display()))?;
    Ok(())
}

fn writable(path: &Path) -> Result<()> {
    fs::create_dir_all(path)?;
    NamedTempFile::new_in(path)?;
    Ok(())
}

impl Store {
    #[cfg(test)]
    pub(crate) fn new(dir: PathBuf) -> Self {
        Self(dir)
    }

    #[cfg(test)]
    pub(crate) fn root_dir(&self) -> &Path {
        &self.0
    }

    #[allow(dead_code)] // Optional host API, also tested without extensions.
    pub fn library_for(&self, expected_root: &str) -> Result<Library> {
        let lib = self.library()?;
        ensure!(
            lib.index.library_root == expected_root,
            "资源库已切换，请刷新"
        );
        Ok(lib)
    }

    #[allow(dead_code)]
    pub fn extension_data_dir(&self, id: &str) -> Result<PathBuf> {
        ensure!(
            (1..=64).contains(&id.len())
                && !id.starts_with('-')
                && id.bytes().all(|b| b.is_ascii_lowercase()
                    || b.is_ascii_digit()
                    || matches!(b, b'-' | b'_'))
                && clean(id)? == id,
            "无效的扩展 ID"
        );
        let base = data_child(&self.0, "extensions")?;
        data_child(&base, id)
    }

    #[allow(dead_code)]
    pub(crate) fn scoped_data_dir(&self, name: &str) -> Result<PathBuf> {
        ensure!(
            component(name)
                && clean(name)? == name
                && !["config.toml", "tree_index.json", "extensions"]
                    .iter()
                    .any(|reserved| name.eq_ignore_ascii_case(reserved)),
            "无效或保留的数据目录名"
        );
        data_child(&self.0, name)
    }

    pub fn resolve() -> Result<Self> {
        if cfg!(debug_assertions) {
            let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
                .parent()
                .unwrap()
                .join(".dev-data");
            writable(&dir)?;
            return Ok(Self(dir));
        }
        let dir = std::env::current_exe()?.with_file_name("data");
        if writable(&dir).is_ok() {
            return Ok(Self(dir));
        }
        let fallback =
            PathBuf::from(std::env::var_os("LOCALAPPDATA").context("无法定位 LOCALAPPDATA")?)
                .join("AssetManager");
        writable(&fallback)?;
        Ok(Self(fallback))
    }

    pub fn get_root(&self) -> Result<Option<String>> {
        let file = self.0.join("config.toml");
        if !file.try_exists()? {
            return Ok(None);
        }
        let doc = fs::read_to_string(file)?.parse::<DocumentMut>()?;
        Ok(Some(
            doc.get("library_root")
                .and_then(|v| v.as_str())
                .context("config.toml 缺少 library_root")?
                .to_owned(),
        ))
    }

    pub fn set_root(&self, path: &str) -> Result<()> {
        let root = fs::canonicalize(path).context("资源库路径不可用")?;
        ensure!(
            root.is_dir() && !root.join(MARKER).try_exists()?,
            "请选择普通文件夹作为资源库"
        );
        ensure!(
            !fs::canonicalize(&self.0)?.starts_with(&root),
            "资源库不能包含程序数据目录"
        );
        fs::read_dir(&root)?;
        let mut doc = DocumentMut::new();
        // Verbatim Windows paths (long paths and UNC shares) require backslashes.
        let root = display(&root);
        doc["library_root"] = value(if root.starts_with(r"\\?\") {
            root
        } else {
            root.replace('\\', "/")
        });
        atomic_write(&self.0.join("config.toml"), doc.to_string().as_bytes())
    }

    pub fn library(&self) -> Result<Library> {
        let library_root = self.get_root()?.context("请先选择资源库")?;
        let root = fs::canonicalize(&library_root).context("资源库不可用，请检查路径或切换库")?;
        ensure!(
            root.is_dir() && !root.join(MARKER).try_exists()?,
            "资源库根目录无效"
        );
        let file = self.0.join("tree_index.json");
        if file.try_exists()? {
            let index: Index =
                serde_json::from_slice(&fs::read(&file)?).context("索引格式异常，已停止覆盖")?;
            if index.library_root == library_root {
                ensure!(index.schema_version == 1, "不支持该索引版本");
                return Ok(Library {
                    root,
                    index,
                    file,
                    initial: false,
                });
            }
        }
        let index = Index {
            schema_version: 1,
            library_root,
            tree: Tree::default(),
            ignored: BTreeSet::new(),
        };
        Ok(Library {
            root,
            index,
            file,
            initial: true,
        })
    }
}

// Check existing components without creating directories on read.
fn data_child(parent: &Path, name: &str) -> Result<PathBuf> {
    let path = parent.join(name);
    match path.symlink_metadata() {
        Ok(info) => ensure!(info.is_dir() && !link(&info), "数据目录必须是普通目录"),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(e.into()),
    }
    Ok(path)
}

pub fn display(path: &Path) -> String {
    dunce::simplified(path).to_string_lossy().into_owned()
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

pub fn join(parent: &str, name: &str) -> String {
    if parent.is_empty() {
        name.to_owned()
    } else {
        format!("{parent}/{name}")
    }
}

pub fn split(rel: &str) -> (&str, &str) {
    rel.rsplit_once('/').unwrap_or(("", rel))
}

pub fn component(s: &str) -> bool {
    !s.is_empty() && !s.ends_with(['.', ' ']) && !s.contains(['\\', '/', ':', '\0'])
}

pub fn clean(raw: &str) -> Result<String> {
    let s: String = raw
        .chars()
        .map(|c| {
            if c.is_control() || r#"<>:"/\|?*"#.contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    let s = s.trim().trim_end_matches(['.', ' ']);
    ensure!(
        !s.is_empty()
            && s.encode_utf16().count() <= 255
            && !junk(s)
            && !s.eq_ignore_ascii_case(MARKER),
        "名称为空、过长或为保留名称"
    );
    let stem = s.split('.').next().unwrap().trim_end().to_ascii_uppercase();
    if matches!(
        stem.as_str(),
        "AUX" | "CON" | "NUL" | "PRN" | "CONIN$" | "CONOUT$"
    ) || (stem.starts_with("COM") || stem.starts_with("LPT"))
        && stem.chars().count() == 4
        && stem.ends_with(|c: char| "0123456789¹²³".contains(c))
    {
        return Ok(format!("_{s}"));
    }
    Ok(s.into())
}

impl Library {
    pub fn save(&self) -> Result<()> {
        atomic_write(&self.file, &serde_json::to_vec_pretty(&self.index)?)
    }

    // Only normalized, root-relative components. Never descend through an asset or junction.
    pub fn path(&self, rel: &str) -> Result<PathBuf> {
        let mut path = self.root.clone();
        if rel.is_empty() {
            return Ok(path);
        }
        for part in rel.split('/') {
            ensure!(
                component(part) && !junk(part) && !path.join(MARKER).try_exists()?,
                "无效路径或资源内部路径"
            );
            path.push(part);
            let meta = path.symlink_metadata().context("目录已变化，请刷新")?;
            ensure!(meta.is_dir() && !link(&meta), "不能访问链接或非目录");
        }
        if self.index.ignored.contains(rel) {
            bail!("目录已忽略")
        }
        Ok(path)
    }

    pub fn category(&mut self, rel: &str) -> Result<PathBuf> {
        let dir = self.path(rel)?;
        self.index.tree.category(rel)?;
        ensure!(!dir.join(MARKER).try_exists()?, "此目录已是资源");
        Ok(dir)
    }

    pub fn asset(&self, rel: &str) -> Result<PathBuf> {
        let dir = self.path(rel)?;
        ensure!(
            !rel.is_empty() && dir.join(MARKER).try_exists()?,
            "资源描述文件 {MARKER} 缺失，请刷新"
        );
        Ok(dir)
    }
}
