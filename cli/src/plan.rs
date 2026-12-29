use crate::{
    asset_format::{link, MARKER},
    catalog::{Catalog, Record},
    Error, Options,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::Read,
    path::Path,
};
use toml_edit::{value, Array, DocumentMut};

pub fn hash(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
pub fn package(name: &str) -> bool {
    let s = name.to_ascii_lowercase();
    [
        ".zip",
        ".unitypackage",
        ".7z",
        ".rar",
        ".fbx",
        ".vrm",
        ".blend",
        ".psd",
    ]
    .iter()
    .any(|ext| s.ends_with(ext))
}
#[derive(Serialize, Deserialize, Clone)]
pub struct Change {
    pub path: String,
    pub dest: Option<String>,
    pub before: Option<String>,
    pub after: Option<String>,
    pub stamp: String,
}
pub struct Plan {
    pub preview: Value,
    pub changes: Vec<Change>,
}

#[derive(Deserialize)]
struct Product {
    id: String,
    title: String,
    #[serde(default)]
    shop: String,
    #[serde(default)]
    aliases: Vec<String>,
    #[serde(default)]
    category: String,
}
#[derive(Default)]
struct Index {
    ids: BTreeMap<String, Product>,
    names: BTreeMap<String, BTreeSet<String>>,
}
fn norm(s: &str) -> String {
    s.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}
fn prefix(s: &str) -> Option<&str> {
    let n = s.bytes().take_while(u8::is_ascii_digit).count();
    ((5..=12).contains(&n) && !s[n..].starts_with(|c: char| c.is_ascii_alphabetic()))
        .then_some(&s[..n])
}
fn leaf(path: &str) -> &str {
    path.rsplit('/').next().unwrap()
}
fn name_key(s: &str) -> String {
    let s = s.to_lowercase();
    let trimmed = s
        .rsplit_once([' ', '_', '-'])
        .filter(|(_, v)| {
            v.starts_with('v')
                && v[1..].starts_with(|c: char| c.is_ascii_digit())
                && v[1..].chars().all(|c| c.is_ascii_digit() || c == '.')
        })
        .map_or(s.as_str(), |(a, _)| a);
    norm(trimmed)
}
fn free_title(s: &str) -> Option<&str> {
    let (label, title) = s.trim().split_once('】')?;
    matches!(label.to_lowercase().as_str(), "【無料" | "【free").then_some(title.trim())
}
fn supporting_package(dir: &Path, key: &str) -> Option<String> {
    let mut candidates = vec![];
    for entry in fs::read_dir(dir).ok()? {
        let e = entry.ok()?;
        let meta = e.metadata().ok()?;
        if link(&meta) || !meta.is_file() {
            continue;
        }
        let name = e.file_name().into_string().ok()?;
        if !package(&name) {
            continue;
        }
        let stem = name.rsplit_once('.')?.0;
        let mut parts: Vec<_> = stem.split(['_', '-', ' ', '.']).collect();
        while parts.last().is_some_and(|p| {
            !p.is_empty()
                && p.trim_start_matches(['v', 'V'])
                    .chars()
                    .all(|c| c.is_ascii_digit())
        }) {
            parts.pop();
        }
        if name_key(stem) == key || norm(&parts.join("")) == key {
            candidates.push(name)
        }
    }
    candidates.into_iter().min()
}
impl Index {
    fn load(options: &Options) -> Result<Self, Error> {
        let mut index = Self::default();
        let Some(path) = &options.catalog else {
            return Ok(index);
        };
        let raw = bounded(path, 64 * 1024 * 1024).map_err(|_| Error::Catalog)?;
        let data: Vec<Product> =
            serde_json::from_str(raw.trim_start_matches('\u{feff}')).map_err(|_| Error::Catalog)?;
        for p in data {
            if p.id.is_empty()
                || p.id.len() > 32
                || p.id.starts_with('0')
                || !p.id.bytes().all(|b| b.is_ascii_digit())
                || p.title.trim().is_empty()
                || index.ids.contains_key(&p.id)
            {
                return Err(Error::Catalog);
            }
            for a in std::iter::once(&p.title).chain(p.aliases.iter()) {
                let k = name_key(a);
                if k.chars().count() >= 4 {
                    index.names.entry(k).or_default().insert(p.id.clone());
                }
            }
            if let Some(title) = free_title(&p.title) {
                let key = name_key(title);
                if key.chars().count() >= 6 {
                    index.names.entry(key).or_default().insert(p.id.clone());
                }
            }
            index.ids.insert(p.id.clone(), p);
        }
        Ok(index)
    }
    fn identify(&self, path: &str) -> (Option<String>, &'static str) {
        if let Some(id) = prefix(leaf(path)) {
            return (
                Some(id.into()),
                if self.ids.contains_key(id) {
                    "catalog_id"
                } else {
                    "unverified_id"
                },
            );
        }
        if let Some(ids) = self.names.get(&name_key(leaf(path))) {
            if ids.len() == 1 {
                let id = ids.first().unwrap();
                let product = &self.ids[id];
                let direct = std::iter::once(&product.title)
                    .chain(&product.aliases)
                    .any(|s| name_key(s) == name_key(leaf(path)));
                return (
                    Some(id.clone()),
                    if direct {
                        "exact_name"
                    } else {
                        "title_and_package"
                    },
                );
            }
            return (None, "ambiguous");
        }
        (None, "unknown")
    }
}
pub fn bounded(path: &Path, max: u64) -> Result<String, Error> {
    if !path
        .symlink_metadata()
        .is_ok_and(|m| m.is_file() && !link(&m) && m.len() <= max)
    {
        return Err(Error::Conflict);
    }
    let mut s = String::new();
    fs::File::open(path)
        .map_err(|_| Error::Read)?
        .take(max + 1)
        .read_to_string(&mut s)
        .map_err(|_| Error::Read)?;
    if s.len() as u64 > max {
        return Err(Error::Large);
    }
    Ok(s)
}
pub fn missing(path: &Path) -> bool {
    path.symlink_metadata()
        .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound)
}
pub fn directory(path: &Path) -> bool {
    path.symlink_metadata()
        .is_ok_and(|m| m.is_dir() && !link(&m))
}
pub fn checked(root: &Path, rel: &str) -> Result<std::path::PathBuf, Error> {
    let mut path = root.to_owned();
    if !directory(root) {
        return Err(Error::Conflict);
    }
    let mut parts = rel.split('/').peekable();
    while let Some(part) = parts.next() {
        if part.is_empty()
            || part.ends_with(['.', ' '])
            || part.contains(['\\', ':', '\0'])
            || crate::asset_format::junk(part)
        {
            return Err(Error::Conflict);
        }
        path.push(part);
        if !directory(&path) || (parts.peek().is_some() && !missing(&path.join(MARKER))) {
            return Err(Error::Conflict);
        }
    }
    Ok(path)
}
// Fingerprint names, sizes and modification times without reading payload bytes.
pub fn stamp(dir: &Path) -> Result<String, Error> {
    let mut stack = vec![dir.to_owned()];
    let mut rows = BTreeMap::new();
    while let Some(d) = stack.pop() {
        for e in fs::read_dir(&d).map_err(|_| Error::Read)? {
            let e = e.map_err(|_| Error::Read)?;
            let path = e.path();
            if d == dir && e.file_name() == MARKER {
                continue;
            }
            let m = e.metadata().map_err(|_| Error::Read)?;
            if link(&m) || e.file_name().eq_ignore_ascii_case(MARKER) {
                return Err(Error::Conflict);
            }
            let key = path
                .strip_prefix(dir)
                .unwrap()
                .to_str()
                .ok_or(Error::Read)?
                .to_owned();
            rows.insert(
                key,
                (m.is_dir(), m.len(), m.modified().map_err(|_| Error::Read)?),
            );
            if m.is_dir() {
                stack.push(path)
            }
        }
    }
    Ok(hash(&serde_json::to_vec(&rows).map_err(|_| Error::Read)?))
}

