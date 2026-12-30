use serde::{Deserialize, Serialize};
use std::collections::HashSet;
pub const MAX_BYTES: u64 = 32 * 1024 * 1024;
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Product {
    pub id: String,
    pub title: String,
    pub shop: String,
}
impl Product {
    pub fn valid(&self) -> bool {
        !self.id.is_empty()
            && !self.id.starts_with('0')
            && self.id.len() <= 16
            && self.id.bytes().all(|c| c.is_ascii_digit())
            && !self.title.trim().is_empty()
            && [&self.title, &self.shop]
                .iter()
                .all(|s| s.chars().count() <= 300 && !s.chars().any(char::is_control))
    }
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Snapshot {
    pub schema: u8,
    pub saved: i64,
    pub missing: u32,
    pub items: Vec<Product>,
}

impl Snapshot {
    pub fn valid(&self) -> bool {
        let mut seen = HashSet::new();
        self.schema == 1
            && !self.items.is_empty()
            && self.items.len() <= 100000
            && self.items.iter().all(|p| p.valid() && seen.insert(&p.id))
    }
}
