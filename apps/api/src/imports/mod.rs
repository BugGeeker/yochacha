use crate::state::App;
use utoipa_axum::{router::OpenApiRouter, routes};
mod batch;
mod commit;
pub(crate) mod fnos;
pub(crate) mod settings;
mod upload;
pub(crate) fn routes() -> OpenApiRouter<App> {
    OpenApiRouter::new()
        .merge(fnos::routes())
        .routes(routes!(batch::begin, batch::incomplete))
        .routes(routes!(upload::upload))
        .routes(routes!(commit::commit))
        .routes(routes!(commit::review))
        .routes(routes!(batch::abort))
}

// Keep the same status and message for absent and inaccessible resources.
fn unavailable(message: &'static str) -> crate::http::error::Error {
    crate::http::error::Error(axum::http::StatusCode::NOT_FOUND, message)
}
fn explain_missing(
    message: &'static str,
) -> impl FnOnce(crate::http::error::Error) -> crate::http::error::Error {
    move |e| {
        if e == crate::http::error::missing() {
            unavailable(message)
        } else {
            e
        }
    }
}

// A detached import has media keys for this manifest only. It cannot be
// presented as a login session or used to unwrap an arbitrary library item.
enum Access<'a> {
    Local(&'a crate::auth::User),
    Remote(&'a fnos::Permit),
}
impl Access<'_> {
    fn owner(&self) -> &str {
        match self {
            Self::Local(u) => &u.id,
            Self::Remote(p) => &p.owner,
        }
    }
    fn task(&self) -> Option<&str> {
        match self {
            Self::Local(_) => None,
            Self::Remote(p) => Some(&p.task),
        }
    }
    fn encrypted(&self) -> bool {
        match self {
            Self::Local(u) => u.encrypted,
            Self::Remote(p) => p.encrypted,
        }
    }
    fn stop(&self) -> &tokio_util::sync::CancellationToken {
        match self {
            Self::Local(u) => &u.cancel,
            Self::Remote(p) => &p.cancel,
        }
    }
    fn check(&self) -> crate::http::error::Result<()> {
        match self {
            Self::Local(u) => u.check(),
            Self::Remote(p) => p.check(),
        }
    }
    fn key(
        &self,
        a: &str,
        wrapped: Option<Vec<u8>>,
    ) -> crate::http::error::Result<Option<yo_crypto::Key>> {
        match self {
            Self::Local(u) => crate::objects::asset_key(u, a, wrapped),
            Self::Remote(p) => p
                .keys
                .get(a)
                .cloned()
                .ok_or_else(crate::http::error::denied),
        }
    }
}
