mod admin;
mod credentials;
mod extract;
mod keys;
mod security;
mod session;
mod setup;
pub(crate) use setup::require_tools;
mod status;
use crate::state::App;
use credentials::{Credentials, hashed, password_valid, username_valid, validate};
use extract::{Session, cookie, digest};

pub(crate) use extract::{User, lookup};
use keys::Recovery;
use session::revoke;

pub(crate) use session::{attempt, reap};
use status::{Account, RecoveryKey};

pub(crate) use status::{Status, Step};
use utoipa_axum::{router::OpenApiRouter, routes};

pub(crate) fn routes() -> OpenApiRouter<App> {
    OpenApiRouter::new()
        .routes(routes!(status::status))
        .routes(routes!(status::language))
        .routes(routes!(status::skin_tone))
        .routes(routes!(setup::setup))
        .routes(routes!(session::login))
        .routes(routes!(session::logout))
        .routes(routes!(admin::list, admin::create))
        .routes(routes!(admin::rename_member, admin::delete_member))
        .routes(routes!(admin::settings))
        .routes(routes!(keys::change))
        .routes(routes!(security::rename))
        .routes(routes!(security::update))
        .routes(routes!(security::confirm))
        .routes(routes!(keys::init))
        .routes(routes!(session::lock))
        .routes(routes!(keys::confirm))
        .routes(routes!(keys::recover))
}
