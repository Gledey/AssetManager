use crate::{
    index_store::Library,
    metadata::{CreateAssetInput, UpdateAssetInput},
    version,
};
use anyhow::{bail, ensure, Context, Result};
use reqwest::blocking::{Client, Response};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    io::{Read, Write},
    path::Path,
    sync::{Arc, Mutex},
    time::Duration,
};
use tempfile::NamedTempFile;
use url::Url;

pub fn item_id(input: &str) -> Result<String> {
    let invalid = "请输入有效的 Booth 商品链接，例如 https://booth.pm/zh-cn/items/<商品ID>";
    let url = Url::parse(input.trim()).context(invalid)?;
    let host = url.host_str().context(invalid)?;
    ensure!(
        matches!(url.scheme(), "https" | "http")
            && (host == "booth.pm" || host.ends_with(".booth.pm")),
        invalid
    );
    let parts: Vec<_> = url.path().trim_matches('/').split('/').collect();
    let id = match parts.as_slice() {
        ["items", id] => *id,
        [locale, "items", id]
            if !locale.is_empty()
                && locale.chars().all(|c| c.is_ascii_alphabetic() || c == '-') =>
        {
            *id
        }
        _ => bail!(invalid),
    };
    ensure!(
        !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit()),
        invalid
    );
    Ok(id.into())
}

pub fn category_name(raw: &str) -> Result<String> {
    let raw = raw.trim();
    let local = match raw {
        "3D Props" => "3D Props",
        "3D Models (Other)" | "" => "Other",
        "3D Environments / World" => "Environments & World",
        other => other.strip_prefix("3D ").unwrap_or(other),
    };
    let normalized = local
        .split('/')
        .map(str::trim)
        .collect::<Vec<_>>()
        .join(" & ");
    crate::index_store::clean(&normalized)
}

#[derive(Deserialize)]
pub struct Import {
    pub item_id: String,
    pub sources: Vec<String>,
    pub version_source: Option<String>,
    pub category: String,
    pub existing_rel_path: Option<String>,
    pub existing_is_dir: Option<bool>,
    #[serde(default)]
    pub delete_sources: bool,
}

#[derive(Serialize, Debug)]
pub struct CreateResult {
    pub rel_path: String,
    pub source_delete_failures: Vec<String>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum SyncStatus {
    Updated,
    Unchanged,
}

#[derive(Serialize)]
pub struct BoothPreview {
    pub item_id: String,
    pub name: String,
    pub author: String,
    pub url: String,
    pub published_at: String,
    pub is_adult: bool,
    pub tags: Vec<String>,
    pub booth_category: String,
    pub suggested_category: String,
    pub existing_category: Option<String>,
    pub has_cover: bool,
}

#[derive(Deserialize)]
struct Named {
    name: Option<String>,
}
#[derive(Deserialize)]
struct Image {
    original: Option<String>,
}
#[derive(Deserialize)]
pub struct Product {
    name: String,
    #[serde(default)]
    tags: serde_json::Value,
    shop: Option<Named>,
    category: Option<Named>,
    url: Option<String>,
    is_adult: Option<bool>,
    published_at: Option<String>,
    images: Option<Vec<Image>>,
}

// Serialize requests for one item only. No library lock is held during a preview request.
type Slot = Arc<Mutex<Option<Arc<Product>>>>;
#[derive(Default)]
pub struct Pending(Mutex<HashMap<String, Slot>>);

impl Pending {
    pub fn get_or_fetch(
        &self,
        id: &str,
        fresh: bool,
        fetch: impl FnOnce(&str) -> Result<Product>,
    ) -> Result<Arc<Product>> {
        let slot = self
            .0
            .lock()
            .map_err(|_| anyhow::anyhow!("预览缓存不可用"))?
            .entry(id.into())
            .or_default()
            .clone();
        let mut stored = slot.lock().map_err(|_| anyhow::anyhow!("预览缓存不可用"))?;
        if let Some(product) = stored.as_ref().filter(|_| !fresh) {
            return Ok(product.clone());
        }
        let product = Arc::new(fetch(id)?);
        *stored = Some(product.clone());
        Ok(product)
    }

