#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod booth;
#[cfg(any(feature = "booth-picker", feature = "booth-catalog"))]
mod extensions;
#[cfg(windows)]
mod folder_cover;
mod index_store;
mod library;
mod metadata;
mod scanner;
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

#[cfg(feature = "booth-adopt")]
use extensions::scan::scan_policy;

#[cfg(not(feature = "booth-adopt"))]
fn scan_policy(_regroup: bool) -> impl scanner::ScanPolicy {
    ()
}

#[tauri::command(async)]
fn scan_library(state: Backend<'_>, app: AppHandle, regroup: Option<bool>) -> Reply<ScanResult> {
    run(state, |s| {
        let result = s
            .library()?
            .scan_with(scan_policy(regroup.unwrap_or(false)))?;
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

fn main() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(booth::Pending::default())
        .manage(Mutex::new(Store::resolve().expect("无法初始化数据目录")));
    #[cfg(feature = "booth-adopt")]
    let builder = builder.manage(extensions::commands::BatchControl::default());
    builder
        .invoke_handler(tauri::generate_handler![
            fetch_booth_preview,
            import_booth,
            detect_version,
            #[cfg(feature = "booth-picker")]
            extensions::booth_clues::booth_clues,
            #[cfg(feature = "booth-picker")]
            extensions::booth_clues::batch_clues,
            #[cfg(feature = "booth-batch")]
            extensions::split::split_booth_folder,
            #[cfg(feature = "booth-catalog")]
            extensions::catalog_fetch::fetch_catalog_part,
            #[cfg(feature = "booth-catalog")]
            extensions::catalog_fetch::resolve_catalog_ids,
            #[cfg(feature = "booth-catalog")]
            extensions::catalog_fetch::catalog_has_token,
            #[cfg(feature = "booth-catalog")]
            extensions::catalog_fetch::save_catalog_token,
            #[cfg(feature = "name-search")]
            extensions::catalog_fetch::search_catalog_names,
            #[cfg(feature = "booth-adopt")]
            extensions::commands::list_tasks,
            #[cfg(feature = "booth-adopt")]
            extensions::commands::undo_task,
            #[cfg(feature = "booth-adopt")]
            extensions::commands::stop_adoption,
            #[cfg(feature = "booth-adopt")]
            extensions::commands::adopt_products,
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
