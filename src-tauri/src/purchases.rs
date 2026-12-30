//! Separate, temporary BOOTH login window. No session material crosses into the main window.
use crate::{
    host::{with_store, Reply},
    index_store::{atomic_write, display, link},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::HashSet, fs, io::Read, path::Path, sync::mpsc, time::Duration};
use tauri::{
    webview::NewWindowResponse, AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};
use url::Url;

const LABEL: &str = "booth-login";
const LIBRARY: &str = "https://accounts.booth.pm/library";
const MAX_BYTES: u64 = 32 * 1024 * 1024;
const SELECT: &str = include_str!("download_library.js");

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Product {
    id: String,
    title: String,
    shop: String,
}
impl Product {
    fn valid(&self) -> bool {
        !self.id.is_empty()
            && !self.id.starts_with('0')
            && self.id.len() <= 16
            && self.id.bytes().all(|c| c.is_ascii_digit())
            && !self.title.trim().is_empty()
            && [&self.title, &self.shop]
                .iter()
                .all(|s| s.chars().count() <= 300 && !s.chars().any(char::is_control))
    }
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Snapshot {
    schema: u8,
    saved: i64,
    missing: u32,
    items: Vec<Product>,
}

impl Snapshot {
    fn valid(&self) -> bool {
        let mut seen = HashSet::new();
        self.schema == 1
            && !self.items.is_empty()
            && self.items.len() <= 100000
            && self.items.iter().all(|p| p.valid() && seen.insert(&p.id))
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Open,
    Visit { page: u32 },
    Read,
    Hide,
    Close,
    Load,
    Save { items: Vec<Product>, missing: u32 },
    Clear,
}

fn allowed(u: &Url) -> bool {
    u.scheme() == "https"
        && u.port().is_none()
        && u.username().is_empty()
        && u.password().is_none()
        && matches!(
            u.host_str(),
            Some(
                "booth.pm"
                    | "accounts.booth.pm"
                    | "accounts.pixiv.net"
                    | "www.pixiv.net"
                    | "pixiv.net"
                    | "oauth.secure.pixiv.net"
            )
        )
}
fn library(u: &Url) -> bool {
    allowed(u)
        && u.host_str() == Some("accounts.booth.pm")
        && matches!(u.path(), "/library" | "/library/")
        && u.query().is_none_or(|q| {
            q.strip_prefix("page=").is_some_and(|n| {
                n.len() <= 5
                    && !n.starts_with('0')
                    && !n.is_empty()
                    && n.bytes().all(|b| b.is_ascii_digit())
            })
        })
}

pub fn close(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(LABEL) {
        let _ = w.destroy();
    }
}
fn open(app: &AppHandle) -> Reply<Value> {
    if let Some(w) = app.get_webview_window(LABEL) {
        w.show()
            .and_then(|_| w.set_focus())
            .map_err(|_| "无法显示 BOOTH 登录窗口")?;
    } else {
        WebviewWindowBuilder::new(app, LABEL, WebviewUrl::External(LIBRARY.parse().unwrap()))
            .title("BOOTH · 登录后返回下载商品库")
            .inner_size(980., 760.)
            .incognito(true)
            .disable_drag_drop_handler()
            .on_navigation(allowed)
            .on_new_window(|_, _| NewWindowResponse::Deny)
            .on_download(|_, _| false)
            .build()
            .map_err(|_| "无法创建 BOOTH 登录窗口，请检查 WebView2")?;
    }
    Ok(json!({"state":"opened"}))
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "state", rename_all = "lowercase", deny_unknown_fields)]
enum Page {
    Waiting,
    Login,
    Blocked,
    Unsupported,
    Page {
        page: u32,
        more: bool,
        missing: u32,
        items: Vec<Product>,
    },
}
fn read(w: &WebviewWindow) -> Reply<Value> {
    if !w.url().is_ok_and(|u| library(&u)) {
        return Ok(json!({"state":"login"}));
    }
    let (tx, rx) = mpsc::sync_channel(1);
    w.eval_with_callback(SELECT, move |raw| {
        let _ = tx.try_send(raw);
    })
    .map_err(|_| "读取页面失败")?;
    let raw = rx
        .recv_timeout(Duration::from_secs(6))
        .map_err(|_| "读取已购页面超时")?;
    if raw.len() > 1024 * 1024 || !w.url().is_ok_and(|u| library(&u)) {
        return Err("页面已切换或数据过大".into());
    }
    let data: Page = serde_json::from_str(&raw).map_err(|_| "无法解析已购页面")?;
    if let Page::Page { items, page, .. } = &data {
        if items.is_empty()
            || items.len() > 200
            || !(1..=10000).contains(page)
            || !items.iter().all(Product::valid)
        {
            return Err("已购数据校验失败".into());
        }
    }
    Ok(json!(data))
}

fn cache(dir: &Path, request: Request) -> Reply<Value> {
    let file = dir.join("purchases.json");
    let present = match file.symlink_metadata() {
        Ok(m) if m.is_file() && !link(&m) => true,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => false,
        _ => return Err("已购缓存路径无效".into()),
    };
    let path = display(&file);
    match request {
        Request::Load => {
            if !present {
                return Ok(json!({"path":path,"snapshot":null}));
            }
            let mut data = vec![];
            fs::File::open(&file)
                .and_then(|f| f.take(MAX_BYTES + 1).read_to_end(&mut data))
                .map_err(|_| "无法读取已购缓存")?;
            if data.len() as u64 > MAX_BYTES {
                return Err("已购缓存过大".into());
            }
            let snapshot: Snapshot =
                serde_json::from_slice(&data).map_err(|_| "已购缓存格式错误")?;
            if !snapshot.valid() {
                return Err("已购缓存内容无效".into());
            }
            Ok(json!({"path":path,"snapshot":snapshot}))
        }
        Request::Save { items, missing } => {
            let snap = Snapshot {
                schema: 1,
                saved: chrono::Utc::now().timestamp_millis(),
                items,
                missing,
            };
            if !snap.valid() {
                return Err("拒绝覆盖已购缓存，请重试".into());
            }
            let data = serde_json::to_vec(&snap).map_err(|_| "缓存编码失败")?;
            if data.len() as u64 > MAX_BYTES {
                return Err("已购数据过大".into());
            }
            fs::create_dir_all(dir)
                .and_then(|_| fs::metadata(dir))
                .map_err(|_| "无法创建缓存目录")?;
            atomic_write(&file, &data).map_err(|_| "已购缓存保存失败")?;
            Ok(json!({"saved":snap.saved,"path":path}))
        }
        Request::Clear => {
            if present {
                fs::remove_file(&file).map_err(|_| "无法清除已购缓存")?
            }
            Ok(Value::Null)
        }
        _ => Err("无效操作".into()),
    }
}

#[tauri::command]
pub async fn booth_library(
    window: WebviewWindow,
    app: AppHandle,
    request: Request,
) -> Reply<Value> {
    if window.label() != "main" {
        return Err("仅允许主窗口操作".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        match request {
            Request::Open => return open(&app),
            Request::Close => {
                close(&app);
                return Ok(Value::Null);
            }
            Request::Load | Request::Save { .. } | Request::Clear => {
                let dir = with_store(&app, |s| s.scoped_data_dir("booth-library"))?;
                return cache(&dir, request);
            }
            _ => {}
        }
        let w = app
            .get_webview_window(LABEL)
            .ok_or("BOOTH 窗口已关闭，请重新登录")?;
        match request {
            Request::Read => read(&w),
            Request::Visit { page } if (1..=10000).contains(&page) => {
                if !w.url().is_ok_and(|u| library(&u)) {
                    return Err("登录已失效，请重新登录".into());
                }
                w.navigate(format!("{LIBRARY}?page={page}").parse().unwrap())
                    .map_err(|_| "无法加载下一页")?;
                Ok(Value::Null)
            }
            Request::Hide => {
                w.hide().map_err(|_| "无法隐藏登录窗口")?;
                Ok(Value::Null)
            }
            _ => Err("无效操作".into()),
        }
    })
    .await
    .map_err(|_| "BOOTH 窗口任务中断")?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn login_is_never_a_library_page() {
        for u in [
            "https://booth.pm/users/sign_in",
            "https://accounts.pixiv.net/login",
            "https://accounts.booth.pm/library?q=one",
        ] {
            let url = Url::parse(u).unwrap();
            assert!(allowed(&url));
            assert!(!library(&url));
        }
        for u in [
            "http://accounts.booth.pm/library",
            "https://accounts.booth.pm.evil.test/library",
            "https://booth.pm@evil.test/",
            "file:///a",
            "https://booth.pm:8443/",
        ] {
            assert!(!allowed(&Url::parse(u).unwrap()));
        }
        assert!(library(
            &Url::parse("https://accounts.booth.pm/library?page=2").unwrap()
        ));
    }
    #[test]
    fn bad_or_empty_results_do_not_replace_last_success() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path();
        let row = || Product {
            id: "123".into(),
            title: "Test".into(),
            shop: "Shop".into(),
        };
        assert!(cache(path, Request::Load).unwrap()["snapshot"].is_null());
        cache(
            path,
            Request::Save {
                items: vec![row()],
                missing: 0,
            },
        )
        .unwrap();
        for items in [vec![], vec![row(), row()]] {
            assert!(cache(path, Request::Save { items, missing: 0 }).is_err())
        }
        assert_eq!(
            cache(path, Request::Load).unwrap()["snapshot"]["items"][0]["id"],
            "123"
        );
        cache(path, Request::Clear).unwrap();
        assert!(cache(path, Request::Load).unwrap()["snapshot"].is_null());
    }
}