    fn cached(&self, id: &str) -> Result<Arc<Product>> {
        self.get_or_fetch(id, false, |_| {
            bail!("商品预览已失效，请重新获取 Booth 信息")
        })
    }

    pub fn import(
        &self,
        lib: &mut Library,
        request: Import,
        image: ImageLoader,
    ) -> Result<CreateResult> {
        let product = self.cached(&request.item_id)?;
        let preview = product.preview(lib, &request.item_id)?;
        let detected_version = match &request.version_source {
            Some(path) => {
                if let Some(rel) = &request.existing_rel_path {
                    ensure!(
                        lib.unregistered_items(rel)?
                            .iter()
                            .any(|e| &e.rel_path == path),
                        "无效版本源"
                    );
                } else {
                    ensure!(request.sources.contains(path), "版本源不在导入列表中");
                }
                version::detect(std::slice::from_ref(path))
            }
            None if request.existing_rel_path.is_some() => {
                version::existing(lib, request.existing_rel_path.as_deref().unwrap())?
            }
            None => version::detect(&request.sources),
        };
        let fields = UpdateAssetInput {
            name: Some(preview.name),
            author: Some(preview.author),
            url: Some(preview.url),
            published_at: Some(preview.published_at),
            is_adult: Some(preview.is_adult),
            version: Some(detected_version),
            tags: Some(preview.tags),
            description: Some(String::new()),
            ..Default::default()
        };
        self.create(
            lib,
            CreateAssetInput {
                category_rel_path: request.category,
                booth_item_id: preview.has_cover.then_some(request.item_id),
                existing_rel_path: request.existing_rel_path,
                existing_is_dir: request.existing_is_dir,
                delete_sources: request.delete_sources,
                sources: request.sources,
                fields,
            },
            image,
        )
    }

    pub fn update(
        &self,
        lib: &Library,
        rel: &str,
        patch: UpdateAssetInput,
        cover_id: Option<String>,
        image: ImageLoader,
    ) -> Result<()> {
        let cover = if let Some(id) = cover_id {
            ensure!(
                patch.cover_path.is_none() && !patch.clear_cover,
                "封面选择冲突"
            );
            let current = lib.get_asset_detail(rel)?.asset;
            ensure!(
                item_id(patch.url.as_deref().unwrap_or(&current.url))? == id,
                "封面与商品链接不匹配"
            );
            let product = self.cached(&id)?;
            Some(
                image(product.cover().context("Booth 商品缺少首图")?, &lib.root)
                    .context("Booth 封面下载失败")?,
            )
        } else {
            None
        };
        self.apply_update(lib, rel, patch, cover)
    }

    fn apply_update(
        &self,
        lib: &Library,
        rel: &str,
        mut patch: UpdateAssetInput,
        cover: Option<NamedTempFile>,
    ) -> Result<()> {
        if let Some(file) = &cover {
            patch.cover_path = Some(file.path().to_string_lossy().into_owned());
        }
        lib.update_asset(rel, patch)?;
        drop(cover);
        Ok(())
    }

    pub fn sync(
        &self,
        lib: &Library,
        rel: &str,
        load: impl FnOnce(&str) -> Result<Product>,
        image: ImageLoader,
    ) -> Result<SyncStatus> {
        let id = item_id(&lib.get_asset_detail(rel)?.asset.url)?;
        let product = self.get_or_fetch(&id, true, load)?;
        let latest = product.preview(lib, &id)?;
        let local = lib.get_asset_detail(rel)?.asset;
        ensure!(item_id(&local.url)? == id, "商品链接已变化，请刷新");
        let cover_file = latest
            .has_cover
            .then(|| image(product.cover().context("Booth 商品缺少首图")?, &lib.root))
            .transpose()
            .context("封面下载失败")?;
        let cover_same = match (&local.cover_path, &cover_file) {
            (_, None) => true,
            (None, Some(_)) => false,
            (Some(path), Some(new)) => {
                let old = Path::new(path);
                old.file_stem()
                    .is_some_and(|v| v.eq_ignore_ascii_case("_cover"))
                    && old.extension() == new.path().extension()
                    && std::fs::read(old)? == std::fs::read(new.path())?
            }
        };
        if cover_same
            && local.name == latest.name
            && local.url == latest.url
            && local.author == latest.author
            && local.published_at == latest.published_at
            && local.is_adult == latest.is_adult
            && local.tags == latest.tags
        {
            return Ok(SyncStatus::Unchanged);
        }
        let patch = UpdateAssetInput {
            name: (local.name != latest.name).then_some(latest.name),
            url: (local.url != latest.url).then_some(latest.url),
            author: (local.author != latest.author).then_some(latest.author),
            published_at: (local.published_at != latest.published_at)
                .then_some(latest.published_at),
            is_adult: (local.is_adult != latest.is_adult).then_some(latest.is_adult),
            tags: (local.tags != latest.tags).then_some(latest.tags),
            ..Default::default()
        };
        self.apply_update(lib, rel, patch, if cover_same { None } else { cover_file })?;
        Ok(SyncStatus::Updated)
    }

