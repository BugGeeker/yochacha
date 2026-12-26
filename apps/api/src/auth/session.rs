use super::limits::{Block, Permit, shrink_after_peak, wait_response};
use super::{extract::raw_cookie, persistence};
use crate::auth::{Account, Credentials, Session, Step, User, cookie, validate};
use crate::http::error::{Error, Reply, Result, Success, bad, denied, expired, ok};
use crate::jobs;
use crate::state::{App, now};
use axum::Json;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde_json::json;
use sqlx::Row;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};
use tokio_util::sync::CancellationToken;
use yo_crypto as crypto;
use zeroize::Zeroizing;

const ATTEMPT_WINDOW: Duration = Duration::from_secs(60);
const MAX_ATTEMPT_KEYS: usize = 5000;

// Non-login checks must not consume or reset a browser's login allowance.
fn prune_attempts(attempts: &mut std::collections::HashMap<String, Vec<Instant>>, time: Instant) {
    attempts.retain(|_, times| {
        times
            .last()
            .is_some_and(|t| time.duration_since(*t) < ATTEMPT_WINDOW)
    });
}

pub(crate) async fn attempt(app: &App, name: &str) -> Result<()> {
    let mut a = app.attempts.lock().await;
    let key = name.to_ascii_lowercase();
    let time = Instant::now();
    if a.len() >= MAX_ATTEMPT_KEYS && !a.contains_key(&key) {
        prune_attempts(&mut a, time);
        if a.len() >= MAX_ATTEMPT_KEYS {
            return Err(Error(StatusCode::TOO_MANY_REQUESTS, "请稍后登录"));
        }
    }
    let times = a.entry(key).or_default();
    times.retain(|t| time.duration_since(*t) < ATTEMPT_WINDOW);
    if times.len() >= 10 {
        return Err(Error(StatusCode::TOO_MANY_REQUESTS, "请稍后重试"));
    }
    times.push(time);
    Ok(())
}

#[derive(serde::Deserialize, utoipa::ToSchema)]
pub(super) struct LoginRequest {
    #[serde(flatten)]
    account: Credentials,
    #[serde(default, rename = "rememberMe")]
    remember_me: bool,
    // Give tabs from before the upgrade a useful error instead of a JSON rejection.
    #[schema(required, value_type = super::pow::LoginProof)]
    proof: Option<super::pow::LoginProof>,
}

#[utoipa::path(
    post,
    path = "/sessions",
    operation_id = "login",
    request_body = LoginRequest,
    responses((status = 200, body = Account))
)]
pub(super) async fn login(
    State(app): State<App>,
    h: HeaderMap,
    Json(request): Json<LoginRequest>,
) -> Result<Response> {
    let c = request.account;
    validate(&c)?;
    let proof = request.proof.ok_or_else(|| bad("请刷新页面后再登录"))?;
    let solved = app.login_pow.consume(proof).await?;
    let permit = match app.login_limits.admit(&c.username, solved, &h, app.secure) {
        Ok(permit) => permit,
        Err(Block::Wait(delay)) => return Ok(wait_response(delay, false)),
        Err(Block::Upgrade(required)) => return Ok(app.login_pow.upgrade(required)),
        Err(Block::Full) => return Ok(wait_response(Duration::from_secs(5), true)),
    };
    authenticate(&app, h, c, permit, request.remember_me).await
}

fn rejected(delay: Duration) -> Result<Response> {
    if delay.is_zero() {
        return Err(bad("用户名或密码不正确"));
    }
    Ok(wait_response(delay, false))
}

enum PasswordCheck {
    Rejected(Duration),
    Verified(Permit, Option<crypto::Key>),
}

