use super::access::access;
use crate::auth::User;
use crate::gallery::Scope;
use crate::http::error::Result;
use crate::state::App;
use axum::Json;
use axum::extract::{Path, Query, State};
use sqlx::Row;

#[derive(serde::Serialize, utoipa::ToSchema, sqlx::Type)]
#[serde(rename_all = "lowercase")]
#[sqlx(type_name = "TEXT", rename_all = "lowercase")]
enum Purpose {
    Original,
    Reading,
    Display,
    Thumb,
    Av1,
    H264,
}

#[derive(serde::Serialize, utoipa::ToSchema)]
struct Variant {
    id: String,
    mime: String,
    purpose: Purpose,
    size: i64,
}

#[derive(serde::Serialize, utoipa::ToSchema)]
pub(super) struct Variants {
    items: Vec<Variant>,
}

#[utoipa::path(
    get,
    path = "/assets/{id}/playback",
    operation_id = "playback",
    params(("id" = String, Path), ("grant" = Option<String>, Query)),
    responses((status = 200, body = Variants))
)]
pub(super) async fn playback(
    State(app): State<App>,
    u: User,
    Path(a): Path<String>,
    Query(q): Query<Scope>,
) -> Result<Json<Variants>> {
    access(&app, &u, &a, q.grant.as_deref()).await?;
    let variants=sqlx::query("SELECT id,mime,purpose,size FROM variants WHERE asset=? AND purpose!='thumb' AND (verified=1 OR purpose='original')").bind(&a).fetch_all(&app.db).await?;
    Ok(Json(Variants {
        items: variants
            .iter()
            .map(|r| Variant {
                id: r.get("id"),
                mime: r.get("mime"),
                purpose: r.get("purpose"),
                size: r.get("size"),
            })
            .collect(),
    }))
}