    // Manual and automatic creation share the same trusted image source and validation.
    pub fn create(
        &self,
        lib: &mut Library,
        mut input: CreateAssetInput,
        image: ImageLoader,
    ) -> Result<CreateResult> {
        let mut temp = None;
        if input.fields.cover_path.is_none() && !input.fields.clear_cover {
            if let Some(id) = input.booth_item_id.take() {
                let product = self.cached(&id)?;
                let src = product.cover().context("Booth 商品缺少首图")?;
                let file = image(src, &lib.root).context("Booth 封面下载失败")?;
                input.fields.cover_path = Some(file.path().to_string_lossy().into_owned());
                temp = Some(file);
            }
        }
        let mut recycle = Vec::new();
        if input.delete_sources {
            ensure!(input.existing_rel_path.is_none(), "纳管不允许删除源文件");
            for source in &input.sources {
                let path = Path::new(source);
                let info = path.symlink_metadata()?;
                ensure!(
                    path.is_absolute() && !crate::index_store::link(&info),
                    "只能回收普通外部来源"
                );
                let real = path.canonicalize()?;
                ensure!(
                    !real.starts_with(&lib.root) && !lib.root.starts_with(&real),
                    "不能回收库内来源或库的上级目录"
                );
                recycle.push((real, info.modified()?, info.len()));
            }
        }
        let rel_path = if let Some(existing) = input.existing_rel_path.take() {
            lib.adopt_existing(&existing, input)
                .context("纳管资源失败")?
        } else {
            lib.create_asset(input).context("创建资源失败")?
        };
        drop(temp);
        // Only after the index commit. Never fall back to permanent deletion.
        let mut source_delete_failures = Vec::new();
        for (path, modified, len) in recycle {
            let result = (|| -> Result<()> {
                let info = path.symlink_metadata()?;
                ensure!(
                    !crate::index_store::link(&info)
                        && path.canonicalize()? == path
                        && info.modified()? == modified
                        && info.len() == len,
                    "来源已变化，保留原件"
                );
                trash::delete(dunce::simplified(&path))?;
                Ok(())
            })();
            if let Err(err) = result {
                source_delete_failures
                    .push(format!("{}：{err}", dunce::simplified(&path).display()));
            }
        }
        Ok(CreateResult {
            rel_path,
            source_delete_failures,
        })
    }
}

impl Product {
    fn tag_names(&self) -> Vec<String> {
        let mut names = Vec::new();
        for tag in self.tags.as_array().into_iter().flatten() {
            let Some(name) = tag.get("name").unwrap_or(tag).as_str() else {
                continue;
            };
            let name = name.trim();
            if !name.is_empty() && !names.iter().any(|existing| existing == name) {
                names.push(name.to_owned());
            }
        }
        names
    }

    pub(crate) fn cover(&self) -> Option<&str> {
        self.images
            .as_ref()?
            .first()?
            .original
            .as_deref()
            .filter(|s| !s.trim().is_empty())
    }

