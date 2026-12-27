use crate::index_store::{atomic_write, link};
use anyhow::{ensure, Context, Result};
use std::{fs, io::Read, path::Path};
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;
use toml_edit::{value, ArrayOfTables, DocumentMut, Item, Table};

const LIMIT: u64 = 4 * 1024 * 1024;

#[derive(Debug, serde::Serialize)]
pub struct BatchMappingEntry {
    pub file: String,
    pub url: String,
}

fn validate(items: &[String]) -> Result<()> {
    ensure!(
        (1..=10000).contains(&items.len()),
        "映射表需要 1 至 10000 项"
    );
    for (i, file) in items.iter().enumerate() {
        ensure!(!file.trim().is_empty(), "第 {} 项 file 不能为空", i + 1);
    }
    Ok(())
}

fn check_file(path: &Path, allow_new: bool) -> Result<()> {
    match path.symlink_metadata() {
        Ok(info) => {
            ensure!(
                !link(&info) && info.is_file(),
                "请选择普通文件，不支持链接或目录"
            );
            if !allow_new {
                ensure!(info.len() <= LIMIT, "映射表不能超过 4 MB");
            }
        }
        Err(e) if allow_new && e.kind() == std::io::ErrorKind::NotFound => (),
        Err(e) => return Err(e).context("无法检查映射表"),
    }
    Ok(())
}

fn write_mapping(path: &Path, items: &[String]) -> Result<()> {
    validate(items)?;
    let mut tables = ArrayOfTables::new();
    for file in items {
        let mut table = Table::new();
        table["file"] = value(file.as_str());
        table["url"] = value("");
        tables.push(table);
    }
    let mut doc = DocumentMut::new();
    doc["items"] = Item::ArrayOfTables(tables);
    let text=format!("# AssetManager 批量导入映射表\n# 请将每项的 url 填写为对应的 BOOTH 商品链接，留空（\"\"）将跳过该项\n\n{doc}");
    ensure!(text.len() as u64 <= LIMIT, "映射表超过 4 MB，请分批导出");
    check_file(path, true)?;
    atomic_write(path, text.as_bytes())
}

fn read_mapping(path: &Path) -> Result<Vec<BatchMappingEntry>> {
    check_file(path, false)?;
    let mut data = Vec::new();
    fs::File::open(path)
        .context("无法打开映射表")?
        .take(LIMIT + 1)
        .read_to_end(&mut data)
        .context("读取映射表失败")?;
    ensure!(data.len() as u64 <= LIMIT, "映射表不能超过 4 MB");
    let text = std::str::from_utf8(&data).context("映射表必须使用 UTF-8 编码")?;
    let doc = text
        .trim_start_matches('\u{feff}')
        .parse::<DocumentMut>()
        .context("映射表 TOML 格式错误")?;
    let items = doc
        .get("items")
        .and_then(Item::as_array_of_tables)
        .context("映射表需要 [[items]] 数组表")?;
    items
        .iter()
        .enumerate()
        .map(|(index, table)| {
            let n = index + 1;
            let file = table
                .get("file")
                .and_then(Item::as_str)
                .filter(|s| !s.trim().is_empty())
                .with_context(|| format!("第 {n} 项 file 必须为非空字符串"))?;
            let url = match table.get("url") {
                None => "",
                Some(item) => item
                    .as_str()
                    .with_context(|| format!("第 {n} 项 url 必须为字符串"))?,
            };
            Ok(BatchMappingEntry {
                file: file.into(),
                url: url.into(),
            })
        })
        .collect()
}

async fn blocking<T: Send + 'static>(
    job: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(job)
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("{e:#}"))
}

#[tauri::command]
pub async fn export_batch_mapping(
    app: AppHandle,
    items: Vec<String>,
) -> Result<Option<String>, String> {
    blocking(move || {
        validate(&items)?;
        let Some(file) = app
            .dialog()
            .file()
            .set_title("导出批量映射表")
            .set_file_name("batch-mapping.toml")
            .add_filter("TOML 映射表", &["toml"])
            .blocking_save_file()
        else {
            return Ok(None);
        };
        let mut path = file.into_path().context("请选择本地文件")?;
        if !path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("toml"))
        {
            path.as_mut_os_string().push(".toml");
            ensure!(
                !path.try_exists()?,
                "补全后缀后文件已存在，请明确选择目标 .toml 文件"
            );
        }
        write_mapping(&path, &items)?;
        Ok(Some(path.display().to_string()))
    })
    .await
}

