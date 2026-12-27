use super::{adoption, scan::scan_policy, tasks, Descriptor};
use crate::{booth, run, Reply, Store};
use anyhow::ensure;
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
};
use tauri::{AppHandle, Manager, State};

#[cfg(feature = "booth-catalog")]
fn detail_provider(
    source: String,
    details: HashMap<String, Descriptor>,
    demand: bool,
) -> impl FnMut(&str) -> Option<booth::Product> {
    use super::catalog_fetch::details::{detail, Demand};
    let service = std::cell::OnceCell::new();
    move |id| {
        details
            .get(id)
            .and_then(|d| detail(&source, id, d))
            .or_else(|| {
                if !demand {
                    return None;
                }
                service
                    .get_or_init(|| Demand::connect(&source))
                    .as_ref()?
                    .get(id)
            })
    }
}

#[cfg(not(feature = "booth-catalog"))]
fn detail_provider(
    _: String,
    _: HashMap<String, Descriptor>,
    _: bool,
) -> impl FnMut(&str) -> Option<booth::Product> {
    |_| None
}

#[derive(Default)]
pub(crate) struct BatchControl {
    running: Mutex<()>,
    stop: AtomicBool,
}

#[tauri::command]
pub(crate) fn stop_adoption(control: State<'_, BatchControl>) {
    control.stop.store(true, Ordering::Release);
}

#[tauri::command]
pub(crate) async fn list_tasks(app: AppHandle, root: String) -> Reply<Vec<serde_json::Value>> {
    tauri::async_runtime::spawn_blocking(move || {
        run(app.state(), |s| {
            ensure!(s.library()?.index.library_root == root, "资源库已切换");
            tasks::list(s, &root)
        })
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub(crate) async fn undo_task(app: AppHandle, root: String, id: String) -> Reply<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let control = app.state::<BatchControl>();
        let _guard = control
            .running
            .try_lock()
            .map_err(|_| "已有批量任务正在运行".to_owned())?;
        run(app.state(), |s| {
            let mut lib = s.library()?;
            ensure!(lib.index.library_root == root, "资源库已切换");
            tasks::Task::undo(s, &mut lib, &id)
        })
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub(crate) async fn adopt_products(
    demand: Option<bool>,
    resume: Option<String>,
    app: AppHandle,
    root: String,
    rows: Vec<adoption::Row>,
    source: String,
    details: HashMap<String, Descriptor>,
    progress: tauri::ipc::Channel<(usize, usize, String)>,
) -> Reply<adoption::Outcome> {
    tauri::async_runtime::spawn_blocking(move || {
        let control = app.state::<BatchControl>();
        let _running = control
            .running
            .try_lock()
            .map_err(|_| "已有批量任务正在运行".to_owned())?;
        control.stop.store(false, Ordering::Release);
        let (mut lib, scan, mut job) = run(app.state(), |s| {
            let mut lib = s.library()?;
            ensure!(lib.index.library_root == root, "资源库已切换，请刷新");
            let scan = lib.scan_with(scan_policy(false))?;
            Ok((lib, scan, tasks::Task::start(s, &root, rows, resume)?))
        })?;
        let lib_root = lib.root.clone();
        let mut lookup = detail_provider(source, details, demand.unwrap_or(false));
        let outcome = adoption::apply(
            &mut lib,
            &root,
            job.pending(),
            |id| match lookup(id) {
                Some(product) => Ok(product),
                None => adoption::request(|| booth::fetch(id)),
            },
            |url, dir| adoption::request(|| booth::download(url, dir)),
            |index, total, id| {
                if index > 0 {
                    std::thread::sleep(std::time::Duration::from_millis(650));
                }
                if control.stop.load(Ordering::Acquire) {
                    return false;
                }
                let _ = progress.send((index + 1, total, id.to_owned()));
                true
            },
            |_, row, fields| {
                let state = app.state::<Mutex<Store>>();
                let store = state
                    .lock()
                    .map_err(|_| anyhow::anyhow!("资源库状态异常"))?;
                let mut current = store.library()?;
                ensure!(current.root == lib_root, "资源库已切换");
                job.commit(&mut current, row, fields)
            },
            scan,
        )
        .map_err(|e| format!("{e:#}"))?;
        job.finish(&outcome).map_err(|e| format!("{e:#}"))?;
        Ok(outcome)
    })
    .await
    .map_err(|e| format!("批量纳管中断，请刷新后检查：{e}"))?
}

#[cfg(all(test, not(feature = "booth-catalog")))]
#[test]
fn no_catalog_accepts_empty_and_legacy_details_but_skips_lookup() {
    let mut empty = detail_provider(String::new(), HashMap::new(), false);
    assert!(empty("12345").is_none());

    let data = serde_json::from_str(r#"{"12345":{"digest":"unused","size":12}}"#).unwrap();
    let mut lookup = detail_provider("https://example.org/manifest.json".into(), data, true);
    assert!(lookup("12345").is_none());
}
