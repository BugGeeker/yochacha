use crate::state::App;
use utoipa_axum::{router::OpenApiRouter, routes};
mod authorization;
mod covers;
mod events;
mod metrics;
mod resources;
mod routes;
mod scheduler;
pub(crate) use resources::{Performance, Resources};
mod source;
mod work;
pub(crate) use authorization::{Grant, expire};
pub(crate) use scheduler::worker;
pub(crate) fn routes() -> OpenApiRouter<App> {
    OpenApiRouter::new()
        .routes(routes!(routes::list))
        .routes(routes!(routes::discard))
        .routes(routes!(covers::retry))
        .routes(routes!(routes::pause))
        .routes(routes!(routes::retry))
        .routes(routes!(routes::authorize))
        .routes(routes!(events::events))
}
