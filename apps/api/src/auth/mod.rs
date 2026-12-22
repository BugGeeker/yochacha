mod admin;
pub(crate) use admin::member_tx;
mod credentials;
mod extract;
mod keys;
mod limits;
pub(crate) use limits::LoginLimits;
mod persistence;
mod pow;
mod security;
mod session;
mod setup;
pub(crate) use setup::require_tools;
mod status;
mod storage;
use crate::state::App;
pub(crate) use credentials::Kdf;
use credentials::{Credentials, hashed, password_valid, username_valid, validate};
use extract::{Session, cookie, digest};
pub(crate) use pow::LoginPow;

pub(crate) use extract::{User, cached, lookup};
use keys::Recovery;
use session::revoke;

pub(crate) use session::{attempt, reap};
use status::{Account, RecoveryKey};

use axum::extract::DefaultBodyLimit;
pub(crate) use status::{Status, Step};
use utoipa_axum::{
    router::{OpenApiRouter, UtoipaMethodRouterExt},
    routes,
};

pub(crate) fn routes() -> OpenApiRouter<App> {
    OpenApiRouter::new()
        .routes(routes!(status::status))
        .routes(routes!(status::language))
        .routes(routes!(status::skin_tone))
        .routes(routes!(setup::setup))
        .routes(routes!(pow::challenge))
        .routes(routes!(session::login).layer(DefaultBodyLimit::max(8192)))
        .routes(routes!(session::logout))
        .routes(routes!(session::renew))
        .routes(routes!(admin::list, admin::create))
        .routes(routes!(admin::rename_member, admin::delete_member))
        .routes(routes!(admin::settings))
        .routes(routes!(storage::usage))
        .routes(routes!(keys::change))
        .routes(routes!(security::rename))
        .routes(routes!(security::update))
        .routes(routes!(security::confirm))
        .routes(routes!(keys::init))
        .routes(routes!(session::lock))
        .routes(routes!(keys::confirm))
        .routes(routes!(keys::recover))
}
