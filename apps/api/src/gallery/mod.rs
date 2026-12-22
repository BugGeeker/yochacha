use crate::http::error::{Result, bad};
use crate::state::App;
use serde::Deserialize;
mod cards;
mod detail;
mod favorites;
mod filters;
mod pages;
mod query;
mod shared;
pub(crate) use cards::Collection;
use cards::{Card, focus, item, tag_list};

pub(crate) use detail::detail;
pub(crate) use filters::SavedFilters;
use query::Page;
pub(crate) use query::audience_key;

use utoipa_axum::{router::OpenApiRouter, routes};

pub fn routes() -> OpenApiRouter<App> {
    OpenApiRouter::new()
        .merge(favorites::routes())
        .routes(routes!(detail::detail))
        .routes(routes!(pages::read))
        .routes(routes!(query::gallery))
        .routes(routes!(filters::save_filter))
        .routes(routes!(filters::read_filter))
        .routes(routes!(shared::shared))
        .routes(routes!(query::list))
}

#[derive(Deserialize)]
pub struct Scope {
    pub grant: Option<String>,
}

pub fn title(v: &str) -> Result<&str> {
    let v = v.trim();
    if v.is_empty() || v.len() > 500 || v.chars().any(char::is_control) {
        Err(bad("名称无效"))
    } else {
        Ok(v)
    }
}
