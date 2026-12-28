use crate::index_store::{atomic_write, component, display, join, junk, link, split};
use anyhow::{ensure, Context, Result};
use chrono::{DateTime, Local, SecondsFormat};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    time::SystemTime,
};
use tempfile::NamedTempFile;
use toml_edit::{value, Array, DocumentMut, Item, Value};

pub const MARKER: &str = "_meta.toml";
const FIELD_ORDER: [&str; 12] = [
    "name",
    "url",
    "author",
    "published_at",
    "version",
    "cover",
    "is_adult",
    "created_at",
    "tags",
    "alias",
    "description",
    "schema_version",
];

const IMAGES: [&str; 6] = ["jpg", "png", "webp", "jpeg", "gif", "bmp"];

#[derive(Deserialize, Default)]
pub struct UpdateAssetInput {
    pub name: Option<String>,
    pub author: Option<String>,
    pub version: Option<String>,
    pub published_at: Option<String>,
    pub is_adult: Option<bool>,
    pub tags: Option<Vec<String>>,
    pub alias: Option<String>,
    pub url: Option<String>,
    pub description: Option<String>,
    pub cover_path: Option<String>,
    #[serde(default)]
    pub clear_cover: bool,
}

#[derive(Deserialize, Default)]
pub struct CreateAssetInput {
    #[serde(default)]
    pub category_rel_path: String,
    pub booth_item_id: Option<String>,
    pub existing_rel_path: Option<String>,
    pub existing_is_dir: Option<bool>,
    #[serde(default)]
    pub delete_sources: bool,
    #[serde(flatten)]
    pub fields: UpdateAssetInput,
    #[serde(default)]
    pub sources: Vec<String>,
    pub version_source: Option<String>,
}

#[derive(Serialize, Debug)]
pub struct Asset {
    pub rel_path: String,
    pub name: String,
    pub author: String,
    pub version: String,
    pub published_at: String,
    pub is_adult: bool,
    pub tags: Vec<String>,
    pub alias: String,
    pub url: String,
    pub description: String,
    pub created_at: String,
    pub cover_path: Option<String>,
    pub item_count: usize,
}

#[derive(Serialize)]
pub struct Entry {
    pub name: String,
    pub rel_path: String,
    pub is_dir: bool,
}

#[derive(Serialize)]
pub struct AssetDetail {
    #[serde(flatten)]
    pub asset: Asset,
    pub items: Vec<Entry>,
    pub schema_version: i64,
    pub cover: Option<String>,
    pub extra_urls: Vec<ExtraUrl>,
}

#[derive(Serialize)]
pub struct ExtraUrl {
    label: String,
    url: String,
}

fn timestamp(t: SystemTime) -> String {
    DateTime::<Local>::from(t).to_rfc3339_opts(SecondsFormat::Millis, false)
}

#[allow(dead_code)]
pub(crate) fn export_marker(dir: &Path) -> Result<Vec<u8>> {
    let mut doc = document(dir)?;
    doc.remove("created_at");
    Ok(doc.to_string().into_bytes())
}

fn document(dir: &Path) -> Result<DocumentMut> {
    let file = dir.join(MARKER);
    let info = file.symlink_metadata()?;
    ensure!(
        info.is_file() && !link(&info),
        "无效的资源描述文件 {MARKER}"
    );
    fs::read_to_string(&file)?
        .trim_start_matches('\u{feff}')
        .parse()
        .with_context(|| format!("无法解析 {}", file.display()))
}

fn string(doc: &DocumentMut, key: &str) -> Option<String> {
    doc.get(key)?.as_str().map(str::to_owned)
}

fn list(doc: &DocumentMut, key: &str) -> Vec<String> {
    doc.get(key)
        .and_then(Item::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_owned)
        .collect()
}

#[derive(Serialize, Default, Clone)]
pub struct ImportedMeta {
    pub name: String,
    pub url: String,
    pub author: String,
    pub published_at: String,
    pub version: String,
    pub is_adult: bool,
    pub tags: Vec<String>,
    pub alias: String,
    pub description: String,
    pub created_at: String,
    pub has_local_cover: bool,
}

