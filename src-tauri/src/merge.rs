//! Plan collisions before staging external copies or moving library entries.
use crate::{
    booth,
    index_store::{clean, junk, link, Library},
    library::copy_entry,
    metadata::{self, UpdateAssetInput, MARKER},
    version,
};
use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    time::SystemTime,
};

#[derive(Deserialize, Serialize, Debug, PartialEq)]
pub struct MergeConflict {
    pub source: String,
    pub name: String,
    pub existing_name: String,
    pub incoming_is_dir: bool,
    pub existing_is_dir: bool,
    pub suggested_name: String,
    pub existing_stamp: Option<String>, // None denotes an earlier incoming item.
}

#[derive(Deserialize, Debug, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum ConflictAction {
    Overwrite,
    Skip,
    Rename,
}

#[derive(Serialize)]
#[serde(untagged)]
pub enum MergeCheck {
    External(Vec<MergeConflict>),
    Library {
        conflicts: Vec<MergeConflict>,
        source_stamps: Vec<String>,
    },
}

#[derive(Deserialize)]
pub struct MergeRequest {
    pub root: String,
    pub item_id: String,
    pub asset_rel_path: String,
    pub sources: Vec<String>,
    pub conflicts: Vec<MergeConflict>,
    pub resolutions: HashMap<String, ConflictAction>,
    pub version_source: Option<String>,
    pub delete_sources: bool,
    #[serde(default)]
    pub in_library: bool,
    #[serde(default)]
    pub source_stamps: Vec<String>,
}

#[derive(Serialize, Default)]
pub struct MergeResult {
    pub rel_path: String,
    pub added: Vec<String>,
    pub overwritten: Vec<String>,
    pub renamed: Vec<(String, String)>,
    pub skipped: Vec<String>,
    pub source_delete_failures: Vec<String>,
}

#[derive(PartialEq)]
pub(crate) struct Source {
    path: PathBuf,
    modified: SystemTime,
    len: u64,
    is_dir: bool,
}

impl Source {
    pub(crate) fn external(lib: &Library, source: &str) -> Result<Self> {
        let path = Path::new(source);
        ensure!(path.is_absolute(), "请选择绝对路径的外部来源");
        let info = path.symlink_metadata()?;
        ensure!(
            !link(&info) && (info.is_file() || info.is_dir()),
            "仅支持普通文件和文件夹：{source}"
        );
        let path = path.canonicalize()?;
        ensure!(
            !path.starts_with(&lib.root) && !lib.root.starts_with(&path),
            "不能使用库内来源或库的上级目录：{source}"
        );
        Ok(Self {
            path,
            modified: info.modified()?,
            len: info.len(),
            is_dir: info.is_dir(),
        })
    }

    fn pending(lib: &mut Library, rel: &str) -> Result<Self> {
        let path = lib.pending(rel)?;
        let info = path.symlink_metadata()?;
        if info.is_dir() {
            lib.check_adoptable_dir(rel)?;
        }
        Ok(Self {
            path: path.canonicalize()?,
            modified: info.modified()?,
            len: info.len(),
            is_dir: info.is_dir(),
        })
    }

    fn snapshot(&self) -> Result<String> {
        let info = self.path.symlink_metadata()?;
        ensure!(
            !link(&info)
                && info.modified()? == self.modified
                && info.len() == self.len
                && info.is_dir() == self.is_dir,
            "库内来源已变化，请刷新"
        );
        Ok(format!(
            "{}:{}:{}",
            self.path.display(),
            self.is_dir,
            stamp(&info)?
        ))
    }

    fn recycle(&self, trash: &mut impl FnMut(&Path) -> Result<()>) -> Result<()> {
        let info = self.path.symlink_metadata()?;
        ensure!(
            !link(&info)
                && self.path.canonicalize()? == self.path
                && info.modified()? == self.modified
                && info.len() == self.len
                && info.is_dir() == self.is_dir,
            "来源已变化，保留原件"
        );
        trash(&self.path)
    }
}

