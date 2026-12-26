#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod adoption;
mod archive_clues;
mod booth;
mod booth_clues;
mod catalog_fetch;
#[cfg(windows)]
mod folder_cover;
mod index_store;
mod library;
mod metadata;
mod scanner;
mod tasks;
#[cfg(test)]
mod tests;
mod version;

use anyhow::{ensure, Result};
use index_store::{Library, Store};
use metadata::{Asset, AssetDetail, CreateAssetInput, UpdateAssetInput};
use scanner::ScanResult;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State};

type Backend<'a> = State<'a, Mutex<Store>>;
type Reply<T> = Result<T, String>;

#[tauri::command]
async fn booth_clues(
    app: AppHandle,
    sources: Vec<String>,
    existing: Option<String>,
) -> Reply<booth_clues::Clues> {
    tauri::async_runtime::spawn_blocking(move || {
        let paths = match existing {
            Some(rel) => vec![run(app.state(), |s| s.library()?.pending(&rel))?],
            None => sources.into_iter().map(Into::into).collect(),
        };
        Ok(booth_clues::collect(paths))
    })
    .await
    .map_err(|e| e.to_string())?
}

fn run<T>(state: Backend<'_>, f: impl FnOnce(&Store) -> Result<T>) -> Reply<T> {
    let store = state.lock().map_err(|_| "资源库状态异常，请重启")?;
    f(&store).map_err(|e| format!("{e:#}"))
}

#[tauri::command(async)]
fn get_library_root(state: Backend<'_>) -> Reply<Option<String>> {
    run(state, Store::get_root)
}

#[tauri::command(async)]
fn set_library_root(state: Backend<'_>, path: String) -> Reply<()> {
    run(state, |s| s.set_root(&path))
}

fn allow_cover(app: &AppHandle, asset: &Asset) -> Result<()> {
    if let Some(path) = &asset.cover_path {
        app.asset_protocol_scope().allow_file(path)?
    }
    Ok(())
}

#[tauri::command(async)]
fn scan_library(state: Backend<'_>, app: AppHandle, regroup: Option<bool>) -> Reply<ScanResult> {
    run(state, |s| {
        let result = s.library()?.scan_with_regroup(regroup.unwrap_or(false))?;
        for asset in &result.assets {
            allow_cover(&app, asset)?
        }
        Ok(result)
    })
}

#[tauri::command(async)]
fn get_asset_detail(state: Backend<'_>, app: AppHandle, rel_path: String) -> Reply<AssetDetail> {
    run(state, |s| {
        let detail = s.library()?.get_asset_detail(&rel_path)?;
        allow_cover(&app, &detail.asset)?;
        Ok(detail)
    })
}

macro_rules! command {
    ($name:ident($($arg:ident: $ty:ty),*) -> $result:ty, |$lib:ident| $body:expr) => {
        #[tauri::command(async)]
        fn $name(state:Backend<'_>, $($arg:$ty),*)->Reply<$result>{
            run(state, |s|{
                let $lib:&mut Library=&mut s.library()?;
                $body
            })
        }
    };
}
command!(confirm_as_category(rel_path: String) -> (), |lib| lib
    .confirm_as_category(&rel_path));
command!(ignore_dirs(rel_paths: Vec<String>) -> (), |lib| lib
    .ignore_dirs(&rel_paths));
command!(clear_ignored() -> (), |lib| lib.clear_ignored());
command!(
    get_unregistered_items(rel_path: String) -> Vec<metadata::Entry>,
    |lib| lib.unregistered_items(&rel_path)
);
command!(
    create_category(parent_rel_path: String, name: String) -> String,
    |lib| lib.create_category(&parent_rel_path, &name)
);
command!(
    rename_category(rel_path: String, new_name: String) -> String,
    |lib| lib.rename_category(&rel_path, &new_name)
);
command!(delete_category(rel_path: String) -> (), |lib| lib
    .delete_category(&rel_path));

#[tauri::command]
async fn update_asset(
    app: AppHandle,
    rel_path: String,
    patch: UpdateAssetInput,
    booth_item_id: Option<String>,
) -> Reply<()> {
    tauri::async_runtime::spawn_blocking(move || {
        run(app.state(), |s| {
            app.state::<booth::Pending>().update(
                &s.library()?,
                &rel_path,
                patch,
                booth_item_id,
                booth::download,
            )
        })
    })
    .await
    .map_err(|e| format!("保存中断：{e}"))?
}

#[tauri::command]
async fn sync_booth_asset(app: AppHandle, rel_path: String) -> Reply<booth::SyncStatus> {
    tauri::async_runtime::spawn_blocking(move || {
        run(app.state(), |s| {
            app.state::<booth::Pending>().sync(
                &s.library()?,
                &rel_path,
                booth::fetch,
                booth::download,
            )
        })
    })
    .await
    .map_err(|e| format!("同步中断：{e}"))?
}
command!(
    move_asset(rel_path: String, target_category_rel_path: String) -> String,
    |lib| lib.move_asset(&rel_path, &target_category_rel_path)
);
command!(delete_asset(rel_path: String) -> (), |lib| lib
    .delete_asset(&rel_path));
