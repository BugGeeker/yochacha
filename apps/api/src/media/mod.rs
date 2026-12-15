mod access;
pub(crate) mod cdn;
mod downloads;
pub(crate) use downloads::Backfill;
mod memory;
pub(crate) use memory::Activity;
mod playback;
mod stream;
mod thumbnails;

#[derive(Clone)]
pub(crate) struct PrivatePreview;
use crate::state::App;
use utoipa_axum::{router::OpenApiRouter, routes};

pub(crate) fn routes() -> OpenApiRouter<App> {
    OpenApiRouter::new()
        .merge(cdn::routes())
        .merge(downloads::routes())
        .routes(routes!(playback::playback))
        .routes(routes!(stream::download))
        .routes(routes!(thumbnails::thumbnails))
}
