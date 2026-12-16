use crate::auth::User;
use crate::gallery::title;
use crate::http::error::{Id, Reply, Result, Success, bad, conflict, ok};
use crate::state::{App, Tx, id};
use axum::{
    Json,
    extract::{Path, State},
};
use serde::Deserialize;
use sqlx::Row;
use utoipa_axum::{router::OpenApiRouter, routes};

pub fn routes() -> OpenApiRouter<App> {
    OpenApiRouter::new()
        .routes(routes!(list, create))
        .routes(routes!(rename, remove))
}

#[derive(utoipa::ToSchema, serde::Serialize)]
struct Studio {
    id: String,
    name: String,
    count: i64,
}
#[derive(utoipa::ToSchema, serde::Serialize)]
struct Studios {
    items: Vec<Studio>,
}
#[derive(Deserialize, utoipa::ToSchema)]
struct StudioName {
    name: String,
}

#[utoipa::path(get,path="/studios",operation_id="listStudios",responses((status=200,body=Studios)))]
async fn list(State(app): State<App>, u: User) -> Reply<Studios> {
    let rows = sqlx::query(
        "SELECT s.id,s.name,(SELECT count(*) FROM collections c WHERE c.owner=s.owner AND c.studio=s.id) n
         FROM studios s WHERE s.owner=? ORDER BY s.name",
    ).bind(&u.id).fetch_all(&app.db).await?;
    u.check()?;
    Ok(Json(Studios {
        items: rows
            .iter()
            .map(|r| Studio {
                id: r.get("id"),
                name: r.get("name"),
                count: r.get("n"),
            })
            .collect(),
    }))
}

#[utoipa::path(post,path="/studios",operation_id="createStudio",request_body=StudioName,responses((status=200,body=Id)))]
async fn create(State(app): State<App>, u: User, Json(req): Json<StudioName>) -> Reply<Id> {
    let sid = id();
    sqlx::query("INSERT INTO studios(id,owner,name) VALUES(?,?,?)")
        .bind(&sid)
        .bind(u.id)
        .bind(title(&req.name)?)
        .execute(&app.db)
        .await?;
    Ok(Json(Id { id: sid }))
}

#[utoipa::path(patch,path="/studios/{id}",operation_id="renameStudio",params(("id"=String,Path)),request_body=StudioName,responses((status=200,body=Success)))]
async fn rename(
    State(app): State<App>,
    u: User,
    Path(sid): Path<String>,
    Json(req): Json<StudioName>,
) -> Reply {
    sqlx::query("UPDATE studios SET name=? WHERE owner=? AND id=? RETURNING id")
        .bind(title(&req.name)?)
        .bind(u.id)
        .bind(sid)
        .fetch_one(&app.db)
        .await?;
    ok()
}

#[utoipa::path(delete,path="/studios/{id}",operation_id="deleteStudio",params(("id"=String,Path)),responses((status=200,body=Success)))]
async fn remove(State(app): State<App>, u: User, Path(sid): Path<String>) -> Reply {
    let deleted = sqlx::query(
        "DELETE FROM studios WHERE owner=?1 AND id=?2
        AND NOT EXISTS(SELECT 1 FROM collections WHERE owner=?1 AND studio=?2)
        AND NOT EXISTS(SELECT 1 FROM assets WHERE pending_studio_id=?2)",
    )
    .bind(u.id)
    .bind(sid)
    .execute(&app.db)
    .await?;
    if deleted.rows_affected() == 0 {
        return Err(conflict("只能移除自己未使用的厂牌"));
    }
    ok()
}

// Validate owner even for identifiers read from pending imports.
pub async fn validate(
    tx: &mut Tx<'_>,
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
            .fetch_one(&mut **tx)
            .await?;
    } else if let Some(name) = name {
        title(name)?;
    }
    Ok(())
}

pub async fn resolve(
    tx: &mut Tx<'_>,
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
    .fetch_one(&mut **tx)
    .await?;
    Ok(Some(studio))
}
