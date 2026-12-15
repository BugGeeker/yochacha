use super::access::access;
use crate::auth::User;
use crate::gallery::Scope;
use crate::http::error::Result;
use crate::state::App;
use axum::Json;
use axum::extract::{Path, Query, State};
use sqlx::Row;

#[derive(serde::Serialize, utoipa::ToSchema)]
pub(super) struct Variant {
    id: String,
    mime: String,
    size: i64,
}

#[utoipa::path(
    get,
    path = "/assets/{id}/playback",
    operation_id = "playback",
    params(("id" = String, Path), ("grant" = Option<String>, Query)),
    responses((status = 200, body = Variant))
)]
pub(super) async fn playback(
    State(app): State<App>,
    u: User,
    Path(a): Path<String>,
    Query(q): Query<Scope>,
) -> Result<Json<Variant>> {
    access(&app, &u, &a, q.grant.as_deref()).await?;
    let row = sqlx::query(
        "SELECT id,mime,size FROM variants WHERE asset=? AND purpose='main' AND verified=1",
    )
    .bind(&a)
    .fetch_one(&app.db)
    .await?;
    Ok(Json(Variant {
        id: row.get("id"),
        mime: row.get("mime"),
        size: row.get("size"),
    }))
}