pub(crate) fn recycle_sources<'a>(
    sources: impl IntoIterator<Item = &'a Source>,
    trash: &mut impl FnMut(&Path) -> Result<()>,
) -> Vec<String> {
    sources
        .into_iter()
        .filter_map(|source| {
            source
                .recycle(trash)
                .err()
                .map(|e| format!("{}：{e:#}", dunce::simplified(&source.path).display()))
        })
        .collect()
}

pub(crate) fn recycle(path: &Path) -> Result<()> {
    trash::delete(dunce::simplified(path))?;
    Ok(())
}

fn stamp(info: &fs::Metadata) -> Result<String> {
    let modified = info.modified()?.duration_since(SystemTime::UNIX_EPOCH);
    let nanos = match modified {
        Ok(t) => t.as_nanos() as i128,
        Err(e) => -(e.duration().as_nanos() as i128),
    };
    Ok(format!("{}:{nanos}", info.len()))
}

fn available(name: &str, is_dir: bool, reserved: &mut HashSet<String>) -> String {
    let split = if is_dir {
        None
    } else {
        name.rfind('.').filter(|&i| i > 0)
    };
    let (stem, ext) = name.split_at(split.unwrap_or(name.len()));
    for n in 1..=reserved.len() + 1 {
        let candidate = format!("{stem} ({n}){ext}");
        if reserved.insert(candidate.to_lowercase()) {
            return candidate;
        }
    }
    unreachable!()
}

#[derive(PartialEq)]
struct Plan {
    dir: PathBuf,
    sources: Vec<(Source, String)>,
    inputs: Vec<String>,
    unpacked_parent: Option<Source>,
    preserve_marker: bool,
    conflicts: Vec<MergeConflict>,
}

