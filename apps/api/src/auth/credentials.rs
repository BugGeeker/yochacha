use crate::http::error::{Result, bad};
use crate::state::App;
use serde::Deserialize;
use yo_crypto as crypto;
use zeroize::Zeroizing;

#[derive(Deserialize, utoipa::ToSchema)]
pub(super) struct Credentials {
    pub(super) username: String,
    pub(super) password: String,
}

pub(super) fn validate(c: &Credentials) -> Result<()> {
    username_valid(&c.username)?;
    password_valid(&c.password)
}

pub(super) fn username_valid(name: &str) -> Result<()> {
    if name.trim() != name
        || name.is_empty()
        || name.len() > 80
        || name.chars().any(char::is_control)
    {
        return Err(bad("请输入有效用户名"));
    }
    Ok(())
}

pub(super) fn password_valid(s: &str) -> Result<()> {
    if !(1..=256).contains(&s.chars().count()) {
        Err(bad("密码长度须为 1 到 256 个字符"))
    } else {
        Ok(())
    }
}

pub(super) async fn hashed(app: &App, pass: String) -> Result<String> {
    let _slot = app.kdf.acquire().await.unwrap();
    Ok(tokio::task::spawn_blocking(move || crypto::password_hash(&Zeroizing::new(pass))).await??)
}
