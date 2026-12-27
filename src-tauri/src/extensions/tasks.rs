use super::adoption::{write_recorded, Outcome, Row};
use crate::{
    index_store::{atomic_write, link, Library, Store},
    metadata::{self, UpdateAssetInput, MARKER},
};
use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(Serialize, Deserialize)]
struct Receipt {
    marker: Vec<u8>,
    cover: Option<(String, Vec<u8>)>,
}

#[derive(Serialize, Deserialize)]
pub struct Task {
    pub id: String,
    root: String,
    rows: Vec<Row>,
    done: BTreeMap<String, Receipt>,
    status: String,
    errors: Vec<String>,
    undoing: bool,
    #[serde(skip)]
    file: PathBuf,
}

fn folder(store: &Store, root: &str) -> PathBuf {
    let hash: String = Sha256::digest(root.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    store.0.join("tasks").join(hash)
}
fn fingerprint(path: &Path) -> Result<Vec<u8>> {
    let info = path.symlink_metadata()?;
    ensure!(info.is_file() && !link(&info), "文件类型已变化");
    let mut h = Sha256::new();
    if let Ok(t) = info.created() {
        h.update(t.duration_since(UNIX_EPOCH)?.as_nanos().to_le_bytes());
    }
    let mut file = fs::File::open(path)?;
    let mut buf = [0; 16384];
    loop {
        let n = std::io::Read::read(&mut file, &mut buf)?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    Ok(h.finalize().to_vec())
}
impl Task {
    fn save(&self) -> Result<()> {
        atomic_write(&self.file, &serde_json::to_vec(self)?)
    }
    fn open(store: &Store, root: &str, id: &str) -> Result<Self> {
        ensure!(
            !id.is_empty() && id.len() <= 20 && id.bytes().all(|b| b.is_ascii_digit()),
            "无效任务"
        );
        let file = folder(store, root).join(format!("{id}.json"));
        let mut job: Self = serde_json::from_slice(&fs::read(&file)?)?;
        ensure!(job.root == root && job.id == id, "任务与资源库不匹配");
        job.file = file;
        Ok(job)
    }
    pub fn start(
        store: &Store,
        root: &str,
        rows: Vec<Row>,
        resume: Option<String>,
    ) -> Result<Self> {
        let mut job = if let Some(id) = resume {
            let j = Self::open(store, root, &id)?;
            ensure!(!j.undoing && j.done.len() < j.rows.len(), "任务无法继续");
            j
        } else {
            let mut seen = HashSet::new();
            ensure!(
                (1..=10000).contains(&rows.len()) && rows.iter().all(|r| seen.insert(&r.path)),
                "批量目录数量无效或重复"
            );
            let dir = folder(store, root);
            fs::create_dir_all(&dir)?;
            let id = SystemTime::now()
                .duration_since(UNIX_EPOCH)?
                .as_millis()
                .to_string();
            let file = dir.join(format!("{id}.json"));
            ensure!(!file.try_exists()?, "请稍后重试");
            Self {
                id,
                root: root.into(),
                file,
                rows,
                done: BTreeMap::new(),
                status: String::new(),
                errors: vec![],
                undoing: false,
            }
        };
        job.status = "中断待恢复".into();
        job.errors.clear();
        job.save()?;
        Ok(job)
    }
    pub fn pending(&self) -> Vec<Row> {
        self.rows
            .iter()
            .filter(|r| !self.done.contains_key(&r.path))
            .cloned()
            .collect()
    }
    pub fn commit(&mut self, lib: &mut Library, row: &Row, fields: UpdateAssetInput) -> Result<()> {
        let dir = lib.path(&row.path)?;
        let cover = write_recorded(lib, &self.root, row, fields)?;
        let marker = fingerprint(&dir.join(MARKER))?;
        let cover = cover
            .map(|name| fingerprint(&dir.join(&name)).map(|hash| (name, hash)))
            .transpose()?;
        self.done
            .insert(row.path.clone(), Receipt { marker, cover });
        self.save()
    }
    pub fn finish(&mut self, out: &Outcome) -> Result<()> {
        self.status = if out.limited > 0 {
            "限流暂停"
        } else if out.cancelled > 0 {
            "已暂停"
        } else if !out.failures.is_empty() {
            "待重试"
        } else {
            "已完成"
        }
        .into();
        self.errors = out.failures.clone();
        self.save()
    }
    fn revert(&self, lib: &mut Library, path: &str) -> Result<()> {
        let r = self.done.get(path).context("无写入记录")?;
        let dir = lib.asset(path)?;
        let marker = dir.join(MARKER);
        ensure!(fingerprint(&marker)? == r.marker, "描述已变化，已保留");
        let mut cover = None;
        if let Some((name, hash)) = &r.cover {
            ensure!(
                name.starts_with("_cover.")
                    && metadata::image_ext(Path::new(name))
                        .is_some_and(|e| format!("_cover.{e}") == *name),
                "封面路径无效"
            );
            let file = dir.join(name);
            ensure!(fingerprint(&file)? == *hash, "封面已变化，已保留");
            cover = Some(file);
        }
        let (parent, leaf) = path.rsplit_once('/').unwrap_or(("", path));
        if let Ok(tree) = lib.index.tree.category(parent) {
            tree.assets.remove(leaf);
        }
        lib.save()?;
        let bytes = fs::read(&marker)?;
        fs::remove_file(&marker)?;
        if let Some(file) = cover {
            if let Err(e) = fs::remove_file(file) {
                let mut f = fs::File::create_new(marker)?;
                std::io::Write::write_all(&mut f, &bytes)?;
                return Err(e.into());
            }
        }
        Ok(())
    }
    pub fn undo(store: &Store, lib: &mut Library, id: &str) -> Result<()> {
        let mut job = Self::open(store, &lib.index.library_root, id)?;
        ensure!(!job.done.is_empty(), "没有可撤销的目录");
        job.undoing = true;
        job.status = "撤销中断".into();
        job.errors.clear();
        job.save()?;
        for path in job.done.keys().cloned().collect::<Vec<_>>() {
            match job.revert(lib, &path) {
                Ok(()) => {
                    job.done.remove(&path);
                    job.save()?;
                }
                Err(e) => job.errors.push(format!("{path} · {e:#}")),
            }
        }
        job.status = if job.done.is_empty() {
            "已撤销"
        } else {
            "部分未撤销"
        }
        .into();
        job.save()
    }
}
pub fn list(store: &Store, root: &str) -> Result<Vec<serde_json::Value>> {
    let dir = folder(store, root);
    let mut result = vec![];
    if dir.try_exists()? {
        for entry in fs::read_dir(dir)? {
            let path = entry?.path();
            if path.extension().is_none_or(|e| e != "json") {
                continue;
            }
            let id = path
                .file_stem()
                .and_then(|s| s.to_str())
                .context("任务文件名异常")?;
            let j = Task::open(store, root, id)?;
            result.push(serde_json::json!({"id":id,"total":j.rows.len(),"done":j.done.len(),"errors":j.errors,"status":j.status,"remaining":if j.undoing{vec![]}else{j.pending()}}));
        }
    }
    result.sort_by(|a, b| b["id"].as_str().cmp(&a["id"].as_str()));
    Ok(result)
}
