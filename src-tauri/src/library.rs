use crate::{
    index_store::{clean, component, join, junk, link, split, Library},
    metadata::{self, AssetDetail, CreateAssetInput, Entry, UpdateAssetInput, MARKER},
};
use anyhow::{ensure, Context, Result};
use std::{
    fs,
    path::{Path, PathBuf},
};

fn vacant(target: &Path) -> Result<()> {
    match target.symlink_metadata() {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.into()),
        Ok(_) => anyhow::bail!("目标中已存在同名文件或文件夹：{}", target.display()),
    }
}

fn case_only(src: &Path, dst: &Path) -> bool {
    cfg!(windows)
        && src != dst
        && src.parent() == dst.parent()
        && src.as_os_str().eq_ignore_ascii_case(dst.as_os_str())
        && src.is_dir()
}

fn check_destination(src: &Path, dst: &Path) -> Result<()> {
    if case_only(src, dst) && dst.try_exists()? {
        // A case-sensitive Windows directory can also contain two distinct entries.
        ensure!(
            !link(&dst.symlink_metadata()?) && src.canonicalize()? == dst.canonicalize()?,
            "目标已存在"
        );
        return Ok(());
    }
    vacant(dst)
}

fn move_dir(src: &Path, dst: &Path) -> Result<()> {
    check_destination(src, dst)?;
    fs::rename(src, dst).context("无法移动或重命名，请检查文件占用和访问权限")
}

pub(crate) fn copy_entry(source: &Path, target: &Path) -> Result<()> {
    vacant(target)?;
    let info = source.symlink_metadata()?;
    ensure!(!link(&info), "不能导入符号链接或目录联接");
    if info.is_dir() {
        ensure!(!target.starts_with(source), "不能将目录导入自身");
        fs::create_dir(target)?;
        for child in fs::read_dir(source)? {
            let child = child?;
            copy_entry(&child.path(), &target.join(child.file_name()))?;
        }
    } else {
        fs::copy(source, target)?;
    }
    Ok(())
}

/// Paths created by one successful in-place adoption. A pre-existing cover is never included.
#[allow(dead_code)]
pub struct InPlaceAsset {
    pub dir: PathBuf,
    pub marker: PathBuf,
    pub cover: Option<(String, PathBuf)>,
}

impl Library {
    #[allow(dead_code)]
    pub fn check_adoptable_dir(&mut self, rel: &str) -> Result<PathBuf> {
        let dir = self.pending(rel)?;
        ensure!(dir.is_dir(), "只支持原地纳管目录");
        let prefix = format!("{rel}/");
        ensure!(
            !self.index.ignored.iter().any(|p| p.starts_with(&prefix)),
            "包含已忽略项"
        );
        let mut pending = vec![dir.clone()];
        while let Some(parent) = pending.pop() {
            for entry in fs::read_dir(parent)? {
                let entry = entry?;
                let path = entry.path();
                let info = path.symlink_metadata()?;
                ensure!(!link(&info), "含链接，需手动核对");
                ensure!(
                    !entry.file_name().eq_ignore_ascii_case(MARKER),
                    "目录内已有资源"
                );
                if info.is_dir() {
                    pending.push(path);
                }
            }
        }
        Ok(dir)
    }

    #[allow(dead_code)]
    pub fn adopt_dir_in_place(
        &mut self,
        rel: &str,
        mut fields: UpdateAssetInput,
    ) -> Result<InPlaceAsset> {
        let dir = self.check_adoptable_dir(rel)?;
        if metadata::has_local_cover(&dir) {
            fields.cover_path = None;
            fields.clear_cover = false;
        }
        if fields.version.is_none() {
            fields.version = Some(crate::version::existing(self, rel)?);
        }
        let cover = if let Some(source) = &fields.cover_path {
            let source = fs::canonicalize(source).context("封面不可用")?;
            let ext = metadata::image_ext(&source).context("不支持的封面格式")?;
            let name = format!("_cover.{ext}");
            let target = dir.join(&name);
            Some((name, target))
        } else {
            None
        };
        metadata::write(&dir, &fields, true)?;
        Ok(InPlaceAsset {
            marker: dir.join(MARKER),
            dir,
            cover,
        })
    }