pub fn read_direct_meta(dir: &Path) -> Option<(DocumentMut, ImportedMeta)> {
    use std::io::Read;
    const LIMIT: u64 = 256 * 1024;
    if !dir.is_absolute() || !dir.symlink_metadata().is_ok_and(|m| m.is_dir() && !link(&m)) {
        return None;
    }
    let file = dir.join(MARKER);
    let info = file.symlink_metadata().ok()?;
    if !info.is_file() || link(&info) || info.len() > LIMIT {
        return None;
    }
    let mut text = String::new();
    fs::File::open(file).ok()?.take(LIMIT + 1).read_to_string(&mut text).ok()?;
    if text.len() > LIMIT as usize {
        return None;
    }
    let doc: DocumentMut = text.trim_start_matches('\u{feff}').parse().ok()?;
    let field = |key| string(&doc, key).unwrap_or_default();
    let meta = ImportedMeta {
        name: field("name"),
        url: field("url"),
        author: field("author"),
        published_at: field("published_at"),
        version: field("version"),
        is_adult: doc.get("is_adult").and_then(Item::as_bool).unwrap_or(false),
        tags: list(&doc, "tags"),
        alias: field("alias"),
        description: field("description"),
        created_at: field("created_at"),
        has_local_cover: has_local_cover(dir),
    };
    Some((doc, meta))
}

fn created(doc: &DocumentMut) -> Option<DateTime<chrono::FixedOffset>> {
    DateTime::parse_from_rfc3339(doc.get("created_at")?.as_str()?).ok()
}

pub fn merge_base_docs(docs: Vec<DocumentMut>) -> Option<DocumentMut> {
    use std::collections::HashSet;
    let mut docs = docs.into_iter();
    let mut base = docs.next()?;
    let mut urls: HashSet<String> = base.get("extra_urls").and_then(Item::as_array_of_tables)
        .into_iter().flat_map(|tables| tables.iter())
        .filter_map(|table| Some(table.get("url")?.as_str()?.trim().to_owned())).collect();
    for doc in docs {
        for key in ["alias", "description"] {
            if string(&base, key).is_none_or(|s| s.trim().is_empty()) {
                if let Some(s) = string(&doc, key).filter(|s| !s.trim().is_empty()) {
                    set(&mut base, key, Value::from(s));
                }
            }
        }
        if created(&doc).is_some_and(|date| created(&base).is_none_or(|old| date < old)) {
            set(&mut base, "created_at", Value::from(string(&doc, "created_at")?));
        }
        if let Some(entries) = doc.get("extra_urls").and_then(Item::as_array_of_tables) {
            for entry in entries.iter() {
                let Some(url) = entry.get("url").and_then(Item::as_str) else { continue };
                if url.trim().is_empty() || !urls.insert(url.trim().to_owned()) {
                    continue;
                }
                if !base.contains_key("extra_urls") {
                    base["extra_urls"] = Item::ArrayOfTables(toml_edit::ArrayOfTables::new());
                }
                if let Some(dest) = base["extra_urls"].as_array_of_tables_mut() {
                    dest.push(entry.clone());
                }
            }
        }
    }
    Some(base)
}

pub(crate) fn image_ext(path: &Path) -> Option<String> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    IMAGES.contains(&ext.as_str()).then_some(ext)
}

pub(crate) fn has_local_cover(dir: &Path) -> bool {
    active_cover(dir, &DocumentMut::new()).is_some()
}

pub(crate) fn active_cover(dir: &Path, doc: &DocumentMut) -> Option<PathBuf> {
    let valid = |p: &Path| {
        image_ext(p).is_some() && p.symlink_metadata().is_ok_and(|m| m.is_file() && !link(&m))
    };
    if let Some(name) = string(doc, "cover") {
        // Explicit empty string disables automatic detection after clearing a cover.
        if name.is_empty() {
            return None;
        }
        if component(&name) && valid(&dir.join(&name)) {
            return Some(dir.join(name));
        }
    }
    for prefix in ["_cover", "cover"] {
        for ext in IMAGES {
            let p = dir.join(format!("{prefix}.{ext}"));
            if valid(&p) {
                return Some(p);
            }
        }
    }
    None
}

#[cfg(windows)]
pub fn sync_folder(dir: &Path) -> Result<()> {
    let cover = active_cover(dir, &document(dir)?);
    crate::folder_cover::sync(dir, cover.as_deref()).context("无法同步 Windows 文件夹封面")
}

