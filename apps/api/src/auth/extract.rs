use crate::auth::{Account, Step, security};
use crate::gallery;
use crate::http::error::{Error, Result, denied, expired};
use crate::state::{App, now};
use axum::extract::FromRequestParts;
use axum::http::request::Parts;
use axum::http::{HeaderMap, header};
use sha2::{Digest, Sha256};
use std::sync::Arc;
use tokio_util::sync::CancellationToken;
use yo_crypto::Key;

#[derive(Clone)]
pub struct User {
    pub id: String,
    pub username: String,
    pub(crate) locale: Option<String>,
    pub admin: bool,
    pub encrypted: bool,
    pub step: Step,
    pub master: Option<Key>,
    pub secret: Option<Key>,
    pub until: i64,
    pub cancel: CancellationToken,
    pub filters: Arc<gallery::SavedFilters>,
    pub(super) pending: Option<Arc<security::Change>>,
    pub(super) token: String,
}

impl User {
    pub(crate) fn page_key(&self) -> ring::hmac::Key {
        ring::hmac::Key::new(
            ring::hmac::HMAC_SHA256,
            digest(&format!("pages/{}", self.token)).as_bytes(),
        )
    }
    pub(crate) fn reset_scope(&self) -> String {
        digest(&format!("reset/{}", self.token))
    }
    pub(crate) fn probe_scope(&self) -> String {
        digest(&format!("cdn/probe/{}", self.token))
    }
    pub fn check(&self) -> Result<()> {
        if self.cancel.is_cancelled() || self.until <= now() {
            Err(expired())
        } else {
            Ok(())
        }
    }
    pub fn admin(&self) -> Result<()> {
        if self.admin {
            self.check()
        } else {
            Err(denied())
        }
    }
    pub(super) fn describe(&self) -> Account {
        Account {
            id: self.id.clone(),
            username: self.username.clone(),
            admin: self.admin,
            step: self.step,
        }
    }
    pub fn master(&self) -> Result<&Key> {
        self.master.as_ref().ok_or_else(denied)
    }
}

pub(super) struct Session(pub(super) User);
pub(super) fn digest(s: &str) -> String {
    format!("{:x}", Sha256::digest(s.as_bytes()))
}

pub(super) fn cookie(h: &HeaderMap, secure: bool) -> Option<String> {
    let prefix = if secure {
        "__Host-yo_session="
    } else {
        "yo_session="
    };
    cookie_value(h, prefix).map(digest)
}

// HTTP/2 may split cookie pairs across multiple fields.
pub(super) fn cookie_value<'a>(headers: &'a HeaderMap, prefix: &str) -> Option<&'a str> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|line| line.split(';'))
        .find_map(|part| part.trim().strip_prefix(prefix))
}

pub(crate) async fn lookup(app: &App, h: &HeaderMap) -> Option<User> {
    let token = cookie(h, app.secure)?;
    app.sessions
        .read()
        .await
        .get(&token)
        .filter(|u| u.check().is_ok())
        .cloned()
}

impl FromRequestParts<App> for Session {
    type Rejection = Error;
    async fn from_request_parts(p: &mut Parts, s: &App) -> Result<Self> {
        lookup(s, &p.headers).await.map(Self).ok_or_else(expired)
    }
}

impl FromRequestParts<App> for User {
    type Rejection = Error;
    async fn from_request_parts(p: &mut Parts, s: &App) -> Result<Self> {
        let user = Session::from_request_parts(p, s).await?.0;
        if user.step != Step::Ready {
            return Err(denied());
        }
        Ok(user)
    }
}

#[test]
fn session_cookie_scope() {
    let mut h = HeaderMap::new();
    h.insert(header::COOKIE, "yo_session=dev".parse().unwrap());
    assert!(cookie(&h, true).is_none());
    h.insert(
        header::COOKIE,
        "yo_session=dev; __Host-yo_session=prod".parse().unwrap(),
    );
    assert_eq!(cookie(&h, true), Some(digest("prod")));
    assert_eq!(cookie(&h, false), Some(digest("dev")));
    h.insert(header::COOKIE, "yo_device=marker".parse().unwrap());
    h.append(header::COOKIE, "yo_session=split".parse().unwrap());
    assert_eq!(cookie(&h, false), Some(digest("split")));
}
