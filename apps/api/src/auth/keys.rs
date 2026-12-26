use crate::auth::{RecoveryKey, Session, Step, attempt, password_valid, revoke};
use crate::http::error::{Reply, Result, Success, bad, conflict, denied, expired, ok};
use crate::state::App;
use axum::Json;
use axum::extract::State;
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use sqlx::Row;
use yo_crypto as crypto;
use yo_crypto::Key;
use zeroize::Zeroizing;

#[derive(Deserialize, utoipa::ToSchema)]
pub(super) struct Password {
    password: String,
}

#[utoipa::path(
    post,
    path = "/me/password",
    operation_id = "changePassword",
    request_body = Password,
    responses((status = 200, body = Success))
)]
pub(super) async fn change(
    State(app): State<App>,
    Session(u): Session,
    Json(req): Json<Password>,
) -> Reply {
    if u.step != Step::ChangePassword {
        return Err(denied());
    }
    password_valid(&req.password)?;
    let old: String = sqlx::query_scalar("SELECT hash FROM users WHERE id=?")
        .bind(&u.id)
        .fetch_one(&app.db)
        .await?;
    let pwd = Zeroizing::new(req.password);
    let new = app
        .kdf
        .run(move || -> Result<String> {
            if crypto::verify(&pwd, &old) {
                return Err(bad("请设置不同于初始密码的新密码"));
            }
            Ok(crypto::password_hash(&pwd)?)
        })
        .await?;
    let _gate = app.gate.lock().await;
    u.check()?;
    let mut tx = app.transaction().await?;
    sqlx::query("UPDATE users SET hash=?,first_login=0,epoch=epoch+1 WHERE id=? AND first_login=1")
        .bind(new)
        .bind(&u.id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    revoke(&app, &u.id).await;
    ok()
}

#[utoipa::path(
    post,
    path = "/vault/setup",
    operation_id = "initializeKey",
    request_body = Password,
    responses((status = 200, body = RecoveryKey))
)]
pub(super) async fn init(
    State(app): State<App>,
    Session(u): Session,
    Json(req): Json<Password>,
) -> Reply<RecoveryKey> {
    if !matches!(u.step, Step::SetupKey | Step::VerifyRecovery) {
        return Err(denied());
    }
    let old: String = sqlx::query_scalar("SELECT hash FROM users WHERE id=?")
        .bind(&u.id)
        .fetch_one(&app.db)
        .await?;
    let salt = crypto::random();
    let salt2 = salt.clone();
    let pw = Zeroizing::new(req.password);
    let k = app
        .kdf
        .run(move || -> Result<Key> {
            if !crypto::verify(&pw, &old) {
                return Err(bad("密码错误"));
            }
            Ok(crypto::derive(&pw, &*salt2)?)
        })
        .await?;
    let m = crypto::random();
    let secret = crypto::random();
    let recovery = crypto::random();
    let _gate = app.gate.lock().await;
    u.check()?;
    let uid = &u.id;
    let mut tx = app.transaction().await?;
    let count=sqlx::query("UPDATE users SET salt=?,wrapped=?,recovery=?,public_key=?,private_key=?,epoch=epoch+1 WHERE id=? AND verified=0")
 .bind(salt.as_slice()).bind(crypto::seal(&k,&format!("password/{uid}"),&*m)?)
 .bind(crypto::seal(&recovery,&format!("recovery/{uid}"),&*m)?)
 .bind(crypto::public(&secret).to_vec()).bind(crypto::seal(&m,&format!("private/{uid}"),&*secret)?).bind(uid).execute(&mut *tx).await?.rows_affected();
    if count != 1 {
        return Err(conflict("密钥已经初始化"));
    }
    tx.commit().await?;
    app.login_limits.forget(uid);
    let mut sessions = app.sessions.write().await;
    sessions.retain(|token, s| {
        if s.id == *uid && token != &u.token {
            s.cancel.cancel();
            false
        } else {
            true
        }
    });
    let s = sessions.get_mut(&u.token).ok_or_else(expired)?;
    s.step = Step::VerifyRecovery;
    s.master = Some(m);
    s.secret = Some(secret);
    Ok(Json(RecoveryKey {
        recovery: crypto::encode(&recovery),
    }))
}

