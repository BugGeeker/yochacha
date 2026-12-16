use crate::state::App;
use utoipa_axum::{router::OpenApiRouter, routes};
pub(crate) mod credits;
mod dissolve;
mod membership;
mod metadata;
mod shares;
mod tags;
pub(crate) use membership::attach;
pub(crate) use metadata::new_collection;
pub(crate) fn routes() -> OpenApiRouter<App> {
    OpenApiRouter::new()
        .routes(routes!(metadata::create))
        .routes(routes!(metadata::edit, dissolve::remove_collection))
        .routes(routes!(metadata::edit_asset))
        .routes(routes!(membership::membership))
        .routes(routes!(membership::order))
        .routes(routes!(shares::share, shares::grants))
        .routes(routes!(shares::unshare))
        .routes(routes!(tags::asset_tags))
        .routes(routes!(tags::collection_tags))
}
