use crate::auth::{Recovery, RecoveryKey, User, attempt, password_valid, revoke, username_valid};
use crate::http::error::{Error, Reply, Result, Success, bad, conflict, denied, expired, ok};
use crate::state::{App, now};
use axum::Json;
use axum::extract::State;
use serde::Deserialize;
use sqlx::Row;
use std::sync::Arc;
use yo_crypto as crypto;
use yo_crypto::Key;
use zeroize::Zeroizing;

pub(super) async fn verify_password(app: &App, u: &User, current_password: String) -> Result<i64> {
    password_valid(&current_password)?;
    attempt(app, &format!("security/{}", u.id)).await?;
    let (hash, epoch): (String, i64) = sqlx::query_as("SELECT hash,epoch FROM users WHERE id=?")
        .bind(&u.id)
        .fetch_one(&app.db)
        .await?;
    let current = Zeroizing::new(current_password);
    let valid = app
        .kdf
        .run(move || Ok(crypto::verify(&current, &hash)))
        .await?;
    if !valid {
        return Err(bad("当前密码不正确"));
    }

    Ok(epoch)
}

#[derive(Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Rename {
    username: String,
    current_password: String,
}

#[utoipa::path(
    patch,
    path = "/me/username",
    operation_id = "renameUser",
    request_body = Rename,
    responses((status = 200, body = Success))
)]
pub(super) async fn rename(State(app): State<App>, u: User, Json(req): Json<Rename>) -> Reply {
    username_valid(&req.username)?;
    if req.username == u.username {
        return Err(bad("新用户名与当前用户名相同"));
    }
    let epoch = verify_password(&app, &u, req.current_password).await?;
    // 登录和恢复也在 gate 内核对 epoch，避免旧凭据在改名后创建会话。
    let _gate = app.gate.lock().await;
    u.check()?;
    let mut tx = app.transaction().await?;
    let updated = sqlx::query("UPDATE users SET username=?,epoch=epoch+1 WHERE id=? AND epoch=?")
        .bind(&req.username)
        .bind(&u.id)
        .bind(epoch)
        .execute(&mut *tx)
        .await
        .map_err(|err| {
            if err
                .as_database_error()
                .is_some_and(|e| e.is_unique_violation())
            {
                conflict("该用户名已被使用")
            } else {
                Error::from(err)
            }
        })?;
    if updated.rows_affected() != 1 {
        return Err(expired());
    }
    tx.commit().await?;
    revoke(&app, &u.id).await;
    ok()
}

#[derive(Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct Update {
    current_password: String,
    password: String,
    #[serde(default)]
    rotate_recovery: bool,
}

// 仅在发起操作的会话内暂存待提交的验证记录和密钥封装。
pub(super) struct Change {
    epoch: i64,
    hash: String,
    salt: Option<Key>,
    wrapped: Option<Vec<u8>>,
    recovery: Option<Vec<u8>>,
    pub(super) until: i64,
}

