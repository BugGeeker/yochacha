use crate::auth::User;
use crate::gallery::title;
use crate::http::error::{Id, Reply, Result, Success, bad, ok};
use crate::profiles::{BODY_LIMIT, Directory, Profile, ProfileEdit, Removal};
use crate::state::{App, id};
use axum::{
    Json,
    extract::{Path, Query, State},
};
use sqlx::Row;
use utoipa_axum::router::UtoipaMethodRouterExt;
use utoipa_axum::{router::OpenApiRouter, routes};

pub fn routes() -> OpenApiRouter<App> {
    OpenApiRouter::new()
        .routes(routes!(list, create).layer(axum::extract::DefaultBodyLimit::max(BODY_LIMIT)))
        .routes(routes!(rename, remove).layer(axum::extract::DefaultBodyLimit::max(BODY_LIMIT)))
}

#[derive(utoipa::ToSchema, serde::Serialize)]
struct Studio {
    id: String,
    name: String,
    count: i64,
    profile: Profile,
}
#[derive(utoipa::ToSchema, serde::Serialize)]
struct Studios {
    items: Vec<Studio>,
}
#[utoipa::path(get,path="/studios",operation_id="listStudios",responses((status=200,body=Studios)))]
async fn list(State(app): State<App>, u: User) -> Reply<Studios> {
    let rows = Directory::Studio.list(&app, &u, None).await?;
    Ok(Json(Studios {
        items: rows
            .iter()
            .map(|r| Studio {
                id: r.get("id"),
                name: r.get("name"),
                count: r.get("n"),
                profile: Profile::read(r),
            })
            .collect(),
    }))
}

#[utoipa::path(post,path="/studios",operation_id="createStudio",request_body=ProfileEdit,responses((status=200,body=Id)))]
async fn create(State(app): State<App>, u: User, Json(req): Json<ProfileEdit>) -> Reply<Id> {
    let id = Directory::Studio.save(&app, &u, None, req).await?;
    Ok(Json(Id { id }))
}

#[utoipa::path(patch,path="/studios/{id}",operation_id="renameStudio",params(("id"=String,Path)),request_body=ProfileEdit,responses((status=200,body=Success)))]
async fn rename(
    State(app): State<App>,
    u: User,
    Path(sid): Path<String>,
    Json(req): Json<ProfileEdit>,
) -> Reply {
    Directory::Studio.save(&app, &u, Some(sid), req).await?;
    ok()
}

#[utoipa::path(delete,path="/studios/{id}",operation_id="deleteStudio",params(("id"=String,Path), ("revision"=Option<i64>,Query)),responses((status=200,body=Success)))]
async fn remove(
    State(app): State<App>,
    u: User,
    Path(id): Path<String>,
    Query(req): Query<Removal>,
) -> Reply {
    Directory::Studio.remove(&app, &u, &id, req).await?;
    ok()
}

// Validate owner even for identifiers read from pending imports.
pub async fn validate(
    tx: &mut sqlx::SqliteConnection,
    owner: &str,
    sid: Option<&str>,
    name: Option<&str>,
) -> Result<()> {
    if let Some(sid) = sid {
        if name.is_some() {
            return Err(bad("请求参数无效"));
        }
        sqlx::query("SELECT id FROM studios WHERE owner=? AND id=?")
            .bind(owner)
            .bind(sid)
            .fetch_one(&mut *tx)
            .await?;
    } else if let Some(name) = name {
        title(name)?;
    }
    Ok(())
}

pub async fn resolve(
    tx: &mut sqlx::SqliteConnection,
    owner: &str,
    sid: Option<&str>,
    name: Option<&str>,
) -> Result<Option<String>> {
    validate(tx, owner, sid, name).await?;
    let Some(name) = name else {
        return Ok(sid.map(str::to_owned));
    };
    let studio = sqlx::query_scalar(
        "INSERT INTO studios(id,owner,name) VALUES(?,?,?)
        ON CONFLICT(owner,name) DO UPDATE SET name=studios.name RETURNING id",
    )
    .bind(id())
    .bind(owner)
    .bind(name.trim())
    .fetch_one(&mut *tx)
    .await?;
    Ok(Some(studio))
}
