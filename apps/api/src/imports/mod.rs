use crate::state::App;
use utoipa_axum::{router::OpenApiRouter, routes};
mod batch;
mod commit;
pub(crate) mod settings;
mod upload;
pub(crate) fn routes() -> OpenApiRouter<App> {
    OpenApiRouter::new()
        .routes(routes!(batch::begin, batch::incomplete))
        .routes(routes!(upload::upload))
        .routes(routes!(commit::commit))
        .routes(routes!(batch::abort))
}
