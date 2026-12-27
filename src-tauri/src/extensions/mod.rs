#[cfg(feature = "booth-adopt")]
mod adoption;
#[cfg(feature = "archive-clues")]
mod archive_clues;
#[cfg(feature = "booth-picker")]
pub(crate) mod booth_clues;
#[cfg(feature = "booth-catalog")]
pub(crate) mod catalog_fetch;
#[cfg(feature = "booth-adopt")]
pub(crate) mod commands;
#[cfg(feature = "booth-adopt")]
pub(crate) mod scan;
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
