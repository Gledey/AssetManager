use reqwest::{blocking::Client, redirect::Policy};
use std::{io::Read, time::Duration};
use url::Url;

fn address(value: &str) -> Option<Url> {
    let url = Url::parse(value).ok()?;
    let name = url.path_segments()?.next_back()?;
    let hash = name.strip_suffix(".json")?;
    let valid =
        hash == "manifest" || (hash.len() == 64 && hash.bytes().all(|c| c.is_ascii_hexdigit()));
    (valid
        && url.scheme() == "https"
        && url.host().is_some()
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none())
    .then_some(url)
}

#[tauri::command]
pub async fn fetch_catalog_part(url: String) -> Result<tauri::ipc::Response, String> {
    let address = address(&url).ok_or("无效的 HTTPS 目录地址")?;
    tauri::async_runtime::spawn_blocking(move || {
        let response = Client::builder()
            .redirect(Policy::none())
            .timeout(Duration::from_secs(15))
            .build()
            .and_then(|client| {
                client
                    .get(address)
                    .header("Cache-Control", "no-cache")
                    .send()
            })
            .map_err(|_| "无法连接商品目录")?;
        if !response.status().is_success() {
            return Err(format!("商品目录返回 {}", response.status()));
        }
        const MAX: u64 = 4 * 1024 * 1024;
        let mut data = Vec::new();
        response
            .take(MAX + 1)
            .read_to_end(&mut data)
            .map_err(|_| "目录读取失败")?;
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
        "https://user@example.org/manifest.json",
        "https://example.org/manifest.json?key=abc",
    ] {
        assert!(address(url).is_none());
    }
}
