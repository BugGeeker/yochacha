use crate::auth::{Account, Credentials, Session, Step, User, cookie, digest, validate};
use crate::http::error::{Error, Reply, Result, Success, bad, denied, expired, ok};
use crate::jobs;
use crate::state::{App, now};
use axum::Json;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde_json::json;
use sqlx::Row;
use tokio_util::sync::CancellationToken;
use yo_crypto as crypto;
use zeroize::Zeroizing;

#[utoipa::path(
    post,
    path = "/vault/unlock",
    operation_id = "unlock",
    request_body = Credentials,
    responses((status = 200, body = Account))
)]
pub(super) async fn unlock(
    app: State<App>,
    h: HeaderMap,
    c: Json<Credentials>,
) -> Result<Response> {
    login(app, h, c).await
}

pub(crate) async fn attempt(app: &App, name: &str) -> Result<()> {
    let mut a = app.attempts.lock().await;
    if a.len() > 5000 {
        return Err(Error(StatusCode::TOO_MANY_REQUESTS, "请稍后登录"));
    }
    let times = a.entry(name.to_ascii_lowercase()).or_default();
    times.retain(|t| *t > now() - 60);
    if times.len() >= 10 {
        return Err(Error(StatusCode::TOO_MANY_REQUESTS, "请稍后重试"));
    }
    times.push(now());
    Ok(())
}

#[utoipa::path(
    post,
    path = "/sessions",
    operation_id = "login",
    request_body = Credentials,
    responses((status = 200, body = Account))
)]
pub(super) async fn login(
    State(app): State<App>,
    h: HeaderMap,
    Json(c): Json<Credentials>,
) -> Result<Response> {
    validate(&c)?;
    attempt(&app, &c.username).await?;
    let error = || bad("用户名或密码不正确");
    let r = sqlx::query(
        "SELECT users.*,settings.encrypted FROM users CROSS JOIN settings WHERE username=?",
    )
    .bind(&c.username)
    .fetch_optional(&app.db)
    .await?
    .ok_or_else(error)?;
    let uid: String = r.get("id");
    let encrypted: bool = r.get("encrypted");
    let wrapped: Option<Vec<u8>> = r.get("wrapped");
    let salt: Option<Vec<u8>> = r.get("salt");
    let hash: String = r.get("hash");
    let pass = Zeroizing::new(c.password);
    let _slot = app.kdf.acquire().await.unwrap();
    let key = tokio::task::spawn_blocking(move || -> Result<_> {
        if !crypto::verify(&pass, &hash) {
            return Err(error());
        }
        if let Some(salt) = salt.filter(|_| encrypted) {
            Ok(Some(crypto::derive(&pass, &salt)?))
        } else {
            Ok(None)
        }
    })
    .await;
    // 首次初始化还没有派生盐。
    let mut user = User {
        id: uid.clone(),
        username: r.get("username"),
        locale: r.get("locale"),
        admin: r.get("admin"),
        encrypted,
        step: Step::Ready,
        master: None,
        secret: None,
        until: now() + 43200,
        cancel: CancellationToken::new(),
        filters: Default::default(),
        pending: None,
        token: String::new(),
    };
    let k = key??;
    if r.get::<bool, _>("first_login") {
        user.step = Step::ChangePassword
    } else if encrypted {
        if let Some(w) = wrapped {
            let m = crypto::unwrap_key(
                k.as_ref().ok_or_else(denied)?,
                &format!("password/{uid}"),
                &w,
            )?;
            user.secret = Some(crypto::unwrap_key(
                &m,
                &format!("private/{uid}"),
                &r.get::<Vec<u8>, _>("private_key"),
            )?);
            user.master = Some(m);
            if !r.get::<bool, _>("verified") {
                user.step = Step::VerifyRecovery
            }
        } else {
            user.step = Step::SetupKey
        }
    }
    let _gate = app.gate.lock().await;
    let current:i64=sqlx::query_scalar("SELECT count(*) FROM users CROSS JOIN settings WHERE users.id=? AND users.epoch=? AND settings.encrypted=?").bind(&uid).bind(r.get::<i64,_>("epoch")).bind(encrypted).fetch_one(&app.db).await?;
    if current != 1 {
        return Err(expired());
    }
    let token = crypto::encode(&crypto::random());
    user.token = digest(&token);
    let reply = user.describe();
    let mut sessions = app.sessions.write().await;
    if let Some(old) = cookie(&h, app.secure).and_then(|t| sessions.remove(&t)) {
        old.cancel.cancel()
    }
    sessions.insert(user.token.clone(), user);
    drop(sessions);
    app.attempts
        .lock()
        .await
        .remove(&c.username.to_ascii_lowercase());

    Ok((
        [(
            header::SET_COOKIE,
            session_cookie(app.secure, &token, 43200),
        )],
        Json(reply),
    )
        .into_response())
}