async fn authenticate(
    app: &App,
    h: HeaderMap,
    c: Credentials,
    permit: Permit,
    remembered: bool,
) -> Result<Response> {
    let Some(r) = sqlx::query(
        "SELECT users.*,settings.encrypted FROM users CROSS JOIN settings WHERE username=?",
    )
    .bind(&c.username)
    .fetch_optional(&app.db)
    .await?
    else {
        return rejected(permit.failed());
    };
    let uid: String = r.get("id");
    if !permit.matches_user(&uid) {
        return Err(expired());
    }
    let encrypted: bool = r.get("encrypted");
    let wrapped: Option<Vec<u8>> = r.get("wrapped");
    let salt: Option<Vec<u8>> = r.get("salt");
    let hash: String = r.get("hash");
    let pass = Zeroizing::new(c.password);
    let check = app
        .kdf
        .login(permit.device().is_some(), move || {
            if !crypto::verify(&pass, &hash) {
                return Ok(PasswordCheck::Rejected(permit.failed()));
            }
            let k = salt
                .filter(|_| encrypted)
                .map(|salt| crypto::derive(&pass, &salt))
                .transpose()?;
            Ok(PasswordCheck::Verified(permit, k))
        })
        .await?;
    let (permit, k) = match check {
        PasswordCheck::Rejected(delay) => return rejected(delay),
        PasswordCheck::Verified(permit, k) => (permit, k),
    };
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
        remembered,
        until: Default::default(),
        last_access: std::sync::Arc::new(now().into()),
        cancel: CancellationToken::new(),
        filters: Default::default(),
        pending: None,
        token: String::new(),
    };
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
    let cookie_header = persistence::issue(
        app,
        &mut user,
        cookie(&h, app.secure),
        app.transaction().await?,
    )
    .await?;
    let mut response =
        ([(header::SET_COOKIE, cookie_header)], Json(user.describe())).into_response();
    if user.step == Step::Ready {
        remember(app, &uid, &c.username, permit.device(), &mut response);
    }
    permit.success();
    Ok(response)
}

pub(super) fn remember(
    app: &App,
    uid: &str,
    name: &str,
    old: Option<&str>,
    response: &mut Response,
) {
    if let Some(cookie) = app.login_limits.remember(uid, name, app.secure, old) {
        response
            .headers_mut()
            .append(header::SET_COOKIE, cookie.parse().unwrap());
    }
}

#[utoipa::path(
    delete,
    path = "/sessions/current",
    operation_id = "logout",
    responses((status = 200, body = Success))
)]
pub(super) async fn logout(State(app): State<App>, h: HeaderMap) -> Result<Response> {
    let _gate = app.gate.lock().await;
    if let Some(t) = cookie(&h, app.secure) {
        let mut tx = app.transaction().await?;
        sqlx::query("DELETE FROM login_sessions WHERE token=?")
            .bind(&t)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        if let Some(u) = app.sessions.write().await.remove(&t) {
            u.cancel.cancel()
        }
    }
    Ok((
        [(header::SET_COOKIE, session_cookie(app.secure, "", 0))],
        Json(json!({"ok":true})),
    )
        .into_response())
}

#[derive(serde::Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct Renewal {
    session_id: String,
}

#[utoipa::path(post,path="/sessions/current/renew",operation_id="renewSession",
    request_body=Renewal,responses((status=200,body=Account)))]
pub(super) async fn renew(
    State(app): State<App>,
    h: HeaderMap,
    u: User,
    Json(req): Json<Renewal>,
) -> Result<Response> {
    // A delayed activity message from a different tab must not extend a new login.
    if !u.remembered || req.session_id != u.session_id() {
        return Err(denied());
    }
    let raw = raw_cookie(&h, app.secure).ok_or_else(expired)?;
    let _gate = app.gate.lock().await;
    // Waiting for the SQLite writer can cross the expiry boundary.
    let mut tx = app.transaction().await?;
    let time = now();
    u.check_at(time)?;
    let next: i64 = sqlx::query_scalar(
        "UPDATE login_sessions SET expires=max(expires,?)
         WHERE token=? AND remembered=1 AND expires>?
         AND epoch=(SELECT epoch FROM users WHERE id=login_sessions.owner)
         RETURNING expires",
    )
    .bind(time + persistence::YEAR)
    .bind(&u.token)
    .bind(time)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(expired)?;
    tx.commit().await?;
    u.until.fetch_max(next, Ordering::Relaxed);
    Ok((
        [(
            header::SET_COOKIE,
            session_cookie(app.secure, raw, next - time),
        )],
        Json(u.describe()),
    )
        .into_response())
}

pub async fn revoke(app: &App, uid: &str) {
    // Account updates delete persisted sessions in the same transaction via
    // revoke_login_sessions. Account deletion uses ON DELETE CASCADE.
    app.fnos.stop(uid).await;
    app.login_limits.forget(uid);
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
    let written = async {
        let mut tx = app.transaction().await?;
        sqlx::query("UPDATE jobs SET state='waiting' WHERE state IN ('running','pending') AND asset IN (SELECT id FROM assets WHERE owner=?)").bind(uid).execute(&mut *tx).await?;
        tx.commit().await?;
        Ok::<_, crate::http::error::Error>(())
    }.await;
    if written.is_err() {
        tracing::warn!("等待授权状态将在下次调度时修正")
    }
}

