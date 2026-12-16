use super::guard::guard;
use crate::http::error::missing;
use crate::state::App;
use crate::{auth, backup, creators, gallery, jobs, media};
use axum::{Json, Router};
use std::env;
use tower_http::services::{ServeDir, ServeFile};
use utoipa_axum::{router::OpenApiRouter, routes};

#[derive(serde::Serialize, utoipa::ToSchema)]
struct Health {
    status: &'static str,
}

#[utoipa::path(
    get,
    path = "/health",
    responses((status = 200, body = Health))
)]
async fn health() -> Json<Health> {
    Json(Health { status: "ok" })
}

pub(crate) fn api() -> OpenApiRouter<App> {
    OpenApiRouter::new().nest(
        "/api",
        OpenApiRouter::new()
            .routes(routes!(health))
            .merge(auth::routes())
            .merge(backup::routes())
            .merge(gallery::routes())
            .merge(crate::collections::routes())
            .merge(crate::imports::routes())
            .merge(creators::routes())
            .merge(crate::studios::routes())
            .routes(routes!(crate::profiles::image))
            .merge(media::routes())
            .merge(jobs::routes())
            .fallback(async || missing()),
    )
}

pub(crate) fn build(app: &App) -> Router {
    let web = env::var("YOCHACHA_WEB").unwrap_or_else(|_| "../web/dist".into());
    let (routes, _) = api().split_for_parts();
    let gallery = routes
        .route("/_media/{*path}", axum::routing::any(async || missing()))
        .fallback_service(
            ServeDir::new(&web)
                .precompressed_br()
                .precompressed_gzip()
                .fallback(ServeFile::new(format!("{web}/index.html"))),
        )
        .layer(axum::middleware::from_fn_with_state(
            app.clone(),
            backup::maintenance,
        ))
        .layer(axum::middleware::from_fn_with_state(app.clone(), guard))
        .with_state(app.clone());
    media::cdn::with_origin(app, gallery)
}
