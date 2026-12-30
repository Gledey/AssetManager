use crate::{
    catalog::Catalog,
    plan::bounded,
    purchase_format::{Snapshot, MAX_BYTES},
    validate, Error, Options,
};
use serde_json::{json, Value};
use std::{collections::HashMap, path::Path};

pub fn execute(root: &Path, opts: &Options, args: &Value) -> Result<Value, Error> {
    validate("purchases", args)?;
    let path = opts.purchases.as_ref().ok_or(Error::Args)?;
    let snapshot: Snapshot =
        serde_json::from_str(&bounded(path, MAX_BYTES)?).map_err(|_| Error::Read)?;
    if !snapshot.valid() {
        return Err(Error::Read);
    }
    let scan = Catalog::scan(root)?;
    let mut local = HashMap::new();
    for record in &scan.records {
        if let Some(id) = record.booth_id.as_deref() {
            *local.entry(id).or_insert(0usize) += 1
        }
    }
    let q = args["query"].as_str().unwrap_or("").to_lowercase();
    let id = args["booth_id"].as_str();
    let offset = args["offset"].as_u64().unwrap_or(0) as usize;
    let limit = args["limit"].as_u64().unwrap_or(20) as usize;
    let mut total = 0;
    let mut items = vec![];
    for row in &snapshot.items {
        if id.is_some_and(|v| v != row.id)
            || !(q.is_empty()
                || row.id.contains(&q)
                || row.title.to_lowercase().contains(&q)
                || row.shop.to_lowercase().contains(&q))
        {
            continue;
        }
        if total >= offset && items.len() < limit {
            items.push(json!({"booth_id":row.id,"title":row.title,"shop":row.shop,"local_count":local.get(row.id.as_str()).copied().unwrap_or_default()}));
        }
        total += 1;
    }
    Ok(
        json!({"saved":snapshot.saved,"missing":snapshot.missing,"total":total,"items":items,"offset":offset,"limit":limit,"skipped":scan.skipped}),
    )
}