#[utoipa::path(
    post,
    path = "/vault/lock",
    operation_id = "lock",
    responses((status = 200, body = Success))
)]
pub(super) async fn lock(State(app): State<App>, Session(u): Session) -> Reply {
    let _gate = app.gate.lock().await;
    u.check()?;
    let mut tx = app.transaction().await?;
    sqlx::query("UPDATE users SET epoch=epoch+1 WHERE id=?")
        .bind(&u.id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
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
        // Do not cancel readers between a renewal commit and publishing the
        // updated deadline in the cache.
        let gate = app.gate.lock().await;
        app.sessions.write().await.retain(|_, s| {
            if s.pending.as_ref().is_some_and(|c| c.until <= now()) {
                s.pending = None;
            }
            // Do not retain idle decrypted keys for the lifetime of a remembered
            // browser. Active requests and event streams share the deadline.
            let idle = s.step == Step::Ready
                && s.pending.is_none()
                && std::sync::Arc::strong_count(&s.until) == 1
                && now() - s.last_access.load(Ordering::Relaxed) >= 3600;
            if idle || s.check().is_err() {
                s.cancel.cancel();
                false
            } else {
                true
            }
        });
        drop(gate);
        let cleaned = async {
            let mut tx = app.transaction().await?;
            sqlx::query("DELETE FROM login_sessions WHERE expires<=?")
                .bind(now())
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
            Ok::<_, crate::http::error::Error>(())
        }
        .await;
        if cleaned.is_err() {
            tracing::warn!("登录会话清理失败");
        }
        app.fnos.reap();
        app.login_limits.reap();
        app.login_pow.reap().await;
        jobs::expire(&app).await;
        #[cfg(all(target_os = "linux", target_env = "gnu"))]
        app.media_activity.maintain(&app).await;
        let cleaned = async {
            let mut tx = app.transaction().await?;
            sqlx::query("DELETE FROM zip_downloads WHERE expires<=?")
                .bind(now())
                .execute(&mut *tx)
                .await?;
            sqlx::query("DELETE FROM organize_receipts WHERE expires<=?")
                .bind(now())
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
            Ok::<_, crate::http::error::Error>(())
        }
        .await;
        if cleaned.is_err() {
            tracing::warn!("下载清单或整理回执清理失败");
        }
        let mut attempts = app.attempts.lock().await;
        prune_attempts(&mut attempts, Instant::now());
        shrink_after_peak(&mut attempts);
    }
}

