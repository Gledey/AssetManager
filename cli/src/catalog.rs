use crate::{
    asset_format::{item_id, junk, link, list, string, MARKER},
    Error,
};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    fs,
    io::{self, Read},
    path::{Path, PathBuf},
};
use toml_edit::DocumentMut;

const MAX_META: u64 = 1024 * 1024;
#[derive(Serialize)]
pub(crate) struct Record {
    pub(crate) rel_path: String,
    pub(crate) booth_id: Option<String>,
    pub(crate) name: String,
    alias: String,
    author: String,
    version: String,
    pub(crate) tags: Vec<String>,
    is_adult: bool,
    #[serde(skip)]
    description: String,
    #[serde(skip)]
    cover: String,
}

fn read(dir: &Path, rel_path: String) -> Option<Record> {
    let mut raw = String::new();
    fs::File::open(dir.join(MARKER))
        .ok()?
        .take(MAX_META + 1)
        .read_to_string(&mut raw)
        .ok()?;
    if raw.len() > MAX_META as usize {
        return None;
    }
    let doc = raw
        .trim_start_matches('\u{feff}')
        .parse::<DocumentMut>()
        .ok()?;
    let field = |key| string(&doc, key).unwrap_or_default();
    let name = string(&doc, "name")
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| rel_path.rsplit('/').next().unwrap().to_owned());
    Some(Record {
        rel_path,
        name,
        booth_id: item_id(&field("url")).ok(),
        alias: field("alias"),
        author: field("author"),
        version: field("version"),
        tags: list(&doc, "tags"),
        is_adult: doc
            .get("is_adult")
            .and_then(|x| x.as_bool())
            .unwrap_or(false),
        description: field("description"),
        cover: field("cover"),
    })
}

pub fn root(path: &Path) -> Result<PathBuf, Error> {
    if !path.is_absolute()
        || !path
            .symlink_metadata()
            .is_ok_and(|m| m.is_dir() && !link(&m))
    {
        return Err(Error::Root);
    }
    path.canonicalize().map_err(|_| Error::Root)
}

#[derive(Default)]
pub(crate) struct Catalog {
    pub records: Vec<Record>,
    pub skipped: usize,
    pub candidates: Vec<String>,
    pub boundaries: Vec<String>,
}
impl Catalog {
    // Stop at the first marker even when it is malformed. Never treat its contents as a second asset.
    pub fn scan(root: &Path) -> Result<Self, Error> {
        let mut result = Self::default();
        let mut stack = vec![(root.to_owned(), String::new())];
        while let Some((dir, rel)) = stack.pop() {
            if !dir
                .symlink_metadata()
                .is_ok_and(|m| m.is_dir() && !link(&m))
            {
                if rel.is_empty() {
                    return Err(Error::Root);
                }
                result.skipped += 1;
                continue;
            }
            if !rel.is_empty() {
                match dir.join(MARKER).symlink_metadata() {
                    Ok(m) => {
                        result.boundaries.push(rel.clone());
                        if m.is_file() && !link(&m) && m.len() <= MAX_META {
                            if let Some(asset) = read(&dir, rel) {
                                result.records.push(asset);
                                continue;
                            }
                        }
                        result.skipped += 1;
                        continue;
                    }
                    Err(e) if e.kind() == io::ErrorKind::NotFound => {}
                    Err(_) => {
                        result.skipped += 1;
                        continue;
                    }
                }
            }
            let Ok(children) = fs::read_dir(&dir) else {
                if rel.is_empty() {
                    return Err(Error::Root);
                }
                result.skipped += 1;
                continue;
            };
            let mut package = false;
            for child in children {
                let Ok(entry) = child else {
                    result.skipped += 1;
                    continue;
                };
                let Ok(name) = entry.file_name().into_string() else {
                    result.skipped += 1;
                    continue;
                };
                if junk(&name) {
                    continue;
                }
                let Ok(meta) = entry.metadata() else {
                    result.skipped += 1;
                    continue;
                };
                if link(&meta) {
                    result.skipped += 1;
                    continue;
                }
                if meta.is_file() && crate::plan::package(&name) {
                    package = true;
                }
                if meta.is_dir() {
                    let path = if rel.is_empty() {
                        name
                    } else {
                        format!("{rel}/{name}")
                    };
                    stack.push((entry.path(), path));
                }
            }
            if package && !rel.is_empty() {
                result.candidates.push(rel);
            }
        }
        result.records.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));
        Ok(result)
    }
}

