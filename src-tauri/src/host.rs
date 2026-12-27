//! Shared entry points for synchronous access to the current store.
use crate::index_store::{Library, Store};
use anyhow::Result;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State};

pub(crate) type Backend<'a> = State<'a, Mutex<Store>>;
pub(crate) type Reply<T> = Result<T, String>;

pub(crate) fn run_store<T>(state: Backend<'_>, f: impl FnOnce(&Store) -> Result<T>) -> Reply<T> {
    let store = state.lock().map_err(|_| "资源库状态异常，请重启")?;
    f(&store).map_err(|e| format!("{e:#}"))
}

pub(crate) fn with_store<T>(app: &AppHandle, f: impl FnOnce(&Store) -> Result<T>) -> Reply<T> {
    run_store(app.state(), f)
}

// Reopen the library under the lock after any work outside the critical section.
#[allow(dead_code)]
pub(crate) fn with_library<T>(
    app: &AppHandle,
    expected_root: &str,
    f: impl FnOnce(&Store, &mut Library) -> Result<T>,
) -> Reply<T> {
    with_store(app, |store| {
        f(store, &mut store.library_for(expected_root)?)
    })
}