pub(super) fn session_cookie(secure: bool, token: &str, age: i64) -> String {
    let (prefix, flag) = if secure {
        ("__Host-", "; Secure")
    } else {
        ("", "")
    };
    format!("{prefix}yo_session={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age={age}{flag}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{backup, bootstrap::open_library};
    use tokio::task::JoinSet;

    async fn library(secure: bool) -> (tempfile::TempDir, App) {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().to_owned();
        let backup = backup::Control::init(root.clone(), root.join("objects"), Default::default())
            .await
            .unwrap();
        let app = open_library(backup, secure).await.unwrap();
        (temp, app)
    }

    async fn fixture() -> (tempfile::TempDir, App) {
        let (temp, app) = library(false).await;
        // Any unexpected account lookup would now produce a database error.
        app.db.close().await;
        (temp, app)
    }

    #[tokio::test]
    async fn renewal_updates_existing_readers_and_cannot_revive_a_revoked_browser() {
        let (_temp, app) = library(true).await;
        sqlx::query("INSERT INTO settings(id,encrypted) VALUES(1,0)")
            .execute(&app.db)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO users(id,username,hash,admin,first_login) VALUES('u','owner',?,1,0)",
        )
        .bind(crypto::password_hash("fixture").unwrap())
        .execute(&app.db)
        .await
        .unwrap();
        let login_headers = async |remember_me: bool| {
            let request = LoginRequest {
                account: Credentials {
                    username: "owner".into(),
                    password: "fixture".into(),
                },
                remember_me,
                proof: Some(serde_json::from_value(app.login_pow.test_proof()).unwrap()),
            };
            let response = login(State(app.clone()), HeaderMap::new(), Json(request))
                .await
                .unwrap();
            let cookie = response.headers()[header::SET_COOKIE].to_str().unwrap();
            assert!(cookie.starts_with("__Host-yo_session="));
            assert!(cookie.contains("HttpOnly; SameSite=Strict;"));
            assert!(cookie.ends_with(if remember_me {
                "Max-Age=31536000; Secure"
            } else {
                "Max-Age=604800; Secure"
            }));
            let mut h = HeaderMap::new();
            h.insert(
                header::COOKIE,
                cookie.split(';').next().unwrap().parse().unwrap(),
            );
            h
        };
        let first = login_headers(true).await;
        let other = login_headers(false).await;
        let user = crate::auth::lookup(&app, &first).await.unwrap().unwrap();
        let subscriber = user.clone();
        let expiry = user.deadline();
        assert!(user.check_at(expiry - 1).is_ok());
        assert!(user.check_at(expiry).is_err());
        assert!(user.check_at(expiry + 1).is_err());
        let renewal = || {
            Json(Renewal {
                session_id: user.session_id(),
            })
        };
        user.until.store(now() + 60, Ordering::Relaxed);
        let _ = renew(State(app.clone()), first.clone(), user.clone(), renewal())
            .await
            .unwrap();
        assert!(subscriber.deadline() >= now() + persistence::YEAR - 1);
        // Expire the shared deadline while renewal is queued behind a writer.
        let writer = app.transaction().await.unwrap();
        let pending = renew(State(app.clone()), first.clone(), user.clone(), renewal());
        tokio::pin!(pending);
        tokio::select! {
            _ = &mut pending => panic!("renewal bypassed the writer"),
            _ = tokio::time::sleep(Duration::from_millis(40)) => {}
        }
        subscriber.until.store(now(), Ordering::Relaxed);
        writer.rollback().await.unwrap();
        assert_eq!(pending.await.unwrap_err().0, StatusCode::UNAUTHORIZED);
        subscriber.until.store(expiry, Ordering::Relaxed);
        let _ = logout(State(app.clone()), first.clone()).await.unwrap();
        assert!(subscriber.check().is_err());
        assert_eq!(
            renew(State(app.clone()), first.clone(), user.clone(), renewal())
                .await
                .unwrap_err()
                .0,
            StatusCode::UNAUTHORIZED
        );
        assert!(crate::auth::lookup(&app, &first).await.unwrap().is_none());
        let remaining = crate::auth::lookup(&app, &other).await.unwrap().unwrap();
        let _ = lock(State(app.clone()), Session(remaining)).await.unwrap();
        assert!(crate::auth::lookup(&app, &other).await.unwrap().is_none());
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT count(*) FROM login_sessions")
                .fetch_one(&app.db)
                .await
                .unwrap(),
            0
        );
    }

    #[tokio::test]
    async fn route_budgets_run_before_challenge_issuance_and_json_parsing() {
        use axum::{
            body::Body,
            http::{Method, Request},
        };
        use tower::ServiceExt;
        let (_temp, app) = fixture().await;
        let router = crate::http::router::build(&app);
        tokio::time::pause();
        for (method, path, burst) in [
            (Method::POST, "/api/sessions", 16),
            (Method::GET, "/api/sessions/challenge", 25),
        ] {
            for _ in 0..burst {
                assert!(
                    app.login_limits
                        .throttle(&method, path, &HeaderMap::new(), false)
                        .is_none()
                );
            }
            let request = Request::builder()
                .method(method)
                .uri(path)
                .header("x-yochacha", "1")
                .body(Body::empty())
                .unwrap();
            let response = router.clone().oneshot(request).await.unwrap();
            assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
            assert_eq!(response.headers()[header::RETRY_AFTER], "1");
            assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
        }
    }

    #[tokio::test]
    async fn concurrent_attempts_share_one_rolling_window() {
        let (_temp, app) = fixture().await;
        let mut tasks = JoinSet::new();
        let lock = app.attempts.lock().await;
        for i in 0..32 {
            let app = app.clone();
            let key = if i % 2 == 0 { "Example" } else { "example" };
            tasks.spawn(async move { attempt(&app, key).await });
        }
        tokio::task::yield_now().await;
        drop(lock);
        let mut admitted = 0;
        while let Some(result) = tasks.join_next().await {
            match result.unwrap() {
                Ok(()) => admitted += 1,
                Err(e) => assert_eq!(e.0, StatusCode::TOO_MANY_REQUESTS),
            }
        }
        assert_eq!(admitted, 10);
        let mut attempts = app.attempts.lock().await;
        let times = attempts.get_mut("example").unwrap();
        assert_eq!(times.len(), 10);
        // Exactly one reservation leaves the window. Rejections don't extend it.
        times[0] = Instant::now() - Duration::from_secs(60);
        drop(attempts);
        attempt(&app, "example").await.unwrap();
        assert_eq!(
            attempt(&app, "example").await.unwrap_err().0,
            StatusCode::TOO_MANY_REQUESTS
        );
    }

    #[tokio::test]
    async fn full_attempt_window_reclaims_expired_keys_on_admission() {
        let (_temp, app) = fixture().await;
        let mut attempts = app.attempts.lock().await;
        let now = Instant::now();
        for i in 0..MAX_ATTEMPT_KEYS {
            attempts.insert(i.to_string(), vec![now]);
        }
        drop(attempts);
        assert_eq!(
            attempt(&app, "new").await.unwrap_err().0,
            StatusCode::TOO_MANY_REQUESTS
        );
        app.attempts.lock().await.get_mut("0").unwrap()[0] = now - ATTEMPT_WINDOW;
        attempt(&app, "new").await.unwrap();
        assert_eq!(app.attempts.lock().await.len(), MAX_ATTEMPT_KEYS);
    }

    #[tokio::test]
    async fn marker_cannot_authenticate_or_clear_the_public_window() {
        let (_temp, app) = library(true).await;
        sqlx::query("INSERT INTO settings(id,encrypted) VALUES(1,0)")
            .execute(&app.db)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO users(id,username,hash,admin,first_login) VALUES('uid','Owner',?,1,0)",
        )
        .bind(crypto::password_hash("fixture").unwrap())
        .execute(&app.db)
        .await
        .unwrap();
        let sign_in = |headers, password: &str| {
            let request = LoginRequest {
                remember_me: false,
                account: Credentials {
                    username: "owner".into(),
                    password: password.to_owned(),
                },
                proof: Some(serde_json::from_value(app.login_pow.test_proof()).unwrap()),
            };
            login(State(app.clone()), headers, Json(request))
        };
        let device_only = |response: Response| {
            let cookie = response
                .headers()
                .get_all(header::SET_COOKIE)
                .iter()
                .filter_map(|h| h.to_str().ok())
                .find(|line| line.starts_with("__Host-yo_device="))
                .unwrap();
            let mut headers = HeaderMap::new();
            headers.insert(
                header::COOKIE,
                cookie.split(';').next().unwrap().parse().unwrap(),
            );
            headers
        };
        // Exhausting other credential checks cannot prevent or be cleared by login.
        app.attempts
            .lock()
            .await
            .insert("owner".into(), vec![Instant::now(); 10]);
        let first = device_only(sign_in(HeaderMap::new(), "fixture").await.unwrap());
        assert!(crate::auth::lookup(&app, &first).await.unwrap().is_none());
        for _ in 0..10 {
            assert!(
                app.login_limits
                    .begin("owner", crate::auth::pow::BASE)
                    .is_ok()
            );
        }
        assert_eq!(
            sign_in(first.clone(), "wrong").await.unwrap_err().0,
            StatusCode::BAD_REQUEST
        );
        let next = device_only(sign_in(first.clone(), "fixture").await.unwrap());
        assert_eq!(app.attempts.lock().await["owner"].len(), 10);
        assert_eq!(
            sign_in(first, "fixture").await.unwrap().status(),
            StatusCode::TOO_MANY_REQUESTS
        );
        let current = app.sessions.read().await.values().next().unwrap().clone();
        let _ = lock(State(app.clone()), Session(current)).await.unwrap();
        assert_eq!(
            sign_in(next, "fixture").await.unwrap().status(),
            StatusCode::TOO_MANY_REQUESTS
        );
        assert!(app.sessions.read().await.is_empty());
    }

    #[tokio::test]
    async fn pow_and_throttle_reject_before_account_lookup() {
        let (_temp, app) = fixture().await;
        let check = |proof| {
            let body = LoginRequest {
                remember_me: false,
                account: Credentials {
                    username: "example".into(),
                    password: "fixture".into(),
                },
                proof,
            };
            login(State(app.clone()), HeaderMap::new(), Json(body))
        };
        let proof = app.login_pow.test_proof();
        let read = || Some(serde_json::from_value(proof.clone()).unwrap());
        let other = crate::auth::LoginPow::default().test_proof();
        let foreign = Some(serde_json::from_value(other).unwrap());
        for invalid in [None, foreign] {
            assert_eq!(check(invalid).await.unwrap_err().0, StatusCode::BAD_REQUEST);
        }
        assert!(app.attempts.lock().await.is_empty());
        for _ in 0..10 {
            assert!(
                app.login_limits
                    .begin("example", crate::auth::pow::BASE)
                    .is_ok()
            );
        }
        let limited = check(read()).await.unwrap();
        assert_eq!(limited.status(), StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(limited.headers()[header::RETRY_AFTER], "60");
        // A valid proof is spent even when the account budget was exhausted.
        assert_eq!(check(read()).await.unwrap_err().0, StatusCode::BAD_REQUEST);
        assert!(app.sessions.read().await.is_empty());
    }
}
