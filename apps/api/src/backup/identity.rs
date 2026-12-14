use crate::auth;
use crate::http::error::{Result, bad, denied};
use crate::state::App;
use axum::http::HeaderMap;
use yo_crypto as crypto;
use zeroize::Zeroizing;

pub(super) async fn actor(app: &App, h: &HeaderMap) -> Result<String> {
    if let Some(user) = auth::lookup(app, h).await {
        user.admin()?;
        if user.step != crate::auth::Step::Ready {
            return Err(denied());
        }
        return Ok(user.id);
    }
    if let Some(token) = &app.setup
        && h.get("x-setup-token").and_then(|s| s.to_str().ok()) == Some(token.as_str())
        && !sqlx::query_scalar::<_, bool>("SELECT EXISTS(SELECT 1 FROM settings)")
            .fetch_one(&app.db)
            .await?
    {
        return Ok("setup".into());
    }
    Err(denied())
}

pub(crate) async fn verify(app: &App, h: &HeaderMap, pass: String) -> Result<String> {
    let owner = actor(app, h).await?;
    if owner == "setup" {
        auth::require_tools().await?;
        return Ok(owner);
    }
    auth::attempt(app, &format!("backup/{owner}")).await?;
    let hash: String = sqlx::query_scalar("SELECT hash FROM users WHERE admin=1 AND id=?")
        .bind(&owner)
        .fetch_one(&app.db)
        .await?;
    let _permit = app.kdf.acquire().await.unwrap();
    let pass = Zeroizing::new(pass);
    if !tokio::task::spawn_blocking(move || crypto::verify(&pass, &hash)).await? {
        return Err(bad("管理员密码不正确"));
    }
    actor(app, h).await
}
