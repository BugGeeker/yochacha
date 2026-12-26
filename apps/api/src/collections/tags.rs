use crate::auth::User;
use crate::gallery::title;
use crate::http::error::{Reply, Result, Success, bad, ok};
use crate::state::App;
use axum::Json;
use axum::extract::{Path, State};
use serde::Deserialize;

#[derive(Deserialize, utoipa::ToSchema)]
pub(super) struct Tags {
    tags: Vec<String>,
}

#[utoipa::path(
    put,
    path = "/assets/{id}/tags",
    operation_id = "setAssetTags",
    params(("id" = String, Path)),
    request_body = Tags,
    responses((status = 200, body = Success))
)]
pub(super) async fn asset_tags(
    State(app): State<App>,
    u: User,
    Path(a): Path<String>,
    Json(t): Json<Tags>,
) -> Reply {
    tags(&app, &u, &a, "asset", t).await
}

#[utoipa::path(
    put,
    path = "/collections/{id}/tags",
    operation_id = "setCollectionTags",
    params(("id" = String, Path)),
    request_body = Tags,
    responses((status = 200, body = Success))
)]
pub(super) async fn collection_tags(
    State(app): State<App>,
    u: User,
    Path(a): Path<String>,
    Json(t): Json<Tags>,
) -> Reply {
    tags(&app, &u, &a, "collection", t).await
}

pub(super) async fn tags(app: &App, u: &User, target: &str, kind: &str, t: Tags) -> Reply {
    let mut tx = app.transaction().await?;
    let sql = if kind == "asset" {
        "SELECT id FROM assets WHERE id=? AND owner=? AND visible=1"
    } else {
        "SELECT id FROM collections WHERE id=? AND owner=?"
    };
    sqlx::query(sql)
        .bind(target)
        .bind(&u.id)
        .fetch_one(&mut *tx)
        .await?;
    write_tags(&mut tx, &u.id, target, kind, t.tags).await?;
    u.check()?;
    tx.commit().await?;
    ok()
}

pub(super) async fn write_tags(
    tx: &mut sqlx::SqliteConnection,
    owner: &str,
    target: &str,
    kind: &str,
    names: Vec<String>,
) -> Result<()> {
    if names.len() > 100 {
        return Err(bad("单项标签过多"));
    }
    sqlx::query("DELETE FROM tags WHERE owner=? AND target=? AND kind=?")
        .bind(owner)
        .bind(target)
        .bind(kind)
        .execute(&mut *tx)
        .await?;
    for name in names {
        if name.contains(',') || name.len() > 128 {
            return Err(bad("标签无效"));
        }
        sqlx::query("INSERT OR IGNORE INTO tags VALUES(?,?,?,?)")
            .bind(owner)
            .bind(target)
            .bind(kind)
            .bind(title(&name)?)
            .execute(&mut *tx)
            .await?;
    }
    Ok(())
}