fn category(a: &Record, index: &Index) -> Option<(&'static str, String)> {
    const RULES: &[(&str, &[&str])] = &[
        ("Hair", &["hair", "髪型", "ヘア", "发型"]),
        (
            "Texture",
            &["texture", "makeup", "テクスチャ", "メイク", "贴图"],
        ),
        (
            "Clothing",
            &[
                "clothing",
                "clothes",
                "dress",
                "outfit",
                "coat",
                "衣装",
                "服装",
                "着物",
                "水着",
                "ドレス",
                "衣服",
            ],
        ),
        (
            "Accessories",
            &[
                "accessories",
                "accessory",
                "earring",
                "アクセサリー",
                "ピアス",
                "饰品",
            ],
        ),
        (
            "Characters",
            &[
                "オリジナル3dモデル",
                "3d character",
                "3dモデル本体",
                "原创角色",
            ],
        ),
        (
            "Motion & Animation",
            &["motion", "animation", "アニメーション", "モーション"],
        ),
        (
            "Tools",
            &["shader", "gimmick", "unity tool", "シェーダー", "ギミック"],
        ),
        ("3D Props", &["3d props", "小物", "道具"]),
    ];
    if let Some(p) = a.booth_id.as_ref().and_then(|id| index.ids.get(id)) {
        if let Some((target, _)) = RULES.iter().find(|(t, _)| {
            p.category.eq_ignore_ascii_case(t)
                || p.category.eq_ignore_ascii_case(&format!("3D {t}"))
        }) {
            return Some((target, format!("category: {}", p.category)));
        }
    }
    let name = a.name.to_lowercase();
    for tags_only in [true, false] {
        let mut matches = vec![];
        for &(dest, terms) in RULES {
            if let Some(term) = terms.iter().find(|&&t| {
                if tags_only {
                    a.tags.iter().any(|tag| tag.eq_ignore_ascii_case(t))
                } else if t.is_ascii() {
                    name.split(|c: char| !c.is_ascii_alphanumeric())
                        .any(|word| word == t)
                } else {
                    name.contains(t)
                }
            }) {
                matches.push((
                    dest,
                    format!("{}: {term}", if tags_only { "tag" } else { "name" }),
                ))
            }
        }
        if matches.len() > 1 {
            return None;
        }
        if let Some(m) = matches.pop() {
            return Some(m);
        }
    }
    None
}
fn tag_edit(original: &str, tags: &[String]) -> Result<String, Error> {
    let mut doc = original
        .trim_start_matches('\u{feff}')
        .parse::<DocumentMut>()
        .map_err(|_| Error::Conflict)?;
    if !doc.contains_key("tags") {
        doc["tags"] = value(Array::new())
    }
    let arr = doc["tags"].as_array_mut().ok_or(Error::Conflict)?;
    if !arr.iter().all(|v| v.is_str()) {
        return Err(Error::Conflict);
    }
    for tag in tags {
        arr.push(tag.as_str())
    }
    let mut out = doc.to_string();
    if original.contains("\r\n") {
        out = out.replace("\r\n", "\n").replace('\n', "\r\n")
    }
    if original.starts_with('\u{feff}') {
        out.insert(0, '\u{feff}')
    }
    if out.len() > 1024 * 1024 {
        return Err(Error::Large);
    }
    Ok(out)
}
fn marker(product: &Product) -> String {
    let mut doc = DocumentMut::new();
    doc["name"] = value(product.title.clone());
    doc["author"] = value(product.shop.clone());
    doc["url"] = value(format!("https://booth.pm/items/{}", product.id));
    doc["schema_version"] = value(1);
    doc["tags"] = value(Array::new());
    doc.to_string()
}

