use crate::auth::User;
use crate::gallery;
use crate::http::error::{Id, Success};
use crate::http::error::{Reply, Result, ok};
use crate::profiles::{BODY_LIMIT, Directory, Profile, ProfileEdit, Removal};
use crate::state::{App, Tx, id};
use axum::Json;
use axum::extract::{Path, Query, State};
use serde::Deserialize;
use sqlx::Row;
use utoipa_axum::router::UtoipaMethodRouterExt;
use utoipa_axum::{router::OpenApiRouter, routes};

pub fn routes() -> OpenApiRouter<App> {
    OpenApiRouter::new()
        .routes(routes!(list, create).layer(axum::extract::DefaultBodyLimit::max(BODY_LIMIT)))
        .routes(routes!(rename, remove).layer(axum::extract::DefaultBodyLimit::max(BODY_LIMIT)))
}

#[derive(utoipa::ToSchema, serde::Serialize)]
struct Creator {
    id: String,
    name: String,
    count: i64,
    profile: Profile,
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
    let rows = Directory::Creator
        .list(&app, &u, filter.studio_id.as_deref())
        .await?;
    Ok(Json(Creators {
        items: rows
            .iter()
            .map(|r| Creator {
                id: r.get("id"),
                name: r.get("name"),
                count: r.get("n"),
                profile: Profile::read(r),
            })
            .collect(),
    }))
}

#[utoipa::path(
    post,
    path = "/creators",
    operation_id = "createCreator",
    request_body = ProfileEdit,
    responses((status = 200, body = Id))
)]
async fn create(State(app): State<App>, u: User, Json(req): Json<ProfileEdit>) -> Reply<Id> {
    let id = Directory::Creator.save(&app, &u, None, req).await?;
    Ok(Json(Id { id }))
}

#[utoipa::path(
    patch,
    path = "/creators/{id}",
    operation_id = "renameCreator",
    params(("id" = String, Path)),
    request_body = ProfileEdit,
    responses((status = 200, body = Success))
)]
async fn rename(
    State(app): State<App>,
    u: User,
    Path(pid): Path<String>,
    Json(req): Json<ProfileEdit>,
) -> Reply {
    Directory::Creator.save(&app, &u, Some(pid), req).await?;
    ok()
}

#[utoipa::path(
    delete,
    path = "/creators/{id}",
    operation_id = "deleteCreator",
    params(("id" = String, Path), ("revision"=Option<i64>,Query)),
    responses((status = 200, body = Success))
)]
async fn remove(
    State(app): State<App>,
    u: User,
    Path(id): Path<String>,
    Query(req): Query<Removal>,
) -> Reply {
    Directory::Creator.remove(&app, &u, &id, req).await?;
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