impl Library {
    fn plan_merge(
        &mut self,
        rel: &str,
        id: &str,
        inputs: &[String],
        in_library: bool,
    ) -> Result<Plan> {
        ensure!(!inputs.is_empty(), "请添加要合并的文件");
        let dir = self.asset(rel)?;
        let asset = metadata::read(&dir, rel, false)?.asset;
        ensure!(booth::item_id(&asset.url)? == id, "目标商品已变化，请刷新");
        let cover = asset
            .cover_path
            .as_deref()
            .and_then(|p| Path::new(p).file_name())
            .map(|n| n.to_string_lossy().to_lowercase());
        let mut occupied = HashMap::new();
        for entry in fs::read_dir(&dir)? {
            let entry = entry?;
            let name = entry
                .file_name()
                .into_string()
                .map_err(|_| anyhow::anyhow!("文件名编码无效"))?;
            let info = entry.path().symlink_metadata()?;
            let old = occupied.insert(
                name.to_lowercase(),
                (name, info.is_dir(), Some(stamp(&info)?)),
            );
            ensure!(old.is_none(), "目标包含仅大小写不同的同名项，需手动核对");
        }
        let mut reserved: HashSet<_> = occupied.keys().cloned().collect();
        let mut sources = Vec::new();
        let mut unique = HashSet::new();
        let mut unpacked_parent = None;
        let mut preserve_marker = false;
        let mut inputs = inputs.to_vec();
        if !in_library && inputs.len() == 1 {
            let parent = Source::external(self, &inputs[0])?;
            if parent.is_dir {
                ensure!(parent.path.file_name().is_some(), "不能导入盘符");
                inputs.clear();
                for entry in fs::read_dir(&parent.path)? {
                    let entry = entry?;
                    let leaf = entry.file_name();
                    let name = leaf.to_str().context("文件名编码无效")?;
                    let key = name.to_lowercase();
                    let info = entry.path().symlink_metadata()?;
                    ensure!(!link(&info), "不能合并符号链接或目录联接");
                    preserve_marker |= key == MARKER;
                    if key == MARKER || key.starts_with("_cover.") || cover.as_ref() == Some(&key) {
                        ensure!(info.is_file(), "目录名称与管理文件冲突：{name}");
                        continue;
                    }
                    if !junk(name) {
                        inputs.push(crate::index_store::display(&entry.path()));
                    }
                }
                ensure!(!inputs.is_empty(), "文件夹内没有可合并的文件");
                inputs.sort();
                unpacked_parent = Some(parent);
            }
        }
        for input in &inputs {
            let source = if in_library {
                let source = Source::pending(self, input)?;
                let target = dir.canonicalize()?;
                ensure!(
                    !source.path.starts_with(&target) && !target.starts_with(&source.path),
                    "合并来源与目标重叠"
                );
                source
            } else {
                Source::external(self, input)?
            };
            // Inspect only original external directories, never unpacked grandchildren.
            if !in_library && unpacked_parent.is_none() && source.is_dir {
                let marker = source.path.join(MARKER);
                match marker.symlink_metadata() {
                    Ok(info) => preserve_marker |= info.is_file() && !link(&info),
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                    Err(e) => return Err(e.into()),
                }
            }
            ensure!(unique.insert(source.path.clone()), "来源重复：{input}");
            let name = source
                .path
                .file_name()
                .and_then(|n| n.to_str())
                .context("无法识别来源名称")?
                .to_owned();
            let key = name.to_lowercase();
            ensure!(
                key != MARKER
                    && !key.starts_with("_cover.")
                    && !junk(&name)
                    && cover.as_ref() != Some(&key)
                    && clean(&name)? == name,
                "不能合并管理文件、封面或无效名称：{name}"
            );
            reserved.insert(key);
            sources.push((source, name));
        }
        let mut conflicts = Vec::new();
        for ((source, name), input) in sources.iter().zip(&inputs) {
            let key = name.to_lowercase();
            if let Some((existing, is_dir, stamp)) = occupied.get(&key) {
                conflicts.push(MergeConflict {
                    source: input.clone(),
                    name: name.clone(),
                    existing_name: existing.clone(),
                    incoming_is_dir: source.is_dir,
                    existing_is_dir: *is_dir,
                    existing_stamp: stamp.clone(),
                    suggested_name: available(name, source.is_dir, &mut reserved),
                });
            } else {
                occupied.insert(key, (name.clone(), source.is_dir, None));
            }
        }
        Ok(Plan {
            dir,
            sources,
            inputs,
            unpacked_parent,
            preserve_marker,
            conflicts,
        })
    }

    pub fn check_merge_conflicts(
        &mut self,
        rel: &str,
        id: &str,
        sources: &[String],
        in_library: bool,
    ) -> Result<MergeCheck> {
        let plan = self.plan_merge(rel, id, sources, in_library)?;
        Ok(if in_library {
            MergeCheck::Library {
                source_stamps: plan
                    .sources
                    .iter()
                    .map(|(s, _)| s.snapshot())
                    .collect::<Result<_>>()?,
                conflicts: plan.conflicts,
            }
        } else {
            MergeCheck::External(plan.conflicts)
        })
    }

