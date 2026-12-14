use crate::auth::{Credentials, hashed, validate};
use crate::http::error::{Reply, Success, bad, ok};
use crate::state::{App, id};
use axum::Json;
use axum::extract::State;
use serde::Deserialize;

#[derive(Deserialize, utoipa::ToSchema)]
pub(super) struct Setup {
    token: String,
    locale: Option<String>,
    encrypted: bool,
    #[serde(flatten)]
    account: Credentials,
}

#[utoipa::path(
    post,
    path = "/setup",
    operation_id = "setup",
    request_body = Setup,
    responses((status = 200, body = Success))
)]
pub(super) async fn setup(State(app): State<App>, Json(req): Json<Setup>) -> Reply {
    if app.setup.as_deref() != Some(req.token.as_str()) {
        return Err(bad("初始化凭据不正确"));
    }
    validate(&req.account)?;
    let locale = req.locale.as_deref().unwrap_or("en-US");
    super::status::validate_locale(locale)?;
    require_tools().await?;
    let hash = hashed(&app, req.account.password).await?;
    let mut tx = app.transaction().await?;
    sqlx::query("INSERT INTO settings(id,encrypted,locale) VALUES(1,?,?)")
        .bind(req.encrypted)
        .bind(locale)
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO users(id,username,hash,admin,first_login) VALUES(?,?,?,1,0)")
        .bind(id())
        .bind(req.account.username)
        .bind(hash)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    if let Some(path) = &app.setup_file {
        let _ = tokio::fs::remove_file(path).await;
    }
    ok()
}

pub(crate) async fn require_tools() -> crate::http::error::Result<()> {
    if !yo_media::missing_tools().await.is_empty() {
        return Err(bad("请补齐媒体工具后重新检测"));
    }
    Ok(())
}
