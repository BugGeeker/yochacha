mod access;
pub(crate) mod cdn;
mod playback;
mod stream;

#[derive(Clone)]
pub(crate) struct PrivatePreview;
use crate::state::App;
use utoipa_axum::{router::OpenApiRouter, routes};

pub(crate) fn routes() -> OpenApiRouter<App> {
    OpenApiRouter::new()
        .merge(cdn::routes())
        .routes(routes!(playback::playback))
        .routes(routes!(stream::download))
}