#[utoipa::path(
    post,
    path = "/me/security",
    operation_id = "updateSecurity",
    request_body = Update,
    responses((status = 200, body = SecurityResult))
)]
pub(super) async fn update(
    State(app): State<App>,
    u: User,
    Json(req): Json<Update>,
) -> Result<Json<SecurityResult>> {
    password_valid(&req.current_password)?;
    password_valid(&req.password)?;
    if req.rotate_recovery && !u.encrypted {
        return Err(denied());
    }
    attempt(&app, &format!("security/{}", u.id)).await?;
    let row = sqlx::query("SELECT hash,salt,wrapped,epoch FROM users WHERE id=?")
        .bind(&u.id)
        .fetch_one(&app.db)
        .await?;
    let old: String = row.get("hash");
    let salt: Option<Vec<u8>> = row.get("salt");
    let wrapped: Option<Vec<u8>> = row.get("wrapped");
    let epoch = row.get("epoch");
    let current = Zeroizing::new(req.current_password);
    let next = Zeroizing::new(req.password);
    let uid = u.id.clone();
    let (change, backup) = app
        .kdf
        .run(move || -> Result<_> {
            if !crypto::verify(&current, &old) {
                return Err(bad("当前密码不正确"));
            }
            if current == next {
                return Err(bad("新密码需与当前密码不同"));
            }
            // 尚未入库的实例可能暂时关闭了加密。已有封装也必须跟随密码更新。
            let (new_salt, new_wrapped, recovery, backup) = match (salt, wrapped) {
                (Some(salt), Some(wrapped)) => {
                    let context = format!("password/{uid}");
                    let master =
                        crypto::unwrap_key(&crypto::derive(&current, &salt)?, &context, &wrapped)?;
                    let new_salt = crypto::random();
                    let key = crypto::derive(&next, &*new_salt)?;
                    let new_wrapped = crypto::seal(&key, &context, &*master)?;
                    let backup = req.rotate_recovery.then(crypto::random);
                    let recovery = backup
                        .as_ref()
                        .map(|key| crypto::seal(key, &format!("recovery/{uid}"), &*master))
                        .transpose()?;
                    (Some(new_salt), Some(new_wrapped), recovery, backup)
                }
                (None, None) if !u.encrypted => (None, None, None, None),
                _ => return Err(conflict("无法读取原密钥，密码未更改")),
            };
            Ok((
                Change {
                    epoch,
                    hash: crypto::password_hash(&next)?,
                    salt: new_salt,
                    wrapped: new_wrapped,
                    recovery,
                    until: now() + 600,
                },
                backup,
            ))
        })
        .await?;
    let gate = app.gate.lock().await;
    u.check()?;
    if let Some(key) = backup {
        let mut sessions = app.sessions.write().await;
        sessions.get_mut(&u.token).ok_or_else(expired)?.pending = Some(Arc::new(change));
        return Ok(Json(SecurityResult::Verification(RecoveryKey {
            recovery: crypto::encode(&key),
        })));
    }
    apply(&app, &u, &change, gate).await?;
    Ok(Json(SecurityResult::Saved(Success { ok: true })))
}

#[utoipa::path(
    post,
    path = "/me/security/confirm",
    operation_id = "confirmSecurity",
    request_body = Recovery,
    responses((status = 200, body = Success))
)]
pub(super) async fn confirm(State(app): State<App>, u: User, Json(req): Json<Recovery>) -> Reply {
    let gate = app.gate.lock().await;
    u.check()?;
    let change = app
        .sessions
        .read()
        .await
        .get(&u.token)
        .and_then(|s| s.pending.clone())
        .filter(|c| c.until > now())
        .ok_or_else(|| conflict("没有待验证的更改或已过期，请重新设置"))?;
    let invalid = || bad("新恢复密钥不匹配，请核对备份");
    let master = crypto::unwrap_key(
        &crypto::decode(&req.recovery).map_err(|_| invalid())?,
        &format!("recovery/{}", u.id),
        change.recovery.as_deref().ok_or_else(denied)?,
    )
    .map_err(|_| invalid())?;
    if &master != u.master()? {
        return Err(denied());
    }
    apply(&app, &u, &change, gate).await?;
    ok()
}

async fn apply(
    app: &App,
    u: &User,
    change: &Change,
    _gate: tokio::sync::MutexGuard<'_, ()>,
) -> Result<()> {
    let mut tx = app.transaction().await?;
    let n = sqlx::query(
        "UPDATE users SET hash=?,salt=?,wrapped=?,recovery=coalesce(?,recovery),epoch=epoch+1
        WHERE id=? AND epoch=?",
    )
    .bind(&change.hash)
    .bind(change.salt.as_ref().map(|s| s.as_slice()))
    .bind(&change.wrapped)
    .bind(&change.recovery)
    .bind(&u.id)
    .bind(change.epoch)
    .execute(&mut *tx)
    .await?;
    if n.rows_affected() != 1 {
        return Err(expired());
    }
    tx.commit().await?;
    revoke(app, &u.id).await;
    Ok(())
}

#[derive(utoipa::ToSchema, serde::Serialize)]
#[serde(untagged)]
pub(super) enum SecurityResult {
    Saved(Success),
    Verification(RecoveryKey),
}