command!(open_path(rel_path: String) -> (), |lib| lib
    .open_path(&rel_path));
command!(open_in_explorer(rel_path: String) -> (), |lib| {
    let path = lib.path(&rel_path)?;
    open::that(dunce::simplified(&path))?;
    Ok(())
});

#[tauri::command(async)]
fn open_url(url: String) -> Reply<()> {
    fn launch(input: &str) -> Result<()> {
        let url = url::Url::parse(input)?;
        ensure!(
            matches!(url.scheme(), "https" | "http") && url.host().is_some(),
            "仅支持 HTTP 或 HTTPS 链接"
        );
        open::that(url.as_str())?;
        Ok(())
    }
    launch(&url).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn detect_version(
    state: Backend<'_>,
    sources: Vec<String>,
    existing: Option<String>,
) -> Reply<String> {
    match existing {
        Some(rel) => run(state, |s| version::existing(&mut s.library()?, &rel)),
        None => Ok(version::detect(&sources)),
    }
}

#[tauri::command]
async fn fetch_booth_preview(
    app: AppHandle,
    url: String,
    fresh: Option<bool>,
) -> Reply<booth::BoothPreview> {
    tauri::async_runtime::spawn_blocking(move || {
        let id = booth::item_id(&url).map_err(|e| format!("{e:#}"))?;
        let product = app
            .state::<booth::Pending>()
            .get_or_fetch(&id, fresh.unwrap_or(false), booth::fetch)
            .map_err(|e| format!("{e:#}"))?;
        run(app.state(), |s| product.preview(&s.library()?, &id))
    })
    .await
    .map_err(|e| format!("商品预览中断：{e}"))?
}

#[tauri::command]
async fn import_booth(app: AppHandle, request: booth::Import) -> Reply<booth::CreateResult> {
    tauri::async_runtime::spawn_blocking(move || {
        run(app.state(), |s| {
            app.state::<booth::Pending>()
                .import(&mut s.library()?, request, booth::download)
        })
    })
    .await
    .map_err(|e| format!("导入任务中断：{e}"))?
}

#[tauri::command]
async fn create_asset(app: AppHandle, input: CreateAssetInput) -> Reply<booth::CreateResult> {
    tauri::async_runtime::spawn_blocking(move || {
        run(app.state(), |s| {
            app.state::<booth::Pending>()
                .create(&mut s.library()?, input, booth::download)
        })
    })
    .await
    .map_err(|e| format!("创建任务中断：{e}"))?
}

use std::sync::atomic::{AtomicBool, Ordering};
#[derive(Default)]
struct BatchControl {
    running: Mutex<()>,
    stop: AtomicBool,
}

#[tauri::command]
fn stop_adoption(control: State<'_, BatchControl>) {
    control.stop.store(true, Ordering::Release);
}

#[tauri::command]
async fn list_tasks(app: AppHandle, root: String) -> Reply<Vec<serde_json::Value>> {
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
async fn undo_task(app: AppHandle, root: String, id: String) -> Reply<()> {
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
async fn adopt_products(
    demand: Option<bool>,
    resume: Option<String>,
    app: AppHandle,
    root: String,
    rows: Vec<adoption::Row>,
    source: String,
    details: std::collections::HashMap<String, catalog_fetch::Descriptor>,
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
            let scan = lib.scan()?;
            Ok((lib, scan, tasks::Task::start(s, &root, rows, resume)?))
        })?;
        let lib_root = lib.root.clone();
        let service = std::cell::OnceCell::new();
        let outcome = adoption::apply(
            &mut lib,
            &root,
            job.pending(),
            |id| match details
                .get(id)
                .and_then(|d| catalog_fetch::detail(&source, id, d))
                .or_else(|| {
                    if demand != Some(true) {
                        return None;
                    }
                    service
                        .get_or_init(|| catalog_fetch::Demand::connect(&source))
                        .as_ref()?
                        .get(id)
                }) {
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

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(BatchControl::default())
        .manage(booth::Pending::default())
        .manage(Mutex::new(Store::resolve().expect("无法初始化数据目录")))
        .invoke_handler(tauri::generate_handler![
            list_tasks,
            undo_task,
            stop_adoption,
            adopt_products,
            fetch_booth_preview,
            import_booth,
            detect_version,
            booth_clues,
            booth_clues::split_booth_folder,
            booth_clues::batch_clues,
            catalog_fetch::fetch_catalog_part,
            catalog_fetch::resolve_catalog_ids,
            catalog_fetch::search_catalog_names,
            catalog_fetch::catalog_has_token,
            catalog_fetch::save_catalog_token,
            get_library_root,
            set_library_root,
            scan_library,
            get_asset_detail,
            confirm_as_category,
            get_unregistered_items,
            ignore_dirs,
            clear_ignored,
            create_category,
            rename_category,
            delete_category,
            create_asset,
            update_asset,
            sync_booth_asset,
            move_asset,
            delete_asset,
            open_in_explorer,
            open_path,
            open_url
        ])
        .run(tauri::generate_context!())
        .expect("无法启动 AssetManager");
}