pub fn read(dir: &Path, rel: &str, detail: bool) -> Result<AssetDetail> {
    let doc = document(dir)?;
    let meta = dir.metadata()?;
    let cover = active_cover(dir, &doc);
    let name = string(&doc, "name")
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| split(rel).1.into());
    let time = |key: &str, t: std::io::Result<SystemTime>| {
        string(&doc, key)
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| timestamp(t.unwrap_or(SystemTime::UNIX_EPOCH)))
    };
    let mut items = Vec::new();
    let mut item_count = 0;
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let n = entry
            .file_name()
            .into_string()
            .map_err(|_| anyhow::anyhow!("文件名编码无效"))?;
        if junk(&n)
            || n.eq_ignore_ascii_case(MARKER)
            || cover
                .as_ref()
                .and_then(|p| p.file_name())
                .is_some_and(|f| f.eq_ignore_ascii_case(&entry.file_name()))
        {
            continue;
        }
        item_count += 1;
        if detail {
            items.push(Entry {
                rel_path: join(rel, &n),
                name: n,
                is_dir: entry.file_type()?.is_dir(),
            })
        }
    }
    items.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then_with(|| a.name.cmp(&b.name)));
    let asset = Asset {
        rel_path: rel.into(),
        name,
        author: string(&doc, "author").unwrap_or_default(),
        version: string(&doc, "version").unwrap_or_default(),
        published_at: string(&doc, "published_at").unwrap_or_default(),
        is_adult: doc.get("is_adult").and_then(Item::as_bool).unwrap_or(false),
        tags: list(&doc, "tags"),
        alias: string(&doc, "alias").unwrap_or_default(),
        url: string(&doc, "url").unwrap_or_default(),
        description: string(&doc, "description").unwrap_or_default(),
        created_at: time("created_at", meta.created()),
        cover_path: cover.as_deref().map(display),
        item_count,
    };
    let mut extra_urls = Vec::new();
    if detail {
        if let Some(tables) = doc.get("extra_urls").and_then(Item::as_array_of_tables) {
            for table in tables {
                let field = |key: &str| {
                    table
                        .get(key)
                        .and_then(Item::as_str)
                        .unwrap_or_default()
                        .to_owned()
                };
                extra_urls.push(ExtraUrl {
                    label: field("label"),
                    url: field("url"),
                });
            }
        }
    }
    Ok(AssetDetail {
        asset,
        items,
        extra_urls,
        cover: string(&doc, "cover"),
        schema_version: doc
            .get("schema_version")
            .and_then(Item::as_integer)
            .unwrap_or(1),
    })
}

// Preserve the original key, whitespace and trailing inline comment.
fn set(doc: &mut DocumentMut, key: &str, mut v: Value) {
    if let Some(old) = doc.get(key).and_then(Item::as_value) {
        *v.decor_mut() = old.decor().clone();
    }
    doc[key] = Item::Value(v);
}

pub fn write(dir: &Path, fields: &UpdateAssetInput, new: bool) -> Result<()> {
    write_with_base(dir, fields, new, None)
}

