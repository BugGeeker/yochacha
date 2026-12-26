//! Browser-held random secret. Its lookup digest cannot unwrap a library key.
//! All writes and cache misses serialize with account changes under App::gate.
use super::{Step, User, digest};
use crate::http::error::{Result, expired};
use crate::state::{App, WriteTx, now};
use ring::hmac;
use sqlx::Row;
use tokio_util::sync::CancellationToken;
use yo_crypto as crypto;

const DAY: i64 = 86_400;
pub(super) const YEAR: i64 = 365 * DAY;

fn lifetime(ready: bool, remembered: bool) -> i64 {
    match (ready, remembered) {
        (false, _) => DAY / 2, // Pending setup remains memory-only.
        (true, false) => 7 * DAY,
        (true, true) => YEAR,
    }
}

fn wrapping_key(raw: &str) -> crypto::Key {
    let key = hmac::Key::new(hmac::HMAC_SHA256, raw.as_bytes());
    crypto::key(hmac::sign(&key, b"yochacha/session/wrap/v1").as_ref()).unwrap()
}

fn context(uid: &str, epoch: i64, token: &str) -> String {
    format!("session/v1/{uid}/{epoch}/{token}")
}

// Rotate both on password login and on promotion from setup to Ready.
pub(super) async fn issue(
    app: &App,
    user: &mut User,
    previous: Option<String>,
    mut tx: WriteTx,
) -> Result<String> {
    let raw = crypto::encode(&crypto::random());
    let token = digest(&raw);
    let issued = now();
    let ready = user.step == Step::Ready;
    let ttl = lifetime(ready, user.remembered);
    if let Some(old) = &previous {
        sqlx::query("DELETE FROM login_sessions WHERE token=?")
            .bind(old)
            .execute(&mut *tx)
            .await?;
    }
    if ready {
        let epoch: i64 = sqlx::query_scalar(
            "SELECT epoch FROM users WHERE id=? AND first_login=0 AND (?=0 OR verified=1)",
        )
        .bind(&user.id)
        .bind(user.encrypted)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(expired)?;
        let sealed = if user.encrypted {
            Some(crypto::seal(
                &wrapping_key(&raw),
                &context(&user.id, epoch, &token),
                user.master()?.as_slice(),
            )?)
        } else {
            None
        };
        sqlx::query("INSERT INTO login_sessions(token,owner,epoch,secure,remembered,issued,expires,sealed_master)
            VALUES(?,?,?,?,?,?,?,?)")
            .bind(&token).bind(&user.id).bind(epoch).bind(app.secure).bind(user.remembered)
            .bind(issued).bind(issued+ttl).bind(sealed).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    user.token = token;
    user.until = std::sync::Arc::new((issued + ttl).into());
    user.cancel = CancellationToken::new();
    let mut sessions = app.sessions.write().await;
    if let Some(old) = previous.and_then(|t| sessions.remove(&t)) {
        old.cancel.cancel();
    }
    sessions.insert(user.token.clone(), user.clone());
    Ok(super::session::session_cookie(app.secure, &raw, ttl))
}

pub(super) async fn restore(app: &App, raw: &str) -> Result<Option<User>> {
    if raw.len() != 43 || crypto::decode(raw).is_err() {
        return Ok(None);
    }
    let token = digest(raw);
    let _gate = app.gate.lock().await;
    if let Some(hit) = app.sessions.read().await.get(&token) {
        return Ok(hit.check().is_ok().then(|| hit.clone()));
    }
    let Some(r) = sqlx::query(
        "SELECT s.owner,s.epoch,s.remembered,s.expires,s.sealed_master,
        u.username,u.admin,u.locale,u.private_key,c.encrypted FROM login_sessions s
        JOIN users u ON s.owner=u.id AND s.epoch=u.epoch CROSS JOIN settings c
        WHERE s.token=? AND s.secure=? AND s.expires>? AND u.first_login=0
        AND c.encrypted=(s.sealed_master IS NOT NULL) AND (c.encrypted=0 OR u.verified=1)",
    )
    .bind(&token)
    .bind(app.secure)
    .bind(now())
    .fetch_optional(&app.db)
    .await?
    else {
        return Ok(None);
    };
    let id: String = r.get("owner");
    let mut user = User {
        username: r.get("username"),
        locale: r.get("locale"),
        admin: r.get("admin"),
        encrypted: r.get("encrypted"),
        remembered: r.get("remembered"),
        until: std::sync::Arc::new(r.get::<i64, _>("expires").into()),
        last_access: std::sync::Arc::new(now().into()),
        step: Step::Ready,
        master: None,
        secret: None,
        cancel: CancellationToken::new(),
        pending: None,
        filters: Default::default(),
        token,
        id,
    };
    if let Some(sealed) = r.get::<Option<Vec<u8>>, _>("sealed_master") {
        let Ok(master) = crypto::unwrap_key(
            &wrapping_key(raw),
            &context(&user.id, r.get("epoch"), &user.token),
            &sealed,
        ) else {
            return Ok(None);
        };
        let Some(private) = r.get::<Option<Vec<u8>>, _>("private_key") else {
            return Ok(None);
        };
        let Ok(secret) = crypto::unwrap_key(&master, &format!("private/{}", user.id), &private)
        else {
            return Ok(None);
        };
        user.master = Some(master);
        user.secret = Some(secret);
    }
    // The query may have waited for a connection past the original deadline.
    if user.check().is_err() {
        return Ok(None);
    }
    app.sessions
        .write()
        .await
        .insert(user.token.clone(), user.clone());
    Ok(Some(user))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn envelope_requires_browser_secret_and_account_version() {
        let raw = crypto::encode(&crypto::random());
        let token = digest(&raw);
        let master = crypto::random();
        let aad = context("owner", 1, &token);
        let blob = crypto::seal(&wrapping_key(&raw), &aad, master.as_slice()).unwrap();
        assert_eq!(
            crypto::unwrap_key(&wrapping_key(&raw), &aad, &blob).unwrap(),
            master
        );
        assert!(crypto::unwrap_key(&wrapping_key(&token), &aad, &blob).is_err());
        for wrong in [context("owner", 2, &token), context("other", 1, &token)] {
            assert!(crypto::unwrap_key(&wrapping_key(&raw), &wrong, &blob).is_err());
        }
    }
}