#[utoipa::path(
    delete,
    path = "/sessions/current",
    operation_id = "logout",
    responses((status = 200, body = Success))
)]
pub(super) async fn logout(State(app): State<App>, h: HeaderMap) -> Result<Response> {
    if let Some(t) = cookie(&h, app.secure)
        && let Some(u) = app.sessions.write().await.remove(&t)
    {
        u.cancel.cancel()
    }
    Ok((
        [(header::SET_COOKIE, session_cookie(app.secure, "", 0))],
        Json(json!({"ok":true})),
    )
        .into_response())
}

pub async fn revoke(app: &App, uid: &str) {
    app.sessions.write().await.retain(|_, u| {
        if u.id == uid {
            u.cancel.cancel();
            false
        } else {
            true
        }
    });
    let mut grants = app.grants.write().await;
    grants.retain(|_, g| {
        if g.owner == uid {
            g.cancel.cancel();
            false
        } else {
            true
        }
    });
    drop(grants);
    if sqlx::query("UPDATE jobs SET state='waiting' WHERE state IN ('running','pending') AND asset IN (SELECT id FROM assets WHERE owner=?)").bind(uid).execute(&app.db).await.is_err(){tracing::warn!("等待授权状态将在下次调度时修正")}
}

#[utoipa::path(
    post,
    path = "/vault/lock",
    operation_id = "lock",
    responses((status = 200, body = Success))
)]
pub(super) async fn lock(State(app): State<App>, Session(u): Session) -> Reply {
    let _gate = app.gate.lock().await;
    sqlx::query("UPDATE users SET epoch=epoch+1 WHERE id=?")
        .bind(&u.id)
        .execute(&app.db)
        .await?;
    revoke(&app, &u.id).await;
    ok()
}

pub async fn reap(app: App) {
    loop {
        tokio::time::sleep(std::time::Duration::from_secs(5)).await;
        if app.db.is_closed() {
            return;
        }
        let _running = app.backup.access.read().await;
        if app.backup.paused() {
            continue;
        }
        app.sessions.write().await.retain(|_, s| {
            if s.pending.as_ref().is_some_and(|c| c.until <= now()) {
                s.pending = None;
            }
            if s.check().is_err() {
                s.cancel.cancel();
                false
            } else {
                true
            }
        });
        jobs::expire(&app).await;
        if sqlx::query("DELETE FROM zip_downloads WHERE expires<=?")
            .bind(now())
            .execute(&app.db)
            .await
            .is_err()
        {
            tracing::warn!("下载清单清理失败");
        }
        app.attempts
            .lock()
            .await
            .retain(|_, times| times.last().is_some_and(|t| *t > now() - 60));
    }
}

fn session_cookie(secure: bool, token: &str, age: u32) -> String {
    let (prefix, flag) = if secure {
        ("__Host-", "; Secure")
    } else {
        ("", "")
    };
    format!("{prefix}yo_session={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age={age}{flag}")
}