    #[allow(dead_code)]
    pub fn unadopt_dir_in_place(
        &mut self,
        rel: &str,
        cover_name: Option<&str>,
        verify: impl FnOnce(&Path, Option<&Path>) -> Result<()>,
    ) -> Result<()> {
        let dir = self.asset(rel)?;
        let marker = dir.join(MARKER);
        let cover = if let Some(name) = cover_name {
            ensure!(
                metadata::image_ext(Path::new(name))
                    .is_some_and(|ext| name == format!("_cover.{ext}")),
                "封面路径无效"
            );
            Some(dir.join(name))
        } else {
            None
        };
        for path in std::iter::once(&marker).chain(cover.iter()) {
            let info = path.symlink_metadata()?;
            ensure!(info.is_file() && !link(&info), "文件类型已变化");
        }
        verify(&marker, cover.as_deref())?;
        let bytes = fs::read(&marker)?;
        // A task may be undone before its first rescan. Only roll back a key we removed.
        let (parent, leaf) = split(rel);
        let indexed = self
            .index
            .tree
            .category(parent)
            .is_ok_and(|tree| tree.assets.remove(leaf));
        if indexed {
            if let Err(error) = self.save() {
                self.index.tree.category(parent)?.assets.insert(leaf.into());
                return Err(error);
            }
        }
        let result = (|| -> Result<()> {
            fs::remove_file(&marker)?;
            if let Some(file) = cover {
                if let Err(e) = fs::remove_file(file) {
                    let mut f = fs::File::create_new(&marker)?;
                    std::io::Write::write_all(&mut f, &bytes)?;
                    return Err(e.into());
                }
            }
            Ok(())
        })();
        if let Err(error) = result {
            if indexed {
                self.index.tree.category(parent)?.assets.insert(leaf.into());
                self.save().context("撤销失败，无法恢复索引")?;
            }
            return Err(error);
        }
        Ok(())
    }

