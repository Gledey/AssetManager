#[cfg(feature = "booth-adopt")]
mod adoption;
#[cfg(feature = "archive-clues")]
mod archive_clues;
#[cfg(feature = "archive-export")]
pub(crate) mod archive_export;
#[cfg(feature = "batch-import")]
pub(crate) mod batch_mapping;
#[cfg(feature = "booth-picker")]
pub(crate) mod booth_clues;
#[cfg(feature = "booth-picker")]
pub(crate) mod asset_files;
#[cfg(feature = "booth-catalog")]
pub(crate) mod catalog_fetch;
#[cfg(feature = "booth-adopt")]
pub(crate) mod commands;
#[cfg(feature = "booth-adopt")]
mod scan;
#[cfg(feature = "booth-batch")]
pub(crate) mod split;
#[cfg(feature = "booth-adopt")]
mod tasks;
#[cfg(all(test, feature = "booth-adopt"))]
mod tests;

#[cfg(feature = "booth-adopt")]
#[derive(serde::Deserialize)]
pub(crate) struct Descriptor {
    #[cfg(feature = "booth-catalog")]
    pub digest: String,
    #[cfg(feature = "booth-catalog")]
    pub size: usize,
}

pub(crate) fn configure<R: tauri::Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    #[cfg(feature = "archive-export")]
    let builder = builder.manage(archive_export::ExportHistory::default());
    #[cfg(feature = "booth-adopt")]
    let builder = builder.manage(commands::BatchControl::default());
    builder
}

pub(crate) fn scan_policy(regroup: bool) -> impl crate::scanner::ScanPolicy {
    #[cfg(feature = "booth-adopt")]
    {
        scan::scan_policy(regroup)
    }
    #[cfg(not(feature = "booth-adopt"))]
    {
        let _ = regroup;
    }
}
