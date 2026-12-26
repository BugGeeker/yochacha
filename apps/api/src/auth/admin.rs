use crate::auth::{Credentials, User, hashed, validate};
use crate::http::error::{Reply, Result, Success, bad, conflict, ok};
use crate::state::{App, id};
use axum::Json;
use axum::extract::{Path, State};
use serde::Deserialize;
use sqlx::Row;

#[derive(utoipa::ToSchema, serde::Serialize)]
pub(super) struct Users {
    items: Vec<Member>,
}

#[derive(utoipa::ToSchema, serde::Serialize)]
struct Member {
    id: String,
    username: String,
    admin: bool,
    pending: bool,
    #[serde(rename = "fnosImport", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    fnos_import: Option<bool>,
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
    let mut tx = app.transaction().await?;
    sqlx::query("INSERT INTO users(id,username,hash,admin,first_login) VALUES(?,?,?,0,1)")
        .bind(id())
        .bind(req.username)
        .bind(hash)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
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
    let users = sqlx::query(
        "SELECT id,username,admin,first_login,fnos_import FROM users ORDER BY admin DESC,username",
    )
    .fetch_all(&app.db)
    .await?;
    Ok(Json(Users {
        items: users
            .iter()
            .map(|r| Member {
                id: r.get("id"),
                username: r.get("username"),
                admin: r.get("admin"),
                fnos_import: crate::imports::fnos::enabled()
                    .then(|| r.get::<bool, _>("admin") || r.get("fnos_import")),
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
    clean_import_titles: Option<bool>,
    auto_hide_gallery: Option<bool>,
    privacy_action: Option<super::status::PrivacyAction>,
    backup_retention_days: Option<i64>,
    performance: Option<crate::jobs::Performance>,
    workers: Option<i64>,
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
    if req.workers.is_some_and(|n| !(1..=8).contains(&n)) {
        return Err(bad("并发上限须为 1 到 8"));
    }
    if !(1..=8760).contains(&req.hours) {
        return Err(bad("请输入 1 到 8760 小时"));
    }
    let _gate = app.gate.lock().await;
    u.check()?;
    let mut tx = app.transaction().await?;
    if u.encrypted != req.encrypted {
        sqlx::query("DELETE FROM login_sessions")
            .execute(&mut *tx)
            .await?;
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
        if sqlx::query_scalar::<_, bool>("SELECT EXISTS(SELECT 1 FROM directory_images)")
            .fetch_one(&mut *tx)
            .await?
        {
            return Err(conflict("请先移除所有头像和背景图，再切换存储模式"));
        }
    }
    let (mode, n) = sqlx::query_as::<_, (crate::jobs::Performance, i64)>(
        "UPDATE settings SET performance=coalesce(?,performance),workers=coalesce(?,workers),
         locale=coalesce(?,locale),video_position=coalesce(?,video_position),
         clean_import_titles=coalesce(?,clean_import_titles),
         auto_hide_gallery=coalesce(?,auto_hide_gallery),
         privacy_action=coalesce(?,privacy_action),
         backup_retention_days=coalesce(?,backup_retention_days),hours=?,encrypted=?
         RETURNING performance,workers",
    )
    .bind(req.performance)
    .bind(req.workers)
    .bind(req.locale)
    .bind(req.video_position)
    .bind(req.clean_import_titles)
    .bind(req.auto_hide_gallery)
    .bind(req.privacy_action)
    .bind(req.backup_retention_days)
    .bind(req.hours)
    .bind(req.encrypted)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    app.resources.configure(mode, n);
    if u.encrypted != req.encrypted {
        for user in app.sessions.write().await.drain().map(|(_, v)| v) {
            user.cancel.cancel()
        }
    }
    ok()
}

#[derive(Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct MemberRename {
    username: String,
    new_username: String,
    current_password: String,
}

#[derive(Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct MemberDelete {
    username: String,
    current_password: String,
}

// Recheck the displayed identity under the write lock. A stale dialog must
// never change a different account that has since claimed the same name.
pub(crate) async fn member_tx(
    app: &App,
    id: &str,
    username: &str,
) -> Result<crate::state::WriteTx> {
    let mut tx = app.transaction().await?;
    let valid: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM users WHERE id=? AND username=? COLLATE BINARY AND admin=0)",
    )
    .bind(id)
    .bind(username)
    .fetch_one(&mut *tx)
    .await?;
    if !valid {
        return Err(conflict("成员已变更或为管理员，请刷新列表"));
    }
    Ok(tx)
}

#[utoipa::path(
    patch,
    path = "/admin/users/{id}",
    operation_id = "renameMember",
    params(("id" = String, Path)),
    request_body = MemberRename,
    responses((status = 200, body = Success))
)]
pub(super) async fn rename_member(
    State(app): State<App>,
    u: User,
    Path(id): Path<String>,
    Json(req): Json<MemberRename>,
) -> Reply {
    u.admin()?;
    super::username_valid(&req.new_username)?;
    if req.new_username == req.username {
        return Err(bad("新用户名与当前用户名相同"));
    }
    super::security::verify_password(&app, &u, req.current_password).await?;
    let _gate = app.gate.lock().await;
    u.check()?;
    let mut tx = member_tx(&app, &id, &req.username).await?;
    sqlx::query("UPDATE users SET username=?,epoch=epoch+1 WHERE id=?")
        .bind(req.new_username)
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    super::revoke(&app, &id).await;
    ok()
}

#[utoipa::path(
    delete,
    path = "/admin/users/{id}",
    operation_id = "deleteMember",
    params(("id" = String, Path)),
    request_body = MemberDelete,
    responses((status = 200, body = Success))
)]
pub(super) async fn delete_member(
    State(app): State<App>,
    u: User,
    Path(id): Path<String>,
    Json(req): Json<MemberDelete>,
) -> Reply {
    u.admin()?;
    super::security::verify_password(&app, &u, req.current_password).await?;
    let _gate = app.gate.lock().await;
    u.check()?;
    let mut tx = member_tx(&app, &id, &req.username).await?;
    let occupied: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM assets WHERE owner=?1)
      OR EXISTS(SELECT 1 FROM collections WHERE owner=?1)
      OR EXISTS(SELECT 1 FROM imports WHERE owner=?1 AND state='open')",
    )
    .bind(&id)
    .fetch_one(&mut *tx)
    .await?;
    if occupied {
        return Err(conflict("请先清空该成员的媒体和作品集，并结束导入"));
    }
    for statement in [
        "DELETE FROM shares WHERE recipient=?",
        "DELETE FROM tags WHERE owner=?",
        "DELETE FROM creators WHERE owner=?",
        "DELETE FROM studios WHERE owner=?",
        "DELETE FROM imports WHERE owner=?",
        "DELETE FROM users WHERE id=? AND admin=0",
    ] {
        sqlx::query(statement).bind(&id).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    super::revoke(&app, &id).await;
    ok()
}