    pub fn unregistered_items(&mut self, rel: &str) -> Result<Vec<Entry>> {
        let path = self.pending(rel)?;
        if path.is_file() {
            return Ok(Vec::new());
        }
        let mut items = Vec::new();
        for entry in fs::read_dir(path)? {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().into_owned();
            let info = entry.metadata()?;
            if !(info.is_file() || info.is_dir())
                || link(&info)
                || junk(&name)
                || name.eq_ignore_ascii_case(MARKER)
                || name.to_lowercase().starts_with("_cover.")
            {
                continue;
            }
            items.push(Entry {
                rel_path: join(rel, &name),
                name,
                is_dir: info.is_dir(),
            });
        }
        items.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then_with(|| a.name.cmp(&b.name)));
        Ok(items)
    }

    fn target(&mut self, parent: &str, name: &str) -> Result<(PathBuf, String)> {
        let dir = self.category(parent)?;
        let rel = join(parent, name);
        ensure!(
            !self.index.ignored.contains(&rel),
            "目标路径已忽略，请更换名称"
        );
        let target = dir.join(name);
        vacant(&target)?;
        Ok((target, rel))
    }

    pub(crate) fn pending(&mut self, rel: &str) -> Result<PathBuf> {
        ensure!(!rel.is_empty(), "不能操作根目录");
        let (parent, name) = split(rel);
        ensure!(
            component(name)
                && !junk(name)
                && !name.eq_ignore_ascii_case(MARKER)
                && !self.index.ignored.contains(rel),
            "无效或已忽略的路径"
        );
        let path = self.category(parent)?.join(name);
        ensure!(
            !self
                .index
                .tree
                .category(parent)?
                .categories
                .contains_key(name),
            "此项已是分类"
        );
        let info = path.symlink_metadata().context("待纳管项已变化，请刷新")?;
        ensure!(
            !link(&info) && (info.is_dir() || info.is_file()),
            "仅支持普通目录与文件"
        );
        if info.is_dir() {
            vacant(&path.join(MARKER))?;
        }
        Ok(path)
    }

    pub fn confirm_as_category(&mut self, rel: &str) -> Result<()> {
        ensure!(self.pending(rel)?.is_dir(), "文件不能确认为分类");
        let (parent, name) = split(rel);
        let tree = self.index.tree.category(parent)?;
        tree.assets.remove(name);
        tree.categories.entry(name.into()).or_default().explicit = true;
        self.save()
    }

    pub fn ignore_dirs(&mut self, rel_paths: &[String]) -> Result<()> {
        let mut ignored = self.index.ignored.clone();
        for rel in rel_paths {
            self.pending(rel)?;
            let (parent, name) = split(rel);
            ensure!(
                !self.index.tree.category(parent)?.assets.contains(name),
                "不能忽略缺失描述文件的资源"
            );
            ignored.insert(rel.clone());
        }
        let previous = std::mem::replace(&mut self.index.ignored, ignored);
        if let Err(error) = self.save() {
            self.index.ignored = previous;
            return Err(error);
        }
        Ok(())
    }

    pub fn clear_ignored(&mut self) -> Result<()> {
        let previous = std::mem::take(&mut self.index.ignored);
        if let Err(error) = self.save() {
            self.index.ignored = previous;
            return Err(error);
        }
        Ok(())
    }

    pub fn create_category(&mut self, parent: &str, name: &str) -> Result<String> {
        let name = clean(name)?;
        let (target, rel) = self.target(parent, &name)?;
        fs::create_dir(target).context("创建分类失败")?;
        self.index.tree.category(parent)?.categories.insert(
            name,
            crate::index_store::Tree {
                explicit: true,
                ..Default::default()
            },
        );
        self.save()?;
        Ok(rel)
    }

    pub fn rename_category(&mut self, rel: &str, new_name: &str) -> Result<String> {
        ensure!(!rel.is_empty(), "不能重命名资源库");
        let source = self.category(rel)?;
        let (parent, old) = split(rel);
        let name = clean(new_name)?;
        if old == name {
            return Ok(rel.into());
        }
        let (target, next) = self.target(parent, &name)?;
        move_dir(&source, &target)?;
        let tree = self.index.tree.category(parent)?;
        let node = tree.categories.remove(old).context("分类不存在")?;
        tree.categories.insert(name, node);
        self.rename_ignored(rel, &next);
        self.save()?;
        Ok(next)
    }

    fn rename_ignored(&mut self, rel: &str, next: &str) {
        let prefix = format!("{rel}/");
        self.index.ignored = self
            .index
            .ignored
            .iter()
            .map(|s| match s.strip_prefix(&prefix) {
                Some(suffix) => join(next, suffix),
                None => s.clone(),
            })
            .collect();
    }

    pub fn delete_category(&mut self, rel: &str) -> Result<()> {
        ensure!(!rel.is_empty(), "不能删除资源库");
        let dir = self.category(rel)?;
        ensure!(
            fs::read_dir(&dir)?.next().is_none(),
            "分类非空，只能删除空分类"
        );
        fs::remove_dir(dir).context("无法删除，请检查目录占用或权限")?;
        let (parent, name) = split(rel);
        self.index.tree.category(parent)?.categories.remove(name);
        self.save()
    }

    // Only the selected branch is committed. Never include an existing untracked directory,
    // an asset or a junction as a new category, or remove anything we did not create.
    fn place_asset(
        &mut self,
        source: &Path,
        old: Option<&str>,
        parent: &str,
        name: &str,
    ) -> Result<String> {
        let mut tree = self.index.tree.clone();
        if let Some(old) = old {
            tree.category(old)?.assets.remove(name);
        }
        let mut node = &mut tree;
        let mut dir = self.root.clone();
        let mut path = String::new();
        let mut missing = Vec::new();
        if !parent.is_empty() {
            for part in parent.split('/') {
                ensure!(component(part) && !junk(part), "无效的分类路径");
                path = join(&path, part);
                ensure!(
                    !self.index.ignored.contains(&path) && !node.assets.contains(part),
                    "目标是资源或已忽略目录：{path}"
                );
                dir.push(part);
                if node.categories.contains_key(part) {
                    self.category(&path)?;
                } else {
                    ensure!(clean(part)? == part, "分类名称无效：{part}");
                    vacant(&dir)?;
                    missing.push(dir.clone());
                }
                node = node.categories.entry(part.into()).or_default();
            }
        }
        let rel = join(parent, name);
        ensure!(!self.index.ignored.contains(&rel), "目标路径已忽略");
        ensure!(
            !node.categories.contains_key(name) && node.assets.insert(name.into()),
            "目标已有同名分类或资源，请刷新"
        );
        let target = dir.join(name);
        let mut created = 0;
        let result = (|| -> Result<()> {
            for folder in &missing {
                fs::create_dir(folder)
                    .with_context(|| format!("无法创建分类：{}", folder.display()))?;
                created += 1;
            }
            if source != target {
                move_dir(source, &target)?;
            }
            let original = std::mem::replace(&mut self.index.tree, tree);
            // Customize the final directory only on creation. Moves keep the original relative Logo.
            let commit = || -> Result<()> {
                #[cfg(windows)]
                if old.is_none() {
                    metadata::sync_folder(&target)?;
                }
                self.save()
            };
            if let Err(error) = commit() {
                self.index.tree = original;
                if source != target {
                    move_dir(&target, source).with_context(|| {
                        format!("提交失败，无法撤回，请检查：{}", target.display())
                    })?;
                }
                return Err(error).context("封面或索引保存失败，已撤销操作");
            }
            Ok(())
        })();
        if let Err(error) = result {
            for folder in missing[..created].iter().rev() {
                if let Err(cleanup) = fs::remove_dir(folder) {
                    return Err(error).context(format!(
                        "新分类被占用或已非空，未移除 {}：{cleanup}",
                        folder.display()
                    ));
                }
            }
            return Err(error);
        }
        Ok(rel)
    }

    pub fn create_asset(&mut self, input: CreateAssetInput) -> Result<String> {
        let name = clean(input.fields.name.as_deref().context("请输入名称")?)?;
        let stage =
            tempfile::tempdir_in(&self.root).context("无法创建导入暂存目录，请检查写入权限")?;
        let dir = stage.path();
        let mut docs = Vec::new();
        let replace_cover = input.fields.cover_path.is_some() || input.fields.clear_cover;
        for source in &input.sources {
            let info = fs::symlink_metadata(source)?;
            ensure!(!link(&info) && (info.is_file() || info.is_dir()), "请选择普通文件或目录");
            let path = fs::canonicalize(source).with_context(|| format!("导入失败：{source}"))?;
            let leaf = path.file_name().context("不能导入盘符")?;
            ensure!(
                !leaf.eq_ignore_ascii_case(MARKER) && !junk(&leaf.to_string_lossy()),
                "不能将管理文件或系统文件导入为本体"
            );
            if info.is_dir() {
                ensure!(!dir.starts_with(&path), "不能将目录导入自身");
                let direct = metadata::read_direct_meta(&path);
                if input.sources.len() == 1 {
                    for child in fs::read_dir(&path)? {
                        let child = child?;
                        let leaf = child.file_name();
                        let name = leaf.to_str().context("文件名编码无效")?;
                        let meta = child.path().symlink_metadata()?;
                        ensure!(!link(&meta), "不能导入符号链接或目录联接");
                        if name.eq_ignore_ascii_case(MARKER) {
                            ensure!(meta.is_file(), "资源描述必须为普通文件");
                            ensure!(!input.delete_sources || direct.is_some(),
                                "原描述无法读取，请关闭删除来源后再导入");
                            continue;
                        }
                        if junk(name) || (replace_cover && meta.is_file()
                            && name.to_ascii_lowercase().starts_with("_cover.")) {
                            continue;
                        }
                        copy_entry(&child.path(), &dir.join(&leaf))
                            .with_context(|| format!("复制本体失败：{name}"))?;
                    }
                }
                if let Some((doc, fields)) = direct {
                    docs.push((input.version_source.as_ref() == Some(source),
                        crate::booth::item_id(&fields.url).ok(), doc, path.clone()));
                }
                if input.sources.len() == 1 {
                    continue;
                }
            }
            copy_entry(&path, &dir.join(leaf))
                .with_context(|| format!("复制本体失败，请检查重名、文件占用或权限：{source}"))?;
        }
        // Only combine records for the same product. A lone local record needs no ID.
        if docs.len() > 1 {
            docs.retain(|(_, id, _, _)| id.is_some());
            if docs.windows(2).any(|pair| pair[0].1 != pair[1].1) {
                docs.clear();
            }
        }
        docs.sort_by_key(|(preferred, _, _, _)| !preferred);
        if input.sources.len() > 1 && !replace_cover {
            if let Some((_, _, doc, path)) = docs.first() {
                if let Some(cover) = metadata::active_cover(path, doc) {
                    let target = dir.join(cover.file_name().context("无效封面")?);
                    if !target.try_exists()? {
                        copy_entry(&cover, &target)?;
                    }
                }
            }
        }
        let base = metadata::merge_base_docs(docs.into_iter().map(|(_, _, doc, _)| doc).collect());
        metadata::write_with_base(dir, &input.fields, true, base)
            .context("无法写入资源信息或封面")?;
        let placed = self.place_asset(dir, None, &input.category_rel_path, &name);
        #[cfg(windows)]
        if placed.is_err() && dir.exists() {
            drop(crate::folder_cover::prepare_removal(dir)?);
        }
        let rel = placed?;
        let _ = stage.keep();
        Ok(rel)
    }

    pub(crate) fn group_sources(
        &mut self,
        rels: &[String],
        category: &str,
        selected: Option<&str>,
    ) -> Result<Vec<PathBuf>> {
        ensure!(!rels.is_empty() && rels.len() <= 10000, "纳管来源数量无效");
        ensure!(
            selected.is_none_or(|s| rels.iter().any(|r| r == s)),
            "版本源不在纳管列表中"
        );
        let parent = split(&rels[0]).0;
        let mut names = std::collections::HashSet::new();
        let target = category.to_lowercase();
        rels.iter()
            .map(|rel| {
                let (scope, leaf) = split(rel);
                ensure!(scope == parent, "同组来源必须在同一分类");
                ensure!(names.insert(leaf.to_lowercase()), "来源重复或同名：{rel}");
                let path = self.pending(rel)?;
                if path.is_dir() {
                    self.check_adoptable_dir(rel)?;
                }
                let key = rel.to_lowercase();
                ensure!(
                    target != key && !target.starts_with(&format!("{key}/")),
                    "不能纳管到来源内部"
                );
                Ok(path)
            })
            .collect()
    }

    pub fn adopt_existing_group(
        &mut self,
        rels: &[String],
        mut input: CreateAssetInput,
        version_source: Option<&str>,
    ) -> Result<String> {
        ensure!(
            !input.delete_sources && input.sources.is_empty(),
            "纳管不接受额外来源或源删除"
        );
        let sources = self.group_sources(rels, &input.category_rel_path, version_source)?;
        if input
            .fields
            .version
            .as_deref()
            .unwrap_or("")
            .trim()
            .is_empty()
        {
            let version = if let Some(rel) = version_source {
                crate::version::existing(self, rel)?
            } else if sources.len() == 1 {
                crate::version::existing(self, &rels[0])?
            } else {
                crate::version::detect(
                    &sources
                        .iter()
                        .map(|p| p.to_string_lossy().into_owned())
                        .collect::<Vec<_>>(),
                )
            };
            input.fields.version = Some(version);
        }
        if sources.len() == 1 && sources[0].is_dir() {
            if metadata::has_local_cover(&sources[0]) {
                input.fields.cover_path = None;
                input.fields.clear_cover = false;
            }
            input.existing_is_dir = Some(true);
            return self.adopt_existing(&rels[0], input);
        }

        // This directory will own the only copies. Never let a TempDir destructor remove them.
        let stage = tempfile::tempdir_in(&self.root)?.keep();
        let staging_rel = stage
            .file_name()
            .and_then(|s| s.to_str())
            .context("暂存目录名称无效")?;
        let mut moved = Vec::new();
        let mut missing = Vec::new();
        let parent = split(&rels[0]).0;
        let result = (|| -> Result<String> {
            for (rel, src) in rels.iter().zip(&sources) {
                let leaf = split(rel).1;
                let dest = stage.join(leaf);
                crate::merge::move_into_vacant(src, &dest)?;
                moved.push((src, dest));
                if self.index.tree.category(parent)?.assets.remove(leaf) {
                    missing.push(leaf.to_owned());
                }
            }
            // Reuse single-directory publication, including marker, cover, folder icon and index rollback.
            input.existing_is_dir = Some(true);
            self.adopt_existing(staging_rel, input)
        })();
        if let Err(error) = result {
            self.index.tree.category(parent)?.assets.extend(missing);
            let mut failures = Vec::new();
            for (src, dest) in moved.into_iter().rev() {
                if let Err(e) = crate::merge::move_into_vacant(&dest, src) {
                    failures.push(format!("{}：{e:#}", dest.display()));
                }
            }
            if let Err(e) = fs::remove_dir(&stage) {
                failures.push(e.to_string());
            }
            if !failures.is_empty() {
                return Err(error).context(format!(
                    "暂存回退未完成，请检查 {}：{}",
                    stage.display(),
                    failures.join("；")
                ));
            }
            return Err(error);
        }
        result
    }

    pub fn adopt_existing(&mut self, rel: &str, input: CreateAssetInput) -> Result<String> {
        ensure!(
            !input.delete_sources && input.sources.is_empty(),
            "纳管不接受额外来源或源删除"
        );
        let source = self.pending(rel)?;
        let is_dir = source.is_dir();
        ensure!(
            input.existing_is_dir.is_none_or(|d| d == is_dir),
            "待纳管项类型已变更，请刷新"
        );
        let name = clean(input.fields.name.as_deref().context("请输入名称")?)?;
        let target = join(&input.category_rel_path, &name);
        ensure!(
            !input.category_rel_path.starts_with(&format!("{rel}/"))
                && input.category_rel_path != rel,
            "不能纳管到自身内部"
        );
        if target != rel {
            check_destination(&source, &self.root.join(&target))?;
        }
        let (parent, leaf) = split(rel);
        // Never let a temporary directory destructor own the user's only copy.
        let dir = if is_dir {
            source.clone()
        } else {
            let stage = tempfile::tempdir_in(&self.root)?;
            move_dir(&source, &stage.path().join(leaf))?;
            stage.keep()
        };
        let mut written = false;
        let mut added_cover = None;
        #[cfg(windows)]
        let mut restore = None;
        let missing = self.index.tree.category(parent)?.assets.remove(leaf);
        let previous_ignored = (is_dir && rel != target).then(|| self.index.ignored.clone());
        if previous_ignored.is_some() {
            self.rename_ignored(rel, &target);
        }
        let result = (|| -> Result<String> {
            #[cfg(windows)]
            {
                restore = Some(crate::folder_cover::snapshot(&dir)?);
            }
            if let Some(path) = &input.fields.cover_path {
                let ext = Path::new(path)
                    .extension()
                    .and_then(|v| v.to_str())
                    .context("封面格式无效")?;
                let file = dir.join(format!("_cover.{}", ext.to_ascii_lowercase()));
                if !file.try_exists()? {
                    added_cover = Some(file);
                }
            }
            metadata::write(&dir, &input.fields, true)?;
            written = true;
            self.place_asset(&dir, None, &input.category_rel_path, &name)
        })();
        if let Err(error) = result {
            if let Some(previous) = previous_ignored {
                self.index.ignored = previous;
            }
            if missing {
                self.index.tree.category(parent)?.assets.insert(leaf.into());
            }
            if !is_dir {
                move_dir(&dir.join(leaf), &source)
                    .with_context(|| format!("请检查原文件位置：{}", dir.display()))?;
            }
            if written {
                fs::remove_file(dir.join(MARKER))?;
                if let Some(file) = added_cover {
                    fs::remove_file(file)?;
                }
                #[cfg(windows)]
                if let Some(restore) = restore {
                    restore(&dir)?;
                }
            }
            if !is_dir {
                fs::remove_dir(&dir)?;
            }
            return Err(error);
        }
        result
    }

    pub fn get_asset_detail(&self, rel: &str) -> Result<AssetDetail> {
        metadata::read(&self.asset(rel)?, rel, true)
    }

    pub fn update_asset(&self, rel: &str, patch: UpdateAssetInput) -> Result<()> {
        let dir = self.asset(rel)?;
        metadata::write(&dir, &patch, false)?;
        #[cfg(windows)]
        metadata::sync_folder(&dir)?;
        Ok(())
    }

    pub fn move_asset(&mut self, rel: &str, parent: &str) -> Result<String> {
        let source = self.asset(rel)?;
        let (old, name) = split(rel);
        if old == parent {
            return Ok(rel.into());
        }
        self.category(old)?;
        self.place_asset(&source, Some(old), parent, name)
    }

    pub fn delete_asset(&mut self, rel: &str) -> Result<()> {
        let (parent, name) = split(rel);
        self.category(parent)?;
        let dir = self.asset(rel)?;
        #[cfg(windows)]
        let restore = crate::folder_cover::prepare_removal(&dir)?;
        if let Err(err) = trash::delete(dunce::simplified(&dir)) {
            #[cfg(windows)]
            restore().context("回收失败，无法恢复文件夹属性")?;
            return Err(err).context("无法移入回收站，请检查文件占用或驱动器支持");
        }
        self.index.tree.category(parent)?.assets.remove(name);
        self.save()
    }

    pub fn open_path(&self, rel: &str) -> Result<()> {
        let (asset, name) = split(rel);
        ensure!(
            component(name)
                && self
                    .get_asset_detail(asset)?
                    .items
                    .iter()
                    .any(|e| e.name == name),
            "请选择顶层本体"
        );
        let file = self.asset(asset)?.join(name);
        ensure!(!link(&file.symlink_metadata()?), "不能打开重解析点");
        open::that(dunce::simplified(&file)).context("无法打开该条目")
    }
}
