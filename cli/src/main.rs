#[path = "../../src-tauri/src/asset_format.rs"]
mod asset_format;
mod catalog;
mod mcp;
mod plan;
#[path = "../../src-tauri/src/purchase_format.rs"]
mod purchase_format;
mod purchases;
mod transaction;
#[derive(Default)]
struct Options {
    purchases: Option<PathBuf>,
    catalog: Option<PathBuf>,
    history: Option<PathBuf>,
    writes: bool,
}
use serde_json::{json, Value};
use std::{env, path::PathBuf, process::ExitCode};

const HELP: &str = "assetctl --root <absolute library directory> COMMAND [options] [--json]
  stats
  search [--query TEXT] [--author TEXT] [--tag TAG] [--booth-id DIGITS]
  show --path REL_PATH
  files --path REL_PATH
  duplicates
  purchases --purchases ABSOLUTE_JSON [--query TEXT] [--booth-id DIGITS]
  preview --operation classify|tag|recognize|adopt [--paths JSON_ARRAY] [--tags JSON_ARRAY]
  apply   (repeat preview arguments) --confirm DIGEST --history ABSOLUTE_DIR
  undo-preview --batch ID --history ABSOLUTE_DIR
  undo --batch ID --history ABSOLUTE_DIR --confirm UNDO_DIGEST
  mcp [--purchases ABSOLUTE_JSON] [--history ABSOLUTE_DIR --enable-writes] (Windows confirmation dialog)
Optional --catalog ABSOLUTE_JSON selects an offline BOOTH snapshot.
Only ready rows on the current page are affected. Re-preview after any change.
Use --limit 1..100 (default 20) and --offset N for search, files, duplicates and preview.
MCP is read-only by default. Output is JSON. Use the exact rel_path from search.";

