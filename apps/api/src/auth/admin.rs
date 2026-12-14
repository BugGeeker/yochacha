use crate::auth::{Credentials, User, hashed, validate};
use crate::http::error::{Reply, Result, Success, bad, conflict, ok};
use crate::state::{App, id};
use axum::Json;
use axum::extract::State;
use serde::Deserialize;
use sqlx::Row;

#[derive(utoipa::ToSchema, serde::Serialize)]
pub(super) struct Users {
    items: Vec<Member>,
}

#[derive(utoipa::ToSchema, serde::Serialize)]
struct Member {
    username: String,
    admin: bool,
    pending: bool,
}

#[utoipa::path(
    post,
    path = "/admin/users",
    operation_id = "createUser",
    request_body = Credentials,
    responses((status = 200, body = Success))
)]
pub(super) async fn create(State(app): State<App>, u: User, Json(req): Json<Credentials>) -> Reply {
    u.admin()?;
    validate(&req)?;
    let hash = hashed(&app, req.password).await?;
    u.check()?;
    sqlx::query("INSERT INTO users(id,username,hash,admin,first_login) VALUES(?,?,?,0,1)")
        .bind(id())
        .bind(req.username)
        .bind(hash)
        .execute(&app.db)
        .await?;
    ok()
}

#[utoipa::path(
    get,
    path = "/admin/users",
    operation_id = "listUsers",
    responses((status = 200, body = Users))
)]
pub(super) async fn list(State(app): State<App>, u: User) -> Result<Json<Users>> {
    u.admin()?;
    let users = sqlx::query("SELECT * FROM users ORDER BY username")
        .fetch_all(&app.db)
        .await?;
    Ok(Json(Users {
        items: users
            .iter()
            .map(|r| Member {
                username: r.get("username"),
                admin: r.get("admin"),
                pending: r.get("first_login"),
            })
            .collect(),
    }))
}

#[derive(Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct Config {
    locale: Option<String>,
    video_position: Option<String>,
    backup_retention_days: Option<i64>,
    hours: i64,
    encrypted: bool,
}

#[utoipa::path(
    patch,
    path = "/admin/settings",
    operation_id = "updateSettings",
    request_body = Config,
    responses((status = 200, body = Success))
)]
pub(super) async fn settings(State(app): State<App>, u: User, Json(req): Json<Config>) -> Reply {
    u.admin()?;
    if let Some(l) = &req.locale {
        super::status::validate_locale(l)?;
    }
    if req
        .video_position
        .as_deref()
        .is_some_and(|v| !matches!(v, "first" | "last"))
        || req
            .backup_retention_days
            .is_some_and(|v| !(1..=3650).contains(&v))
    {
        return Err(bad("请检查视频位置和保留天数"));
    }
    if !(1..=8760).contains(&req.hours) {
        return Err(bad("请输入 1 到 8760 小时"));
    }
    let _gate = app.gate.lock().await;
    u.check()?;
    let mut tx = app.transaction().await?;
    if u.encrypted != req.encrypted {
        if app.cdn.enabled() {
            return Err(conflict("请先关闭 CDN"));
        }
        let in_use: i64 = sqlx::query_scalar(
            "SELECT fixed OR EXISTS(SELECT 1 FROM imports WHERE state='open') FROM settings",
        )
        .fetch_one(&mut *tx)
        .await?;
        if in_use != 0 {
            return Err(conflict("已有媒体或正在导入，不能更改存储模式"));
        }
    }
    sqlx::query("UPDATE settings SET locale=coalesce(?,locale),video_position=coalesce(?,video_position),backup_retention_days=coalesce(?,backup_retention_days),hours=?,encrypted=?")
.bind(req.locale).bind(req.video_position).bind(req.backup_retention_days)
        .bind(req.hours)
        .bind(req.encrypted)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    if u.encrypted != req.encrypted {
        for user in app.sessions.write().await.drain().map(|(_, v)| v) {
            user.cancel.cancel()
        }
    }
    ok()
}
