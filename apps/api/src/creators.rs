use crate::auth::User;
use crate::gallery;
use crate::http::error::{Id, Success};
use crate::http::error::{Reply, Result, conflict, ok};
use crate::state::{App, Tx, id};
use axum::Json;
use axum::extract::{Path, Query, State};
use serde::Deserialize;
use sqlx::Row;
use utoipa_axum::{router::OpenApiRouter, routes};

pub fn routes() -> OpenApiRouter<App> {
    OpenApiRouter::new()
        .routes(routes!(list, create))
        .routes(routes!(rename, remove))
}

#[derive(utoipa::ToSchema, serde::Serialize)]
struct Creator {
    id: String,
    name: String,
    count: i64,
}

#[derive(utoipa::ToSchema, serde::Serialize)]
struct Creators {
    items: Vec<Creator>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreatorFilter {
    studio_id: Option<String>,
}

#[derive(Deserialize, utoipa::ToSchema)]
struct Name {
    name: String,
}

#[utoipa::path(
    get,
    path = "/creators",
    operation_id = "listCreators",
    params(("studioId"=Option<String>,Query)),
    responses((status = 200, body = Creators))
)]
async fn list(
    State(app): State<App>,
    u: User,
    Query(filter): Query<CreatorFilter>,
) -> Result<Json<Creators>> {
    let rows = if let Some(sid) = filter.studio_id {
        sqlx::query(
            "SELECT p.id,p.name,count(*) n FROM collections c
            JOIN creators p ON p.id=c.creator AND p.owner=c.owner
            WHERE c.owner=? AND c.studio=? GROUP BY p.id ORDER BY p.name",
        )
        .bind(&u.id)
        .bind(sid)
        .fetch_all(&app.db)
        .await?
    } else {
        sqlx::query(
            "SELECT p.id,p.name,count(c.id) n FROM creators p
         LEFT JOIN collections c ON c.creator=p.id AND c.owner=p.owner
         WHERE p.owner=? GROUP BY p.id ORDER BY p.name",
        )
        .bind(&u.id)
        .fetch_all(&app.db)
        .await?
    };
    u.check()?;
    Ok(Json(Creators {
        items: rows
            .iter()
            .map(|r| Creator {
                id: r.get("id"),
                name: r.get("name"),
                count: r.get("n"),
            })
            .collect(),
    }))
}

#[utoipa::path(
    post,
    path = "/creators",
    operation_id = "createCreator",
    request_body = Name,
    responses((status = 200, body = Id))
)]
async fn create(State(app): State<App>, u: User, Json(req): Json<Name>) -> Reply<Id> {
    let pid = id();
    sqlx::query("INSERT INTO creators(id,owner,name) VALUES(?,?,?)")
        .bind(&pid)
        .bind(u.id)
        .bind(gallery::title(&req.name)?)
        .execute(&app.db)
        .await?;
    Ok(Json(Id { id: pid }))
}

#[utoipa::path(
    patch,
    path = "/creators/{id}",
    operation_id = "renameCreator",
    params(("id" = String, Path)),
    request_body = Name,
    responses((status = 200, body = Success))
)]
async fn rename(
    State(app): State<App>,
    u: User,
    Path(pid): Path<String>,
    Json(req): Json<Name>,
) -> Reply {
    sqlx::query("UPDATE creators SET name=? WHERE owner=? AND id=? RETURNING id")
        .bind(gallery::title(&req.name)?)
        .bind(u.id)
        .bind(pid)
        .fetch_one(&app.db)
        .await?;
    ok()
}

#[utoipa::path(
    delete,
    path = "/creators/{id}",
    operation_id = "deleteCreator",
    params(("id" = String, Path)),
    responses((status = 200, body = Success))
)]
async fn remove(State(app): State<App>, u: User, Path(pid): Path<String>) -> Reply {
    let deleted = sqlx::query("DELETE FROM creators WHERE owner=? AND id=? AND NOT EXISTS(SELECT 1 FROM collections WHERE creator=creators.id)")
        .bind(u.id).bind(pid).execute(&app.db).await?;
    if deleted.rows_affected() == 0 {
        return Err(conflict("只能移除自己的空目录"));
    }
    ok()
}

// 在作品集的写事务内解析名称。空名称表示解除归属。
pub async fn resolve(tx: &mut Tx<'_>, owner: &str, name: &str) -> Result<Option<String>> {
    if name.trim().is_empty() {
        return Ok(None);
    }
    let name = gallery::title(name)?;
    let pid = sqlx::query_scalar(
        "INSERT INTO creators(id,owner,name) VALUES(?,?,?)
        ON CONFLICT(owner,name) DO UPDATE SET name=creators.name RETURNING id",
    )
    .bind(id())
    .bind(owner)
    .bind(name)
    .fetch_one(&mut **tx)
    .await?;
    Ok(Some(pid))
}
