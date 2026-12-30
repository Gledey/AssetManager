#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod asset_format;
mod booth;
mod extensions;
#[cfg(windows)]
mod folder_cover;
mod host;
mod index_store;
mod library;
mod merge;
mod metadata;
mod scanner;
mod purchase_format;
mod purchases;
#[cfg(test)]
mod tests;
mod version;

use anyhow::{ensure, Context, Result};
use host::{run_store, with_store, Backend, Reply};
use index_store::{Library, Store};
use metadata::{Asset, AssetDetail, CreateAssetInput, UpdateAssetInput};
use scanner::ScanResult;
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

#[tauri::command(async)]
fn get_library_root(state: Backend<'_>) -> Reply<Option<String>> {
    run_store(state, Store::get_root)
}

#[tauri::command(async)]
fn set_library_root(state: Backend<'_>, path: String) -> Reply<()> {
    run_store(state, |s| s.set_root(&path))
}

fn allow_cover(app: &AppHandle, asset: &Asset) -> Result<()> {
    if let Some(path) = &asset.cover_path {
        app.asset_protocol_scope().allow_file(path)?
    }
    Ok(())
}

// Only advertise the companion shipped beside this executable. Never resolve via PATH.
fn companion_path(exe: &std::path::Path) -> Option<String> {
    let cli = exe.with_file_name("assetctl.exe");
    let info = cli.symlink_metadata().ok()?;
    (info.is_file() && info.len() > 0 && !index_store::link(&info))
        .then(|| index_store::display(&cli))
}

#[tauri::command(async)]
fn scan_library(state: Backend<'_>, app: AppHandle, regroup: Option<bool>) -> Reply<ScanResult> {
    run_store(state, |s| {
        let mut result = s
            .library()?
            .scan_with(extensions::scan_policy(regroup.unwrap_or(false)))?;
        result.cli_path = std::env::current_exe().ok().and_then(|exe| companion_path(&exe));
        for asset in &result.assets {
            allow_cover(&app, asset)?
        }
        Ok(result)
    })
}

#[tauri::command(async)]
fn get_asset_detail(state: Backend<'_>, app: AppHandle, rel_path: String) -> Reply<AssetDetail> {
    run_store(state, |s| {
        let detail = s.library()?.get_asset_detail(&rel_path)?;
        allow_cover(&app, &detail.asset)?;
        Ok(detail)
    })
}