fn files(root: &Path, asset: &Record) -> Result<Vec<Value>, Error> {
    // The caller's path is only a lookup key. Walk the exact components returned by our own scan.
    let mut dir = root.to_owned();
    for part in asset.rel_path.split('/') {
        dir.push(part);
        if !dir
            .symlink_metadata()
            .is_ok_and(|m| m.is_dir() && !link(&m))
        {
            return Err(Error::Read);
        }
    }
    let mut names = BTreeMap::new();
    for entry in fs::read_dir(dir).map_err(|_| Error::Read)? {
        let entry = entry.map_err(|_| Error::Read)?;
        let meta = entry.metadata().map_err(|_| Error::Read)?;
        let name = entry.file_name().into_string().map_err(|_| Error::Read)?;
        if junk(&name) || link(&meta) || name.eq_ignore_ascii_case(MARKER) || name == asset.cover {
            continue;
        }
        names.insert(name, meta.is_dir());
    }
    Ok(names
        .into_iter()
        .map(|(name, is_dir)| json!({"name":name,"is_dir":is_dir}))
        .collect())
}

pub fn execute(root: &Path, cmd: &str, args: &Value) -> Result<Value, Error> {
    crate::validate(cmd, args)?;
    let Catalog {
        records, skipped, ..
    } = Catalog::scan(root)?;
    let offset = args["offset"].as_u64().unwrap_or(0) as usize;
    let limit = args["limit"].as_u64().unwrap_or(20) as usize;
    let page = |total: usize, items: Vec<Value>| json!({"total":total,"offset":offset,"limit":limit,"items":items,"skipped":skipped});
    let result = match cmd {
        "stats" | "duplicates" => {
            let mut ids = BTreeMap::<&str, usize>::new();
            for id in records.iter().filter_map(|a| a.booth_id.as_deref()) {
                *ids.entry(id).or_default() += 1
            }
            let duplicates = ids.iter().filter(|(_, n)| **n > 1);
            if cmd == "stats" {
                json!({"assets":records.len(),"booth_products":ids.len(),"duplicate_products":duplicates.count(),
                    "without_booth_id":records.iter().filter(|a|a.booth_id.is_none()).count(),"skipped":skipped})
            } else {
                page(
                    duplicates.clone().count(),
                    duplicates
                        .skip(offset)
                        .take(limit)
                        .map(|(id, n)| json!({"booth_id":id,"count":n}))
                        .collect(),
                )
            }
        }
        "search" => {
            let text = |k: &str| args[k].as_str().unwrap_or("").to_lowercase();
            let query = text("query");
            let tag = text("tag");
            let author = text("author");
            let matches = records.iter().filter(|a| {
                let id = a.booth_id.as_deref().unwrap_or("");
                args["booth_id"].as_str().is_none_or(|wanted| id == wanted)
                    && (tag.is_empty() || a.tags.iter().any(|t| t.to_lowercase() == tag))
                    && (author.is_empty() || a.author.to_lowercase().contains(&author))
                    && (query.is_empty()
                        || [
                            a.name.as_str(),
                            &a.alias,
                            &a.rel_path,
                            &a.author,
                            &a.version,
                            id,
                        ]
                        .into_iter()
                        .chain(a.tags.iter().map(String::as_str))
                        .any(|s| s.to_lowercase().contains(&query)))
            });
            page(
                matches.clone().count(),
                matches.skip(offset).take(limit).map(|a| json!(a)).collect(),
            )
        }
        "show" | "files" => {
            let asset = records
                .iter()
                .find(|a| Some(a.rel_path.as_str()) == args["path"].as_str())
                .ok_or(Error::Missing)?;
            if cmd == "show" {
                let mut row = json!(asset);
                row["description"] =
                    json!(asset.description.chars().take(4096).collect::<String>());
                row["description_truncated"] = json!(asset.description.chars().nth(4096).is_some());
                row["booth_url"] = json!(asset
                    .booth_id
                    .as_ref()
                    .map(|id| format!("https://booth.pm/items/{id}")));
                row
            } else {
                let items = files(root, asset)?;
                page(
                    items.len(),
                    items.into_iter().skip(offset).take(limit).collect(),
                )
            }
        }
        _ => return Err(Error::Args),
    };
    if result.to_string().len() > 512 * 1024 {
        return Err(Error::Large);
    }
    Ok(result)
}