fn discovered(scan: &Catalog) -> Vec<String> {
    let mut dirs = BTreeSet::new();
    for s in &scan.candidates {
        let mut parts = s.split('/');
        let mut boundary = String::new();
        for part in parts.by_ref() {
            if !boundary.is_empty() {
                boundary.push('/')
            }
            boundary.push_str(part);
            if prefix(part).is_some() {
                break;
            }
        }
        if !scan
            .boundaries
            .iter()
            .any(|b| b.starts_with(&format!("{boundary}/")))
        {
            dirs.insert(boundary);
        }
    }
    dirs.iter()
        .filter(|s| !dirs.iter().any(|other| other.starts_with(&format!("{s}/"))))
        .cloned()
        .collect()
}
pub fn build(root: &Path, opts: &Options, args: &Value) -> Result<Plan, Error> {
    crate::validate("preview", args)?;
    let op = args["operation"].as_str().ok_or(Error::Args)?;
    if (op == "tag") != args.get("tags").is_some() {
        return Err(Error::Args);
    }
    let index = Index::load(opts)?;
    let scan = Catalog::scan(root)?;
    let mut entries = BTreeMap::new();
    let mut ids = BTreeMap::<String, usize>::new();
    let mut targets = BTreeMap::<String, usize>::new();
    for a in &scan.records {
        if let Some(id) = &a.booth_id {
            *ids.entry(id.clone()).or_default() += 1
        }
        if op != "adopt" {
            entries.insert(a.rel_path.clone(), Some(a));
        }
        if op == "classify" {
            if let Some((cat, _)) = category(a, &index) {
                *targets
                    .entry(format!("{cat}/{}", leaf(&a.rel_path)).to_lowercase())
                    .or_default() += 1;
            }
        }
    }
    if matches!(op, "adopt" | "recognize") {
        for path in discovered(&scan) {
            if let Some(id) = index.identify(&path).0 {
                *ids.entry(id).or_default() += 1
            }
            entries.insert(path, None);
        }
    }
    if let Some(paths) = args["paths"].as_array() {
        let select: BTreeSet<_> = paths.iter().filter_map(Value::as_str).collect();
        if select.iter().any(|p| !entries.contains_key(*p)) {
            return Err(Error::Missing);
        }
        entries.retain(|k, _| select.contains(k.as_str()));
    }
    let total = entries.len();
    let limit = args["limit"].as_u64().unwrap_or(20) as usize;
    let offset = args["offset"].as_u64().unwrap_or(0) as usize;
    let mut items = vec![];
    let mut changes = vec![];
    for (path, asset) in entries.into_iter().skip(offset).take(limit) {
        let dir = checked(root, &path)?;
        let mut row = json!({"path":path,"managed":asset.is_some(),"status":"review"});
        let mut change = Change {
            path: path.clone(),
            dest: None,
            before: None,
            after: None,
            stamp: String::new(),
        };
        match (op, asset) {
            ("tag", Some(a)) => {
                let mut tags = a.tags.clone();
                let mut added = vec![];
                for tag in args["tags"].as_array().unwrap() {
                    let s = tag.as_str().unwrap().trim();
                    if !tags.iter().any(|t| t.to_lowercase() == s.to_lowercase()) {
                        tags.push(s.to_owned());
                        added.push(s.to_owned());
                    }
                }
                row["before"] = json!(a.tags);
                row["after"] = json!(tags);
                if added.is_empty() {
                    row["status"] = json!("unchanged")
                } else {
                    let old = bounded(&dir.join(MARKER), 1024 * 1024)?;
                    if let Ok(new) = tag_edit(&old, &added) {
                        change.before = Some(old);
                        change.after = Some(new);
                    } else {
                        row["status"] = json!("invalid_metadata")
                    }
                }
            }
            ("classify", Some(a)) => {
                if let Some((cat, reason)) = category(a, &index) {
                    let dest = format!("{cat}/{}", leaf(&path));
                    let parent = root.join(cat);
                    row["target"] = json!(dest);
                    row["evidence"] = json!(reason);
                    if dest == path {
                        row["status"] = json!("unchanged")
                    } else if targets[&dest.to_lowercase()] > 1
                        || !missing(&root.join(&dest))
                        || (!missing(&parent)
                            && (!directory(&parent) || !missing(&parent.join(MARKER))))
                        || a.booth_id.as_ref().is_some_and(|id| ids[id] > 1)
                    {
                        row["status"] = json!("conflict")
                    } else {
                        change.before = Some(bounded(&dir.join(MARKER), 1024 * 1024)?);
                        change.dest = Some(dest);
                    }
                } else {
                    row["status"] = json!("no_unique_rule")
                }
            }
            ("recognize" | "adopt", _) => {
                let (guess, evidence) = index.identify(&path);
                let known = asset.and_then(|a| a.booth_id.as_ref());
                let id = known.or(guess.as_ref());
                let product = id.and_then(|i| index.ids.get(i));
                row["booth_id"] = json!(id);
                row["folder_id"] = json!(prefix(leaf(&path)));
                row["inferred_id"] = json!(guess);
                row["inference"] = json!(evidence);
                row["evidence"] = json!(if known.is_some() {
                    "metadata"
                } else {
                    evidence
                });
                row["title"] = json!(product.map(|p| &p.title));
                row["catalog_match"] = json!(product.is_some());
                row["status"] = json!(if known.is_some()
                    && guess.is_some()
                    && known != guess.as_ref()
                {
                    "conflict"
                } else if id.is_some_and(|i| ids.get(i).is_some_and(|n| *n > 1)) {
                    "duplicate"
                } else if known.is_some() {
                    "registered"
                } else if product.is_some() {
                    "matched"
                } else {
                    evidence
                });
                if evidence == "title_and_package" && row["status"] == "matched" {
                    if let Some(file) = supporting_package(&dir, &name_key(leaf(&path))) {
                        row["package"] = json!(file)
                    } else {
                        row["status"] = json!("needs_evidence");
                        row["evidence"] = json!("title_only")
                    }
                }
                if op == "adopt" && row["status"] == "matched" {
                    let p = product.unwrap();
                    let data = marker(p);
                    if data.len() > 1024 * 1024 {
                        return Err(Error::Large);
                    }
                    row["author"] = json!(p.shop);
                    row["target"] = json!(format!("{path}/{MARKER}"));
                    change.after = Some(data);
                }
            }
            _ => return Err(Error::Args),
        }
        if change.dest.is_some() || change.after.is_some() {
            if op != "tag" {
                match stamp(&dir) {
                    Ok(s) => change.stamp = s,
                    Err(_) => {
                        row["status"] = json!("unsafe_tree");
                        items.push(row);
                        continue;
                    }
                }
            }
            row["status"] = json!("ready");
            changes.push(change);
        }
        items.push(row);
    }
    let mut preview = json!({"operation":op,"total":total,"limit":limit,"offset":offset,"ready":changes.len(),"skipped":scan.skipped,"items":items});
    if preview.to_string().len() > 512 * 1024 {
        return Err(Error::Large);
    }
    if !changes.is_empty() {
        let bytes = serde_json::to_vec(&(root, &preview, &changes)).map_err(|_| Error::Read)?;
        if bytes.len() > 16 * 1024 * 1024 {
            return Err(Error::Large);
        }
        preview["digest"] = json!(hash(&bytes));
    }
    Ok(Plan { preview, changes })
}