macro_rules! command {
    ($name:ident($($arg:ident: $ty:ty),*) -> $result:ty, |$lib:ident| $body:expr) => {
        #[tauri::command(async)]
        fn $name(state:Backend<'_>, $($arg:$ty),*)->Reply<$result>{
            run_store(state, |s|{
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
        with_store(&app, |s| {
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
        with_store(&app, |s| {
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

pub(crate) fn read_script_text(path: &std::path::Path) -> Result<String> {
    use std::{fs::File, io::Read};

    const LIMIT: u64 = 256 * 1024;
    const TOO_BIG: &str = "文件过大，仅支持 256 KB 以内的文本文件";
    ensure!(!path.as_os_str().is_empty(), "请选择脚本文本文件");
    let info = path.symlink_metadata().context("无法检查脚本文件")?;
    ensure!(info.is_file() && !index_store::link(&info), "请拖入普通文本文件");
    ensure!(info.len() <= LIMIT, "{TOO_BIG}");
    let mut bytes = Vec::new();
    File::open(path)
        .context("无法打开脚本文件")?
        .take(LIMIT + 1)
        .read_to_end(&mut bytes)
        .context("读取脚本文件失败")?;
    ensure!(bytes.len() as u64 <= LIMIT, "{TOO_BIG}");
    ensure!(!bytes.contains(&0), "不支持二进制文件，请拖入 UTF-8 文本文件");
    let text = std::str::from_utf8(&bytes).context("文件编码不受支持，请使用 UTF-8 文本文件")?;
    Ok(text.trim_start_matches('\u{feff}').to_owned())
}

// Only a native drop grants a short-lived, single-use read of that exact file.
#[derive(Default)]
struct ScriptDrop(Mutex<Option<(std::path::PathBuf, std::time::Instant)>>);

impl ScriptDrop {
    fn remember(&self, paths: &[std::path::PathBuf]) {
        let mut last = self.0.lock().unwrap_or_else(|e| e.into_inner());
        *last = match paths {
            [path] => Some((path.clone(), std::time::Instant::now())),
            _ => None,
        };
    }
}

#[tauri::command(async)]
fn read_script_file(state: tauri::State<'_, ScriptDrop>, path: String) -> Reply<String> {
    let (file, when) = state.0.lock().map_err(|_| "拖放状态异常")?
        .take().ok_or("请重新拖入脚本文件")?;
    if file != std::path::Path::new(&path) || when.elapsed().as_secs() >= 30 {
        return Err("请重新拖入脚本文件".into());
    }
    read_script_text(&file).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn read_meta_info(paths: Vec<String>) -> Reply<Vec<Option<metadata::ImportedMeta>>> {
    Ok(paths.iter().map(|path| {
        metadata::read_direct_meta(std::path::Path::new(path)).map(|(_, meta)| meta)
    }).collect())
}

#[tauri::command(async)]
fn detect_version(
    state: Backend<'_>,
    sources: Vec<String>,
    existing: Option<String>,
) -> Reply<String> {
    match existing {
        Some(rel) => run_store(state, |s| version::existing(&mut s.library()?, &rel)),
        None => Ok(version::detect_external(&sources)),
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
        Ok(product.preview(&id))
    })
    .await
    .map_err(|e| format!("商品预览中断：{e}"))?
}

#[tauri::command]
async fn import_booth(app: AppHandle, request: booth::Import) -> Reply<booth::CreateResult> {
    tauri::async_runtime::spawn_blocking(move || {
        with_store(&app, |s| {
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
        with_store(&app, |s| {
            app.state::<booth::Pending>()
                .create(&mut s.library()?, input, booth::download)
        })
    })
    .await
    .map_err(|e| format!("创建任务中断：{e}"))?
}

fn group_fields(product: &booth::Product, id: &str) -> Result<UpdateAssetInput> {
    let preview = product.preview(id);
    ensure!(
        booth::item_id(&preview.url)? == id && !preview.name.trim().is_empty(),
        "BOOTH 商品信息不匹配"
    );
    Ok(UpdateAssetInput {
        name: Some(preview.name),
        author: Some(preview.author),
        url: Some(preview.url),
        published_at: Some(preview.published_at),
        tags: Some(preview.tags),
        is_adult: Some(preview.is_adult),
        ..Default::default()
    })
}

#[tauri::command]
async fn adopt_booth_group(
    app: AppHandle,
    root: String,
    item_id: String,
    rel_paths: Vec<String>,
    category_rel_path: String,
    version_source: Option<String>,
) -> Reply<Asset> {
    tauri::async_runtime::spawn_blocking(move || -> Result<Asset> {
        ensure!(
            (1..=19).contains(&item_id.len())
                && !item_id.starts_with('0')
                && item_id.bytes().all(|c| c.is_ascii_digit()),
            "商品编号无效"
        );
        let (expected, sources, covered) = host::with_library(&app, &root, |_, lib| {
            let sources =
                lib.group_sources(&rel_paths, &category_rel_path, version_source.as_deref())?;
            let covered =
                sources.len() == 1 && sources[0].is_dir() && metadata::has_local_cover(&sources[0]);
            Ok((lib.root.clone(), sources, covered))
        })
        .map_err(anyhow::Error::msg)?;
        let product = app
            .state::<booth::Pending>()
            .get_or_fetch(&item_id, false, booth::fetch)?;
        let mut fields = group_fields(&product, &item_id)?;
        let cover = product
            .cover()
            .filter(|_| !covered)
            .map(|url| booth::download(url, &std::env::temp_dir()))
            .transpose()
            .context("封面下载失败")?;
        fields.cover_path = cover
            .as_ref()
            .map(|file| file.path().to_string_lossy().into_owned());
        host::with_library(&app, &root, |_, lib| {
            ensure!(lib.root == expected, "资源库已切换，请刷新");
            ensure!(sources.iter().all(|p| p.exists()), "来源已变化，请刷新");
            let rel = lib.adopt_existing_group(
                &rel_paths,
                CreateAssetInput {
                    category_rel_path,
                    fields,
                    ..Default::default()
                },
                version_source.as_deref(),
            )?;
            Ok(lib.get_asset_detail(&rel)?.asset)
        })
        .map_err(anyhow::Error::msg)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| format!("{e:#}"))
}

#[tauri::command]
async fn check_merge_conflicts(
    app: AppHandle,
    root: String,
    item_id: String,
    asset_rel_path: String,
    sources: Vec<String>,
    in_library: Option<bool>,
) -> Reply<merge::MergeCheck> {
    tauri::async_runtime::spawn_blocking(move || {
        host::with_library(&app, &root, |_, lib| {
            lib.check_merge_conflicts(
                &asset_rel_path,
                &item_id,
                &sources,
                in_library.unwrap_or(false),
            )
        })
    })
    .await
    .map_err(|e| format!("合并预检中断：{e}"))?
}

#[tauri::command]
async fn merge_into_asset(
    app: AppHandle,
    request: merge::MergeRequest,
) -> Reply<merge::MergeResult> {
    tauri::async_runtime::spawn_blocking(move || {
        with_store(&app, |store| {
            store
                .library_for(&request.root)?
                .merge_into_asset(request, merge::recycle)
        })
    })
    .await
    .map_err(|e| format!("合并任务中断：{e}"))?
}

fn main() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(ScriptDrop::default())
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                purchases::close(window.app_handle());
            }
            if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
                window.state::<ScriptDrop>().remember(paths);
            }
        })
        .on_webview_event(|webview, event| {
            if let tauri::WebviewEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
                webview.state::<ScriptDrop>().remember(paths);
            }
        })
        .manage(booth::Pending::default())
        .manage(Mutex::new(Store::resolve().expect("无法初始化数据目录")));
    extensions::configure(builder)
        .invoke_handler(tauri::generate_handler![
            purchases::booth_library,
            fetch_booth_preview,
            import_booth,
            check_merge_conflicts,
            merge_into_asset,
            read_meta_info,
            read_script_file,
            detect_version,
            #[cfg(feature = "booth-picker")]
            extensions::booth_clues::booth_clues,
            #[cfg(feature = "booth-picker")]
            extensions::releases::read_release_page,
            #[cfg(feature = "booth-picker")]
            extensions::booth_clues::batch_clues,
            #[cfg(feature = "archive-export")]
            extensions::archive_export::export_asset_archive,
            #[cfg(feature = "archive-export")]
            extensions::archive_export::reveal_exported_archive,
            #[cfg(feature = "batch-import")]
            extensions::batch_mapping::export_batch_mapping,
            #[cfg(feature = "batch-import")]
            extensions::batch_mapping::import_batch_mapping,
            adopt_booth_group,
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