    pub fn merge_into_asset(
        &mut self,
        request: MergeRequest,
        mut trash: impl FnMut(&Path) -> Result<()>,
    ) -> Result<MergeResult> {
        use ConflictAction::*;
        let rel = &request.asset_rel_path;
        ensure!(
            self.index.library_root == request.root,
            "资源库已切换，请刷新"
        );
        let moving = request.in_library;
        ensure!(!moving || !request.delete_sources, "库内移动不能回收来源");
        let inspect =
            |lib: &mut Library| lib.plan_merge(rel, &request.item_id, &request.sources, moving);
        let plan = inspect(self)?;
        ensure!(
            plan.conflicts == request.conflicts,
            "同名冲突已变化，请重新确认"
        );
        ensure!(
            plan.conflicts.len() == request.resolutions.len()
                && plan
                    .conflicts
                    .iter()
                    .all(|c| request.resolutions.contains_key(&c.source)),
            "请先处理全部同名冲突"
        );
        if moving {
            ensure!(
                request
                    .version_source
                    .as_ref()
                    .is_none_or(|s| request.sources.contains(s)),
                "版本源不在来源中"
            );
            let stamps = plan
                .sources
                .iter()
                .map(|(s, _)| s.snapshot())
                .collect::<Result<Vec<_>>>()?;
            ensure!(
                stamps == request.source_stamps,
                "库内来源已变化，请重新预检"
            );
        }
        if request.delete_sources || moving {
            let paths: HashSet<_> = plan.sources.iter().map(|(s, _)| s.path.as_path()).collect();
            ensure!(
                !paths
                    .iter()
                    .any(|p| p.ancestors().skip(1).any(|a| paths.contains(a))),
                "来源目录相互包含，不能自动回收源文件"
            );
        }

        let conflicts: HashMap<_, _> = plan
            .conflicts
            .iter()
            .map(|c| (c.source.as_str(), c))
            .collect();
        let stage = (!moving)
            .then(|| tempfile::tempdir_in(&self.root))
            .transpose()
            .context("无法创建合并暂存目录")?;
        let mut writes = Vec::new();
        let mut result = MergeResult {
            rel_path: rel.clone(),
            ..Default::default()
        };
        for (i, ((source, name), input)) in plan.sources.iter().zip(&plan.inputs).enumerate() {
            let action = request.resolutions.get(input).copied();
            let dest = match action {
                Some(Skip) => {
                    result.skipped.push(input.clone());
                    continue;
                }
                Some(Rename) => &conflicts[input.as_str()].suggested_name,
                Some(Overwrite) => &conflicts[input.as_str()].existing_name,
                None => name,
            };
            ensure!(clean(dest)? == *dest, "合并后的名称无效：{dest}");
            let target = plan.dir.join(dest);
            if action == Some(Overwrite) && conflicts[input.as_str()].existing_stamp.is_some() {
                ensure!(
                    !link(&target.symlink_metadata()?),
                    "不能覆盖符号链接或目录联接：{dest}"
                );
            }
            let staged = if let Some(stage) = &stage {
                let path = stage.path().join(i.to_string());
                copy_entry(&source.path, &path)
                    .with_context(|| format!("暂存复制失败：{input}"))?;
                path
            } else {
                source.path.clone()
            };
            writes.push((i, staged, dest, action));
        }
        ensure!(
            inspect(self)? == plan,
            "暂存期间来源或目标已变化，请重新确认"
        );
        let mut versions = HashMap::new();
        if moving {
            for (i, _, _, _) in &writes {
                let path = &plan.inputs[*i];
                if request.version_source.as_ref().is_none_or(|s| s == path) {
                    versions.insert(*i, version::existing(self, path)?);
                }
            }
        }
        let mut landed: HashMap<String, (usize, String)> = HashMap::new();
        for (i, staged, dest, action) in writes {
            let target = plan.dir.join(dest);
            let input = &plan.inputs[i];
            let key = dest.to_lowercase();
            let mut publish = || -> Result<()> {
                ensure!(self.asset(rel)? == plan.dir, "资源目录已变化");
                if moving {
                    ensure!(
                        Source::pending(self, input)? == plan.sources[i].0,
                        "来源已变化"
                    );
                }
                if action == Some(Overwrite) {
                    let old = target.symlink_metadata()?;
                    ensure!(
                        !link(&old) && (old.is_file() || old.is_dir()),
                        "禁止覆盖链接或特殊文件"
                    );
                    let expected = landed
                        .get(&key)
                        .map(|(_, stamp)| stamp)
                        .or(conflicts[input.as_str()].existing_stamp.as_ref())
                        .context("同批目标尚未写入")?;
                    ensure!(stamp(&old)? == *expected, "同名项已变化");
                    trash(&target).context("旧项未能移入回收站")?;
                }
                move_into_vacant(&staged, &target)?;
                if moving {
                    let (parent, name) = crate::index_store::split(input);
                    if self.index.tree.category(parent)?.assets.remove(name) {
                        self.save().context("已移动，索引保存失败")?;
                    }
                }
                Ok(())
            };
            publish().with_context(|| {
                if moving {
                    format!("移动合并 {dest} 失败，请刷新并核对来源、目标及回收站")
                } else {
                    format!("合并 {dest} 失败，源文件均已保留，请核对目标目录和回收站")
                }
            })?;
            landed.insert(key, (i, stamp(&target.symlink_metadata()?)?));
            match action {
                Some(Overwrite) => result.overwritten.push(dest.clone()),
                Some(Rename) => result.renamed.push((input.clone(), dest.clone())),
                None => result.added.push(dest.clone()),
                Some(Skip) => unreachable!(),
            }
        }

        // An earlier input replaced by a later one is not a surviving version or a deletion candidate.
        let mut kept: Vec<_> = landed.into_values().map(|(i, _)| i).collect();
        kept.sort_unstable();
        let mut candidates: Vec<_> = kept
            .iter()
            .map(|&i| &plan.inputs[i])
            .filter(|s| request.version_source.as_ref().is_none_or(|v| v == *s))
            .cloned()
            .collect();
        if plan.unpacked_parent.is_some() && !kept.is_empty()
            && request.version_source.as_ref().is_none_or(|s| s == &request.sources[0])
        {
            candidates.clear();
            candidates.push(request.sources[0].clone());
            candidates.extend(kept.iter().map(|&i| plan.inputs[i].clone()));
        }
        let detected = if moving {
            kept.iter()
                .filter_map(|i| versions.get(i))
                .find(|s| !s.is_empty())
                .cloned()
                .unwrap_or_default()
        } else {
            version::detect(&candidates)
        };
        if !plan.preserve_marker && !detected.is_empty() {
            metadata::write(
                &self.asset(rel)?,
                &UpdateAssetInput {
                    version: Some(detected),
                    ..Default::default()
                },
                false,
            )
            .context("文件已合并，版本保存失败，请刷新")?;
        }
        if request.delete_sources {
            if let Some(parent) = &plan.unpacked_parent {
                if result.skipped.is_empty() && kept.len() == plan.sources.len() {
                    if plan.sources.iter().all(|(source, _)| source.snapshot().is_ok()) {
                        result.source_delete_failures = recycle_sources([parent], &mut trash);
                    } else {
                        result.source_delete_failures.push("来源内容已变化，保留整个文件夹".into());
                    }
                }
            } else {
                result.source_delete_failures =
                    recycle_sources(kept.iter().map(|&i| &plan.sources[i].0), &mut trash);
            }
        }
        Ok(result)
    }
}

// std::fs::rename can replace a file created by another process immediately after a vacancy check.
#[cfg(windows)]
pub(crate) fn move_into_vacant(from: &Path, to: &Path) -> Result<()> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn MoveFileW(from: *const u16, to: *const u16) -> i32;
    }
    let wide = |p: &Path| p.as_os_str().encode_wide().chain([0]).collect::<Vec<_>>();
    let (from, to) = (wide(from), wide(to));
    // SAFETY: both buffers stay alive and are NUL-terminated. MoveFileW refuses an occupied destination.
    ensure!(
        unsafe { MoveFileW(from.as_ptr(), to.as_ptr()) } != 0,
        "无法移入文件：{}",
        std::io::Error::last_os_error()
    );
    Ok(())
}

#[cfg(not(windows))]
pub(crate) fn move_into_vacant(from: &Path, to: &Path) -> Result<()> {
    match to.symlink_metadata() {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => fs::rename(from, to)?,
        Err(e) => return Err(e.into()),
        Ok(_) => anyhow::bail!("目标已占用"),
    }
    Ok(())
}