pub fn write_with_base(
    dir: &Path, fields: &UpdateAssetInput, new: bool, base: Option<DocumentMut>,
) -> Result<()> {
    let marker = dir.join(MARKER);
    let mut doc = if new {
        base.unwrap_or_default()
    } else {
        document(dir)?
    };
    if new {
        if !doc.contains_key("schema_version") { doc["schema_version"] = value(1); }
        if !doc.contains_key("is_adult") { doc["is_adult"] = value(false); }
        if !doc.contains_key("tags") { doc["tags"] = value(Array::new()); }
    }
    let mut changed = new;
    for (key, input) in [
        ("name", &fields.name),
        ("url", &fields.url),
        ("author", &fields.author),
        ("published_at", &fields.published_at),
        ("version", &fields.version),
        ("alias", &fields.alias),
        ("description", &fields.description),
    ] {
        let fallback = if key == "name" {
            dir.file_name().and_then(|n| n.to_str()).unwrap_or_default()
        } else {
            ""
        };
        if new && key == "version" && input.as_deref() == Some("")
            && string(&doc, key).is_some_and(|v| !v.trim().is_empty())
        {
            continue;
        }
        if let Some(s) = input.as_deref().or((new && !doc.contains_key(key)).then_some(fallback)) {
            ensure!(key != "name" || !s.trim().is_empty(), "请输入资源名称");
            if string(&doc, key).as_deref() != Some(s) {
                set(&mut doc, key, Value::from(s));
                changed = true;
            }
        }
    }
    if let Some(adult) = fields.is_adult {
        if new || doc.get("is_adult").and_then(Item::as_bool) != Some(adult) {
            set(&mut doc, "is_adult", Value::from(adult));
            changed = true;
        }
    }
    if let Some(tags) = &fields.tags {
        if new || !doc.contains_key("tags") || list(&doc, "tags") != *tags {
            let array: Array = tags.iter().map(String::as_str).collect();
            set(&mut doc, "tags", Value::Array(array));
            changed = true;
        }
    }

    let old = active_cover(dir, &doc);
    let mut pending = None;
    if let Some(source) = &fields.cover_path {
        let source = fs::canonicalize(source).context("封面不可用")?;
        let ext = image_ext(&source).context("不支持的封面格式")?;
        let name = format!("_cover.{ext}");
        let target = dir.join(&name);
        let same_file = source.as_os_str().eq_ignore_ascii_case(target.as_os_str());
        if !same_file {
            let replace = !new
                && old
                    .as_ref()
                    .is_some_and(|p| p.as_os_str().eq_ignore_ascii_case(target.as_os_str()));
            ensure!(
                replace || !target.try_exists()?,
                "同名文件已存在，无法覆盖本体"
            );
            let mut temp = NamedTempFile::new_in(dir)?;
            std::io::copy(&mut fs::File::open(source)?, &mut temp)?;
            pending = Some((temp, target, replace));
        }
        if !same_file || string(&doc, "cover").as_ref() != Some(&name) {
            set(&mut doc, "cover", Value::from(name));
            changed = true;
        }
    } else if fields.clear_cover && (new || old.is_some()) {
        set(&mut doc, "cover", Value::from(""));
        changed = true;
    }
    if new {
        if created(&doc).is_none() {
            set(&mut doc, "created_at", Value::from(timestamp(SystemTime::now())));
        }
        // A missing key keeps automatic detection enabled for future covers.
        if !doc.contains_key("cover") {
            if let Some(name) = old
                .as_deref()
                .and_then(Path::file_name)
                .and_then(|n| n.to_str())
            {
                doc["cover"] = value(name);
            }
        }
    }
    // Sort decorated keys in place. Keep unknown fields stable and tables after the root values.
    let rank = |key: &str| {
        FIELD_ORDER
            .iter()
            .position(|&k| k == key)
            .unwrap_or(FIELD_ORDER.len())
    };
    let ordered = doc.iter().map(|(key, _)| rank(key)).is_sorted();
    if !changed && ordered {
        return Ok(());
    }
    doc.as_table_mut()
        .sort_values_by(|a, _, b, _| rank(a.get()).cmp(&rank(b.get())));
    let text = doc.to_string();
    let previous_text = if !new && pending.is_some() {
        Some(fs::read(&marker)?)
    } else {
        None
    };
    if new {
        let mut temp = NamedTempFile::new_in(dir)?;
        std::io::Write::write_all(&mut temp, text.as_bytes())?;
        temp.persist_noclobber(&marker)
            .context("已有 _meta.toml，不能重复纳管")?;
    } else {
        atomic_write(&marker, text.as_bytes())?;
    }
    if let Some((temp, target, replace)) = pending {
        let saved = if replace {
            temp.persist(target)
        } else {
            temp.persist_noclobber(target)
        };
        if let Err(err) = saved {
            // Undo only this operation's marker if a locked file prevented cover publication.
            ensure!(
                fs::read(&marker)? == text.as_bytes(),
                "封面写入失败，{MARKER} 已在外部变更，请刷新"
            );
            if let Some(bytes) = previous_text {
                atomic_write(&marker, &bytes)?;
            } else {
                fs::remove_file(&marker)?;
            }
            return Err(err).context("封面写入失败，请检查文件占用或重名");
        }
    }
    if !new && (fields.clear_cover || fields.cover_path.is_some()) {
        if let Some(previous) = old {
            if previous
                .file_stem()
                .is_some_and(|n| n.eq_ignore_ascii_case("_cover"))
                && !active_cover(dir, &doc)
                    .is_some_and(|p| p.as_os_str().eq_ignore_ascii_case(previous.as_os_str()))
            {
                trash::delete(dunce::simplified(&previous)).context("旧封面未能移入回收站")?;
            }
        }
    }
    Ok(())
}
