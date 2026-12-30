//! Read only the public product page. Never follow links to downloadable assets.
use crate::{booth::item_id, host::Reply};
use dom_query::Document;
use serde::Serialize;
use std::{io::Read, time::Duration};

#[derive(Serialize)]
pub struct ReleasePage {
    title: String,
    sections: Vec<Section>,
}
#[derive(Serialize)]
struct Section {
    heading: String,
    body: String,
}

fn parse(id: &str, html: &str) -> Reply<ReleasePage> {
    let doc = Document::from(html);
    let canonical = doc
        .select("link[rel=canonical]")
        .attr("href")
        .or_else(|| doc.select("meta[property='og:url']").attr("content"));
    if canonical.and_then(|s| item_id(&s).ok()).as_deref() != Some(id) {
        return Err("未找到对应公开商品页".into());
    }
    let title = doc
        .select("meta[property='og:title']")
        .attr("content")
        .unwrap_or_default();
    let title = title.strip_suffix(" - BOOTH").unwrap_or(&title);
    let title = title
        .rsplit_once(" - ")
        .map_or(title, |(name, _)| name)
        .trim()
        .to_string();
    doc.select("script,style,noscript").remove();
    doc.select("br").replace_with_html("\n");
    let mut sections = Vec::new();
    let body = doc
        .select(".js-market-item-detail-description")
        .first()
        .text();
    if !body.trim().is_empty() {
        sections.push(Section {
            heading: String::new(),
            body: body.trim().to_string(),
        });
    }
    for section in doc.select("section.shop__text").iter() {
        let heading = section.select("h2").text().trim().to_string();
        let body = section
            .select("p")
            .iter()
            .map(|p| p.text().trim().to_string())
            .collect::<Vec<_>>()
            .join("\n");
        if !heading.is_empty() || !body.is_empty() {
            sections.push(Section { heading, body });
        }
    }
    if title.is_empty() && sections.is_empty() {
        return Err("未找到公开商品信息".into());
    }
    Ok(ReleasePage { title, sections })
}

#[tauri::command]
pub async fn read_release_page(id: String) -> Reply<ReleasePage> {
    if id.is_empty() || id.len() > 16 || !id.bytes().all(|b| b.is_ascii_digit()) {
        return Err("无效的 BOOTH 商品编号".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let client = reqwest::blocking::Client::builder()
            .user_agent(concat!(
                "AssetManager/",
                env!("CARGO_PKG_VERSION"),
                " (Windows)"
            ))
            .timeout(Duration::from_secs(15))
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| "无法建立连接")?;
        let response = client
            .get(format!("https://booth.pm/ja/items/{id}"))
            .send()
            .map_err(|_| "BOOTH 连接失败")?;
        if response.status().as_u16() != 200 {
            return Err(format!("BOOTH HTTP {}", response.status().as_u16()));
        }
        let mut html = String::new();
        response
            .take(2_097_153)
            .read_to_string(&mut html)
            .map_err(|_| "商品页读取失败")?;
        if html.len() > 2_097_152 {
            return Err("商品页过大".into());
        }
        parse(&id, &html)
    })
    .await
    .map_err(|_| "商品查询中断")?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn verified_public_sections_only() {
        let html = r#"<link rel="canonical" href="https://booth.pm/ja/items/12345">
        <meta property="og:title" content="Dress Ver1.2 - Shop - BOOTH">
        <div class="js-market-item-detail-description description"><p>Body &amp; notes</p></div>
        <section class="shop__text"><h2>更新履歴</h2><p>2025/1/1 v1.2<br>v1.1</p></section>
        <aside>v7.0</aside>"#;
        let page = parse("12345", html).unwrap();
        assert_eq!(page.title, "Dress Ver1.2");
        assert_eq!(page.sections[0].body, "Body & notes");
        assert_eq!(page.sections[1].heading, "更新履歴");
        assert_eq!(page.sections[1].body, "2025/1/1 v1.2\nv1.1");
        assert!(parse("67890", html).is_err());
        assert!(parse("12345", "<title>login</title>").is_err());
    }
}

// Only local fixtures. The benchmark itself never requests BOOTH, writes metadata or opens an asset.
#[test]
#[ignore = "requires ASSET_BENCH_ROOT and local ASSET_BENCH_PAGES fixtures"]
fn benchmark_releases() {
    use crate::{index_store::link, metadata};
    use std::{fs, path::PathBuf};
    let folder = PathBuf::from(std::env::var_os("ASSET_BENCH_PAGES").unwrap());
    let root = PathBuf::from(std::env::var_os("ASSET_BENCH_ROOT").unwrap())
        .canonicalize()
        .unwrap();
    let mut pending = vec![root.clone()];
    while let Some(dir) = pending.pop() {
        let meta = dir.symlink_metadata().unwrap();
        if link(&meta) || !meta.is_dir() {
            continue;
        }
        if dir.join(metadata::MARKER).try_exists().unwrap() {
            let rel = dir
                .strip_prefix(&root)
                .unwrap()
                .to_str()
                .unwrap()
                .replace(std::path::MAIN_SEPARATOR, "/");
            let detail = metadata::read(&dir, &rel, true).unwrap();
            let a = detail.asset;
            let Ok(id) = item_id(&a.url) else { continue };
            let page = fs::read_to_string(folder.join(format!("{id}.html")))
                .ok()
                .and_then(|s| parse(&id, &s).ok());
            let row = serde_json::json!({"name":a.name,"url":a.url,"rel_path":rel,"version":a.version,"items":detail.items,"page":page});
            println!("VERSION_JSON={row}");
            continue;
        }
        for e in fs::read_dir(&dir).unwrap() {
            let e = e.unwrap();
            if e.file_type().unwrap().is_dir() {
                pending.push(e.path())
            }
        }
    }
}
