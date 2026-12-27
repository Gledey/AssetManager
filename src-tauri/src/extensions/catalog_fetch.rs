use reqwest::{blocking::Client, redirect::Policy};
use sha2::{Digest, Sha256};
use std::{io::Read, time::Duration};
use url::Url;

fn client() -> Result<Client, String> {
    use std::sync::Mutex;
    use std::time::Instant;
    static CACHE: Mutex<Option<(Instant, Client)>> = Mutex::new(None);
    let mut cache = CACHE.lock().map_err(|_| "目录客户端不可用")?;
    if let Some((when, http)) = cache.as_ref() {
        if when.elapsed() < Duration::from_secs(300) {
            return Ok(http.clone());
        }
    }
    let http = Client::builder()
        .redirect(Policy::none())
        .user_agent(concat!("AssetManager/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(45))
        .build()
        .map_err(|_| "无法初始化网络，请检查系统代理")?;
    *cache = Some((Instant::now(), http.clone()));
    Ok(http)
}

fn valid_digest(hex: &str) -> bool {
    hex.len() == Sha256::output_size() * 2 && hex.bytes().all(|c| c.is_ascii_hexdigit())
}

fn valid_part_hash(hex: &str) -> bool {
    valid_digest(hex) && !hex.bytes().any(|c| c.is_ascii_uppercase())
}

fn address(value: &str) -> Option<Url> {
    let url = Url::parse(value).ok()?;
    let local = match url.host()? {
        url::Host::Domain(name) => {
            let name = name.trim_end_matches('.');
            name == "localhost" || name.ends_with(".localhost")
        }
        url::Host::Ipv4(ip) => {
            ip.is_loopback() || ip.is_link_local() || ip.is_unspecified() || ip.is_private()
        }
        url::Host::Ipv6(ip) => {
            ip.is_loopback()
                || ip.is_unspecified()
                || ip.is_unique_local()
                || ip.is_unicast_link_local()
                || ip.to_ipv4_mapped().is_some()
        }
    };
    if local {
        return None;
    }
    let name = url.path_segments()?.next_back()?;
    let hash = name.strip_suffix(".json")?;
    let valid = hash == "manifest" || valid_part_hash(hash);
    (valid
        && url.scheme() == "https"
        && url.host().is_some()
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none())
    .then_some(url)
}

#[cfg(windows)]
mod vault {
    use windows_sys::Win32::Security::Credentials::*;
    pub fn read(key: &str) -> Result<Option<String>, String> {
        let name: Vec<_> = key.encode_utf16().chain([0]).collect();
        let mut ptr = std::ptr::null_mut();
        // Windows owns the returned buffer until CredFree. Copy before releasing it.
        unsafe {
            if CredReadW(name.as_ptr(), CRED_TYPE_GENERIC, 0, &mut ptr) == 0 {
                return if std::io::Error::last_os_error().raw_os_error() == Some(1168) {
                    Ok(None)
                } else {
                    Err("无法读取系统凭据".into())
                };
            }
            let n = (*ptr).CredentialBlobSize as usize;
            let data = if n == 0 {
                Vec::new()
            } else {
                std::slice::from_raw_parts((*ptr).CredentialBlob, n).to_vec()
            };
            CredFree(ptr.cast());
            String::from_utf8(data)
                .map(Some)
                .map_err(|_| "无效的目录凭据".into())
        }
    }
    pub fn save(key: &str, token: String) -> Result<(), String> {
        let mut name: Vec<_> = key.encode_utf16().chain([0]).collect();
        let mut data = token.into_bytes();
        let ok = if data.is_empty() {
            unsafe {
                CredDeleteW(name.as_ptr(), CRED_TYPE_GENERIC, 0) != 0
                    || std::io::Error::last_os_error().raw_os_error() == Some(1168)
            }
        } else {
            let credential = CREDENTIALW {
                Type: CRED_TYPE_GENERIC,
                TargetName: name.as_mut_ptr(),
                Persist: CRED_PERSIST_LOCAL_MACHINE,
                CredentialBlobSize: data.len() as u32,
                CredentialBlob: data.as_mut_ptr(),
                ..Default::default()
            };
            unsafe { CredWriteW(&credential, 0) != 0 }
        };
        ok.then_some(()).ok_or_else(|| "无法修改系统凭据".into())
    }
}
#[cfg(not(windows))]
mod vault {
    pub fn read(_: &str) -> Result<Option<String>, String> {
        Ok(None)
    }
    pub fn save(_: &str, _: String) -> Result<(), String> {
        Err("保存 Token 需要 Windows 凭据管理器".into())
    }
}
fn scope(url: &Url) -> String {
    format!("AssetManager:catalog:{}", url.join("./").unwrap())
}
#[tauri::command(async)]
pub fn catalog_has_token(url: String) -> Result<bool, String> {
    Ok(vault::read(&scope(&address(&url).ok_or("无效的目录地址")?))?.is_some())
}
#[tauri::command(async)]
pub fn save_catalog_token(url: String, token: String) -> Result<(), String> {
    vault::save(&scope(&address(&url).ok_or("无效的目录地址")?), token)
}
#[tauri::command]
pub async fn resolve_catalog_ids(
    url: String,
    ids: Vec<String>,
) -> Result<serde_json::Value, String> {
    if ids.is_empty()
        || ids.len() > 250
        || ids.iter().any(|id| {
            !(5..=9).contains(&id.len())
                || id.starts_with('0')
                || !id.bytes().all(|b| b.is_ascii_digit())
        })
    {
        return Err("请提供有效的商品编号".into());
    }
    resolve(url, "resolve", serde_json::json!(ids)).await
}

#[cfg(feature = "name-search")]
#[tauri::command]
pub async fn search_catalog_names(
    url: String,
    names: Vec<String>,
) -> Result<serde_json::Value, String> {
    if names.is_empty()
        || names.len() > 16
        || names.iter().any(|n| {
            !(2..=96).contains(&n.chars().count())
                || !n.chars().any(char::is_alphabetic)
                || n.chars()
                    .any(|c| !c.is_alphanumeric() && !matches!(c, ' ' | '-' | '_'))
        })
    {
        return Err("请提供有效的商品关键词".into());
    }
    resolve(url, "search", serde_json::json!({"names":names})).await
}

async fn resolve(
    url: String,
    capability: &'static str,
    body: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let manifest = address(&url).ok_or("无效目录")?;
    if !manifest.path().ends_with("/manifest.json") {
        return Err("该目录未启用编号核验".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let token = vault::read(&scope(&manifest))?.ok_or("请先在设置中同步商品数据库")?;
        let client = client()?;
        // Resolve only against the exact manifest directory. No arbitrary URL from JSON.
        let response = client
            .get(manifest.clone())
            .bearer_auth(&token)
            .header("Accept", "application/vnd.assetmanager.catalog.v2+json")
            .send()
            .and_then(|r| r.error_for_status())
            .map_err(|_| "无法确认核验能力")?;
        let data: serde_json::Value =
            serde_json::from_reader(response.take(4 * 1024 * 1024)).map_err(|_| "清单无效")?;
        if data["capabilities"][capability].as_str() != Some("resolve") {
            return Err("目录不支持该查询".into());
        }
        let response = client
            .post(manifest.join("resolve").unwrap())
            .bearer_auth(token)
            .json(&body)
            .send()
            .map_err(|_| "目录查询服务不可用")?;
        if !response.status().is_success() {
            return Err(format!("目录查询失败 {}", response.status()));
        }
        serde_json::from_reader(response.take(1024 * 1024)).map_err(|_| "无效核验结果".into())
    })
    .await
    .map_err(|_| "核验任务失败")?
}

#[tauri::command]
pub async fn fetch_catalog_part(
    validator: Option<String>,
    url: String,
    token: Option<String>,
) -> Result<tauri::ipc::Response, String> {
    let address = address(&url).ok_or("无效的 HTTPS 目录地址")?;
    tauri::async_runtime::spawn_blocking(move || {
        let client = client()?;
        let token = match token {
            Some(value) => Some(value),
            None => vault::read(&scope(&address))?,
        };
        let manifest = address.path().ends_with("/manifest.json");
        let mut request = client.get(address).header("Cache-Control", "no-cache");
        let conditional = manifest && validator.is_some();
        if manifest {
            if let Some(tag) = validator {
                if !valid_digest(&tag) {
                    return Err("目录摘要无效".into());
                }
                request = request.header("If-None-Match", format!(r#""{tag}""#));
            }
            request = request.header("Accept", "application/vnd.assetmanager.catalog.v2+json");
        } else {
            request = request.header("Accept-Encoding", "gzip");
        }
        if let Some(value) = token {
            request = request.bearer_auth(value);
        }
        let response = request.send().map_err(|error| {
            if error.is_timeout() {
                "商品目录连接超时，请检查网络并重试"
            } else {
                if error.is_connect() {
                    "连接失败，请检查服务器、TLS 证书或系统代理"
                } else {
                    "无法连接商品目录"
                }
            }
        })?;
        if conditional && response.status().as_u16() == 304 {
            return Ok(tauri::ipc::Response::new(Vec::<u8>::new()));
        }
        if matches!(response.status().as_u16(), 401 | 403) {
            return Err("目录拒绝访问，请在设置中检查 Token".into());
        }
        if !response.status().is_success() {
            return Err(format!("商品目录返回 {}", response.status()));
        }
        const MAX: u64 = 4 * 1024 * 1024;
        let mut data = Vec::new();
        let reader: Box<dyn Read> = match response
            .headers()
            .get("Content-Encoding")
            .and_then(|h| h.to_str().ok())
        {
            Some("gzip") => Box::new(flate2::read::GzDecoder::new(response)),
            Some("identity") | None => Box::new(response),
            _ => return Err("不支持的目录压缩格式".into()),
        };
        reader
            .take(MAX + 1)
            .read_to_end(&mut data)
            .map_err(|_| "目录读取失败")?;
        if data.is_empty() {
            return Err("空目录响应".into());
        }
        if data.len() as u64 > MAX {
            return Err("目录分片过大".into());
        }
        Ok(tauri::ipc::Response::new(data))
    })
    .await
    .map_err(|_| "目录下载任务失败")?
}

#[test]
fn only_https_catalog_requests() {
    assert!(address("https://example.org/catalog/manifest.json").is_some());
    for url in [
        "http://example.org/manifest.json",
        "https://example.org/private",
        "https://localhost/manifest.json",
        "https://[::1]/manifest.json",
        "https://192.168.0.1/manifest.json",
        "https://example.org/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA.json",
        "https://user@example.org/manifest.json",
        "https://example.org/manifest.json?key=abc",
    ] {
        assert!(address(url).is_none());
    }
}
#[test]
fn scoped_to_catalog_directory() {
    let key = |x: &str| scope(&address(x).unwrap());
    let m = key("https://example.org/a/manifest.json");
    assert_eq!(
        m,
        key(&format!("https://example.org/a/{}.json", "a".repeat(64)))
    );
    assert_ne!(m, key("https://example.org/b/manifest.json"));
    assert_ne!(m, key("https://elsewhere.org/a/manifest.json"));
}

#[cfg(windows)]
#[test]
#[ignore = "requires a configured Windows catalog credential and a live HTTPS endpoint"]
fn authenticated_catalog_smoke_test() {
    let url = std::env::var("ASSET_CATALOG_TEST_URL").expect("set ASSET_CATALOG_TEST_URL");
    assert!(catalog_has_token(url.clone()).unwrap());
    tauri::async_runtime::block_on(fetch_catalog_part(None, url, None))
        .map(|_| ())
        .unwrap();
}

#[cfg(feature = "booth-adopt")]
pub(super) mod details {
    use super::*;
    use crate::extensions::Descriptor;

    fn detail_digest(data: &[u8]) -> String {
        use std::fmt::Write;
        let mut digest = String::from("sha256:");
        for byte in Sha256::digest(data) {
            write!(&mut digest, "{byte:02x}").unwrap();
        }
        digest
    }

    fn decode_detail(
        id: &str,
        desc: &Descriptor,
        data: &[u8],
        now: u64,
    ) -> Option<crate::booth::Product> {
        if data.len() != desc.size || detail_digest(data) != desc.digest {
            return None;
        }
        decode_payload(id, data, now)
    }
    fn decode_payload(id: &str, data: &[u8], now: u64) -> Option<crate::booth::Product> {
        if data.len() > 131072 {
            return None;
        }
        let raw: serde_json::Value = serde_json::from_slice(data).ok()?;
        if raw["id"].as_str()? != id
            || now.checked_sub(raw["fetched"].as_u64()?)? > 86400
            || !raw["is_adult"].is_boolean()
            || !raw["tags"].is_array()
            || !raw["images"].is_array()
            || raw["name"].as_str()?.trim().is_empty()
            || raw["shop"]["name"].as_str()?.trim().is_empty()
        {
            return None;
        }
        if let Some(url) = raw["url"].as_str() {
            if crate::booth::item_id(url).ok()? != id {
                return None;
            }
        }
        let product: crate::booth::Product = serde_json::from_value(raw).ok()?;
        if let Some(src) = product.cover() {
            let url = Url::parse(src).ok()?;
            if url.scheme() != "https"
                || url.host_str() != Some("booth.pximg.net")
                || !url.username().is_empty()
                || url.password().is_some()
                || url.port().is_some()
            {
                return None;
            }
        }
        Some(product)
    }

    pub struct Demand {
        endpoint: Url,
        token: String,
        http: Client,
    }
    impl Demand {
        pub fn connect(source: &str) -> Option<Self> {
            let manifest = address(source)?;
            if !manifest.path().ends_with("/manifest.json") {
                return None;
            }
            let token = vault::read(&scope(&manifest)).ok()??;
            let http = client().ok()?;
            let res = http
                .get(manifest.clone())
                .bearer_auth(&token)
                .header("Accept", "application/vnd.assetmanager.catalog.v2+json")
                .timeout(Duration::from_secs(8))
                .send()
                .ok()?;
            if !res.status().is_success() {
                return None;
            }
            let json: serde_json::Value =
                serde_json::from_reader(res.take(4 * 1024 * 1024)).ok()?;
            if json["version"] != 2 || json["capabilities"]["detail"] != "resolve" {
                return None;
            }
            Some(Self {
                http,
                token,
                endpoint: manifest.join("resolve").ok()?,
            })
        }
        pub fn get(&self, id: &str) -> Option<crate::booth::Product> {
            if !(5..=9).contains(&id.len()) || !id.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            let res = self
                .http
                .post(self.endpoint.clone())
                .bearer_auth(&self.token)
                .json(&serde_json::json!({"detail":id}))
                .timeout(Duration::from_secs(9))
                .send()
                .ok()?;
            if !res.status().is_success() {
                return None;
            }
            let mut data = Vec::new();
            res.take(131073).read_to_end(&mut data).ok()?;
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .ok()?
                .as_secs();
            decode_payload(id, &data, now)
        }
    }

    // Only reuse credentials scoped to the selected manifest directory.
    // Never forward the token to an image host or follow a redirect.
    pub fn detail(source: &str, id: &str, desc: &Descriptor) -> Option<crate::booth::Product> {
        let hash = desc.digest.strip_prefix("sha256:")?;
        if !valid_part_hash(hash) || !(1..=131072).contains(&desc.size) {
            return None;
        }
        let manifest = address(source)?;
        if !manifest.path().ends_with("/manifest.json") {
            return None;
        }
        let url = manifest.join(&format!("{hash}.json")).ok()?;
        let token = vault::read(&scope(&manifest)).ok()??;
        let client = client().ok()?;
        let response = client
            .get(url)
            .timeout(Duration::from_secs(8))
            .bearer_auth(token)
            .send()
            .ok()?
            .error_for_status()
            .ok()?;
        let mut data = Vec::new();
        response
            .take(desc.size as u64 + 1)
            .read_to_end(&mut data)
            .ok()?;
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .ok()?
            .as_secs();
        decode_detail(id, desc, &data, now)
    }

    #[test]
    fn verify_on_demand_details() {
        let data=br#"{"id":"123456","fetched":123,"name":"coat","shop":{"name":"shop"},"tags":["VR"],"images":[{"original":"https://booth.pximg.net/1.jpg"}],"is_adult":false}"#;
        let desc = Descriptor {
            size: data.len(),
            digest: detail_digest(data),
        };
        assert!(decode_detail("123456", &desc, data, 125).is_some());
        assert!(decode_detail("123456", &desc, data, 86524).is_none());
        assert!(decode_detail("123457", &desc, data, 125).is_none());
        let mut bad = *data;
        bad[9] = b'9';
        assert!(decode_detail("123456", &desc, &bad, 125).is_none());
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "requires a deployed catalog, an indexed ID and a Windows credential"]
    fn live_layer_and_demand() {
        let source = std::env::var("ASSET_CATALOG_TEST_URL").unwrap();
        let id = std::env::var("BOOTH_TEST_ID").unwrap();
        let manifest = address(&source).unwrap();
        let token = vault::read(&scope(&manifest)).unwrap().unwrap();
        let raw = client()
            .unwrap()
            .get(manifest.clone())
            .bearer_auth(token)
            .header("Accept", "application/vnd.assetmanager.catalog.v2+json")
            .send()
            .unwrap()
            .error_for_status()
            .unwrap()
            .bytes()
            .unwrap();
        let tag = detail_digest(&raw)[7..].to_owned();
        let data: serde_json::Value = serde_json::from_slice(&raw).unwrap();
        let hash = &data["layers"][0]["digest"].as_str().unwrap()[7..];
        let layer = manifest.join(&format!("{hash}.json")).unwrap();
        tauri::async_runtime::block_on(fetch_catalog_part(None, layer.to_string(), None)).unwrap();
        tauri::async_runtime::block_on(fetch_catalog_part(Some(tag), source.clone(), None))
            .unwrap();
        assert!(Demand::connect(&source).unwrap().get(&id).is_some());
    }
}