#[derive(Debug)]
enum Error {
    Args,
    Root,
    Missing,
    Read,
    Large,
    Partial(String),
    Conflict,
    History,
    Catalog,
    Confirm,
}
impl Error {
    fn info(&self) -> (u8, &'static str, &'static str) {
        match self {
            Self::Partial(_)=>(5,"recovery_required","Rollback incomplete. Inspect the batch with undo-preview."),
            Self::Conflict=>(5,"conflict","Library changed or unsafe path. Preview again."),
            Self::History=>(5,"history","Use an existing private history directory outside the library and a valid batch ID."),
            Self::Catalog=>(4,"catalog","Invalid offline BOOTH catalog."),
            Self::Confirm=>(5,"not_confirmed","No change confirmed. Review the current preview and its digest."),
            Self::Args => (
                2,
                "invalid_arguments",
                "Unknown command, missing or invalid argument. See assetctl --help.",
            ),
            Self::Missing => (
                3,
                "not_found",
                "No matching asset. Use rel_path from search.",
            ),
            Self::Root => (
                4,
                "invalid_root",
                "Expected an accessible absolute library directory, not a link.",
            ),
            Self::Read => (
                4,
                "read_failed",
                "Cannot read the asset. Refresh the search and try again.",
            ),
            Self::Large => (
                4,
                "result_too_large",
                "Response too large. Reduce the page size or narrow your search.",
            ),
        }
    }
    fn object(&self) -> Value {
        let (_, code, message) = self.info();
        if let Self::Partial(id) = self {
            return json!({"code":code,"message":message,"batch":id});
        }
        json!({"code":code,"message":message})
    }
}
fn keys(cmd: &str) -> Result<&'static [&'static str], Error> {
    Ok(match cmd {
        "preview" => &["operation", "paths", "tags", "limit", "offset"],
        "apply" => &["operation", "paths", "tags", "limit", "offset", "confirm"],
        "undo_preview" => &["batch"],
        "undo" => &["batch", "confirm"],
        "stats" => &[],
        "purchases" => &["query", "booth_id", "limit", "offset"],
        "search" => &["query", "tag", "author", "booth_id", "limit", "offset"],
        "duplicates" => &["limit", "offset"],
        "show" => &["path"],
        "files" => &["path", "limit", "offset"],
        _ => return Err(Error::Args),
    })
}
fn validate(cmd: &str, args: &Value) -> Result<(), Error> {
    let allowed = keys(cmd)?;
    let fields = args.as_object().ok_or(Error::Args)?;
    if allowed.contains(&"path") && !fields.contains_key("path") {
        return Err(Error::Args);
    }
    for (key, value) in fields {
        if !allowed.contains(&key.as_str()) {
            return Err(Error::Args);
        }
        let ok = match key.as_str() {
            "operation" => matches!(
                value.as_str(),
                Some("classify" | "tag" | "recognize" | "adopt")
            ),
            "paths" | "tags" => value.as_array().is_some_and(|a| {
                !a.is_empty()
                    && a.len() <= 100
                    && a.iter().all(|x| {
                        x.as_str().is_some_and(|s| {
                            !s.trim().is_empty()
                                && s.len() <= if key == "tags" { 128 } else { 4096 }
                                && !s.chars().any(char::is_control)
                        })
                    })
            }),
            "offset" => value.as_u64().is_some_and(|n| n <= u32::MAX as u64),
            "limit" => value.as_u64().is_some_and(|n| (1..=100).contains(&n)),
            "booth_id" => value.as_str().is_some_and(|s| {
                !s.is_empty() && s.len() <= 32 && s.bytes().all(|b| b.is_ascii_digit())
            }),
            _ => value
                .as_str()
                .is_some_and(|s| !s.trim().is_empty() && s.chars().count() <= 4096),
        };
        if !ok {
            return Err(Error::Args);
        }
    }
    Ok(())
}
fn run() -> Result<(), Error> {
    let mut input = env::args_os().skip(1);
    let mut root = None;
    let mut options = Options::default();
    let mut command = None;
    let mut args = json!({});
    while let Some(raw) = input.next() {
        let key = raw.to_str().ok_or(Error::Args)?;
        match key {
            "--help" | "-h" => {
                println!("{HELP}");
                return Ok(());
            }
            "--version" | "-V" => {
                println!("assetctl {}", env!("CARGO_PKG_VERSION"));
                return Ok(());
            }
            "--json" => {}
            "--enable-writes" if !options.writes => options.writes = true,
            "--purchases" if options.purchases.is_none() => {
                let path = PathBuf::from(input.next().ok_or(Error::Args)?);
                if !path.is_absolute() {
                    return Err(Error::Args);
                }
                options.purchases = Some(path);
            }
            "--catalog" if options.catalog.is_none() => {
                options.catalog = Some(input.next().ok_or(Error::Args)?.into())
            }
            "--history" if options.history.is_none() => {
                options.history = Some(input.next().ok_or(Error::Args)?.into())
            }
            "--root" if root.is_none() => {
                root = Some(PathBuf::from(input.next().ok_or(Error::Args)?))
            }
            "--root" => return Err(Error::Args),
            _ if key.starts_with("--") => {
                let k = key[2..].replace('-', "_");
                if args.get(&k).is_some() {
                    return Err(Error::Args);
                }
                let raw = input
                    .next()
                    .and_then(|x| x.into_string().ok())
                    .ok_or(Error::Args)?;
                args[k.as_str()] = if matches!(k.as_str(), "offset" | "limit") {
                    json!(raw.parse::<u64>().map_err(|_| Error::Args)?)
                } else {
                    if matches!(k.as_str(), "tags" | "paths") {
                        serde_json::from_str(&raw).map_err(|_| Error::Args)?
                    } else {
                        json!(raw)
                    }
                };
            }
            _ if command.is_none() => command = Some(key.to_owned()),
            _ => return Err(Error::Args),
        }
    }
    let command = command.ok_or(Error::Args)?;
    let root = catalog::root(&root.ok_or(Error::Args)?)?;
    if options.writes && (command != "mcp" || options.history.is_none() || !cfg!(windows)) {
        return Err(Error::Args);
    }
    if command == "mcp" {
        if args != json!({}) {
            return Err(Error::Args);
        }
        return mcp::serve(&root, &options).map_err(|_| Error::Read);
    }
    let result = if command == "purchases" {
        purchases::execute(&root, &options, &args)?
    } else if matches!(
        command.as_str(),
        "preview" | "apply" | "undo-preview" | "undo"
    ) {
        transaction::execute(&root, &options, &command, &args, |_| true)?
    } else {
        catalog::execute(&root, &command, &args)?
    };
    println!("{result}");
    Ok(())
}
fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("{}", json!({"error":e.object()}));
            ExitCode::from(e.info().0)
        }
    }
}