#[derive(Deserialize, utoipa::ToSchema)]
pub(super) struct Recovery {
    pub(super) recovery: String,
}

#[utoipa::path(
    post,
    path = "/vault/verify-recovery",
    operation_id = "verifyRecovery",
    request_body = Recovery,
    responses((status = 200, body = Success))
)]
pub(super) async fn confirm(
    State(app): State<App>,
    Session(u): Session,
    Json(req): Json<Recovery>,
) -> Result<Response> {
    if u.step != Step::VerifyRecovery {
        return Err(denied());
    }
    let _gate = app.gate.lock().await;
    u.check()?;
    // A concurrent confirmation may already have completed while we waited.
    if !app
        .sessions
        .read()
        .await
        .get(&u.token)
        .is_some_and(|s| s.step == Step::VerifyRecovery)
    {
        return Err(denied());
    }
    let wrapped: Vec<u8> = sqlx::query_scalar("SELECT recovery FROM users WHERE id=?")
        .bind(&u.id)
        .fetch_one(&app.db)
        .await?;
    let key = crypto::unwrap_key(
        &crypto::decode(&req.recovery)?,
        &format!("recovery/{}", u.id),
        &wrapped,
    )?;
    if &key != u.master()? {
        return Err(denied());
    }
    // Verification and the replacement login must succeed or roll back together.
    let mut tx = app.transaction().await?;
    u.check()?;
    sqlx::query("UPDATE users SET verified=1 WHERE id=?")
        .bind(&u.id)
        .execute(&mut *tx)
        .await?;
    let mut ready = u.clone();
    ready.step = Step::Ready;
    let cookie = super::persistence::issue(&app, &mut ready, Some(u.token.clone()), tx).await?;
    let mut response = ([(axum::http::header::SET_COOKIE, cookie)], ok()?).into_response();
    super::session::remember(&app, &u.id, &u.username, None, &mut response);
    Ok(response)
}

#[derive(Deserialize, utoipa::ToSchema)]
pub(super) struct Reset {
    username: String,
    password: String,
    pub(super) recovery: String,
}

#[utoipa::path(
    post,
    path = "/vault/recover",
    operation_id = "recover",
    request_body = Reset,
    responses((status = 200, body = Success))
)]
pub(super) async fn recover(State(app): State<App>, Json(req): Json<Reset>) -> Reply {
    password_valid(&req.password)?;
    let invalid = || bad("请核对用户名和恢复密钥，使用最近一次验证过的备份");
    if req.username.is_empty() || req.username.len() > 80 {
        return Err(invalid());
    }
    attempt(&app, &format!("recovery/{}", req.username)).await?;
    let r = sqlx::query("SELECT id,recovery,epoch FROM users WHERE username=? AND verified=1")
        .bind(&req.username)
        .fetch_optional(&app.db)
        .await?
        .ok_or_else(invalid)?;
    let uid: String = r.get("id");
    let m = crypto::unwrap_key(
        &crypto::decode(&req.recovery).map_err(|_| invalid())?,
        &format!("recovery/{uid}"),
        &r.get::<Vec<u8>, _>("recovery"),
    )
    .map_err(|_| invalid())?;
    let (hash, salt, k) = app
        .kdf
        .run(move || -> Result<_> {
            let salt = crypto::random();
            let pw = Zeroizing::new(req.password);
            Ok((
                crypto::password_hash(&pw)?,
                salt.clone(),
                crypto::derive(&pw, &*salt)?,
            ))
        })
        .await?;
    let _gate = app.gate.lock().await;
    let mut tx = app.transaction().await?;
    let n = sqlx::query(
        "UPDATE users SET hash=?,salt=?,wrapped=?,epoch=epoch+1 WHERE id=? AND epoch=?",
    )
    .bind(hash)
    .bind(salt.as_slice())
    .bind(crypto::seal(&k, &format!("password/{uid}"), &*m)?)
    .bind(&uid)
    .bind(r.get::<i64, _>("epoch"))
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if n == 0 {
        return Err(expired());
    }
    tx.commit().await?;
    revoke(&app, &uid).await;
    ok()
}