#[tauri::command]
pub async fn import_batch_mapping(
    app: AppHandle,
) -> Result<Option<Vec<BatchMappingEntry>>, String> {
    blocking(move || {
        let Some(file) = app
            .dialog()
            .file()
            .set_title("导入批量映射表")
            .add_filter("TOML 映射表", &["toml"])
            .blocking_pick_file()
        else {
            return Ok(None);
        };
        read_mapping(&file.into_path().context("请选择本地文件")?).map(Some)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn template_roundtrip() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("mapping.toml");
        let names = vec!["素材 \"A\"\\髪 1.zip".into(), "Luna_Hair".into()];
        assert!(write_mapping(&path, &[]).is_err());
        assert!(write_mapping(&path, &[" ".into()]).is_err());
        assert!(write_mapping(&path, &vec!["a".into(); 10001]).is_err());
        fs::write(&path, "previous")?;
        write_mapping(&path, &names)?;
        let text = fs::read_to_string(&path)?;
        assert_eq!(text.matches("[[items]]").count(), 2);
        assert_eq!(text.matches("url = \"\"").count(), 2);
        let rows = read_mapping(&path)?;
        assert!(rows.iter().all(|r| r.url.is_empty()));
        assert_eq!(rows.into_iter().map(|r| r.file).collect::<Vec<_>>(), names);
        fs::write(&path,"\u{feff}# example\n[[items]]\nfile='a'\n[[items]]\nfile='b'\nurl='https://booth.pm/items/123'")?;
        let rows = read_mapping(&path)?;
        assert_eq!(rows[0].url, "");
        assert_eq!(rows[1].url, "https://booth.pm/items/123");
        Ok(())
    }
    #[test]
    fn rejects_bad_mapping() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("mapping.toml");
        for bad in [
            "[",
            "items=[]",
            "items=[{file='x'}]",
            "[[items]]",
            "[[items]]\nfile=' '",
            "[[items]]\nfile=1",
        ] {
            fs::write(&path, bad)?;
            assert!(read_mapping(&path).is_err());
        }
        fs::write(&path, "[[items]]\nfile='a'\n[[items]]\nfile='b'\nurl=false")?;
        assert!(read_mapping(&path)
            .unwrap_err()
            .to_string()
            .contains("第 2 项 url"));
        fs::write(&path, [0xff])?;
        assert!(read_mapping(&path).is_err());
        fs::File::create(&path)?.set_len(LIMIT + 1)?;
        assert!(read_mapping(&path)
            .unwrap_err()
            .to_string()
            .contains("4 MB"));
        assert!(read_mapping(dir.path()).is_err());
        Ok(())
    }
    #[test]
    fn rejects_links() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("mapping.toml");
        let alias = dir.path().join("alias.toml");
        write_mapping(&path, &["original".into()])?;
        #[cfg(unix)]
        std::os::unix::fs::symlink(&path, &alias)?;
        #[cfg(windows)]
        if let Err(e) = std::os::windows::fs::symlink_file(&path, &alias) {
            if e.raw_os_error() == Some(1314) {
                eprintln!("缺少创建符号链接权限，改测目录联接");
                let target = tempfile::tempdir()?;
                assert!(std::process::Command::new("cmd")
                    .args(["/c", "mklink", "/J"])
                    .arg(&alias)
                    .arg(target.path())
                    .output()?
                    .status
                    .success());
            } else {
                return Err(e.into());
            }
        }
        assert!(read_mapping(&alias).is_err());
        assert!(write_mapping(&alias, &["changed".into()]).is_err());
        assert_eq!(read_mapping(&path)?[0].file, "original");
        Ok(())
    }
}