    pub fn preview(&self, lib: &Library, id: &str) -> Result<BoothPreview> {
        let booth_category = self
            .category
            .as_ref()
            .and_then(|c| c.name.clone())
            .unwrap_or_default();
        let suggested_category = category_name(&booth_category)?;
        let existing_category = lib
            .index
            .tree
            .categories
            .keys()
            .find(|name| {
                name.to_lowercase() == suggested_category.to_lowercase()
                    && lib
                        .path(name)
                        .is_ok_and(|path| !path.join(crate::metadata::MARKER).exists())
            })
            .cloned();
        Ok(BoothPreview {
            item_id: id.into(),
            name: self.name.clone(),
            author: self
                .shop
                .as_ref()
                .and_then(|s| s.name.clone())
                .unwrap_or_default(),
            url: self
                .url
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .unwrap_or_else(|| format!("https://booth.pm/zh-cn/items/{id}")),
            published_at: self.published_at.clone().unwrap_or_default(),
            is_adult: self.is_adult.unwrap_or_default(),
            tags: self.tag_names(),
            booth_category,
            suggested_category,
            existing_category,
            has_cover: self.cover().is_some(),
        })
    }
}

fn client() -> Result<Client> {
    Client::builder()
        .user_agent(concat!("AssetManager/", env!("CARGO_PKG_VERSION"), " (Windows)"))
        .timeout(Duration::from_secs(15))
        .https_only(true)
        .build()
        .context("无法初始化网络客户端，请检查系统代理")
}

pub fn fetch(id: &str) -> Result<Product> {
    let url = format!("https://booth.pm/en/items/{id}.json");
    response(client()?.get(url).header("Cookie", "adult=confirmed"))
        .context("获取 Booth 商品失败")?
        .json::<Product>()
        .context("无法解析 Booth 商品数据，请检查链接及商品公开状态")
}

#[derive(Debug)]
pub struct HttpStatus(pub u16);
impl std::fmt::Display for HttpStatus {
    fn fmt(&self,f:&mut std::fmt::Formatter<'_>)->std::fmt::Result {
        match self.0 {
            429 => write!(f,"BOOTH 请求过于频繁，稍后重试（HTTP 429）"),
            code => write!(f,"BOOTH 服务暂时不可用（HTTP {code}）"),
        }
    }
}
impl std::error::Error for HttpStatus {}

fn response(request: reqwest::blocking::RequestBuilder) -> Result<Response> {
    let response = request
        .send()
        .context("网络连接失败，请检查系统代理、网络或超时设置")?;
    match response.status().as_u16() {
        200..=299 => Ok(response),
        403 => bail!("HTTP 403，Booth 拒绝访问，请检查商品公开状态或代理"),
        404 => bail!("HTTP 404，商品或图片不存在，请核对链接"),
        code @ (429 | 500..=599) => Err(HttpStatus(code).into()),
        code => bail!("Booth 请求失败，HTTP {code}"),
    }
}

type ImageLoader = fn(&str, &Path) -> Result<NamedTempFile>;

pub fn download(src: &str, root: &Path) -> Result<NamedTempFile> {
    let url = Url::parse(src).context("封面地址无效")?;
    ensure!(url.scheme() == "https", "封面地址须为 HTTPS");
    save_image(response(client()?.get(url))?, root)
}

pub fn save_image(mut data: impl Read, root: &Path) -> Result<NamedTempFile> {
    // Verify the original image before publishing, including responses that return HTML with HTTP 200.
    let mut head = [0; 12];
    data.read_exact(&mut head).context("封面数据不完整")?;
    let ext = if head.starts_with(b"\xff\xd8\xff") {
        ".jpg"
    } else if head.starts_with(b"\x89PNG\r\n\x1a\n") {
        ".png"
    } else if head.starts_with(b"RIFF") && &head[8..] == b"WEBP" {
        ".webp"
    } else if head.starts_with(b"GIF8") {
        ".gif"
    } else if head.starts_with(b"BM") {
        ".bmp"
    } else {
        bail!("未收到可用的原图，可能返回了登录页或不支持的图片格式")
    };
    let mut temp = tempfile::Builder::new().suffix(ext).tempfile_in(root)?;
    temp.write_all(&head)?;
    std::io::copy(&mut data, &mut temp).context("封面传输中断")?;
    temp.flush()?;
    Ok(temp)
}
