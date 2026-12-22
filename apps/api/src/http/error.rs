use crate::state::id;
use axum::Json;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde_json::json;
use yo_crypto as crypto;

pub(crate) type Result<T> = std::result::Result<T, Error>;
pub(crate) type Reply<T = Success> = Result<Json<T>>;
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Error(pub(crate) StatusCode, pub(crate) &'static str);
pub(crate) const POW_EXPIRED: Error = Error(
    StatusCode::GONE,
    "登录验证已过期，请重新登录。若反复过期，请检查设备和服务器的时间同步。",
);
pub(crate) const POW_CLOCK_SKEW: Error = Error(
    StatusCode::CONFLICT,
    "验证期间服务器时间发生变化，请检查服务器的日期、时间和自动同步设置后重试。",
);

pub(crate) fn bad(message: &'static str) -> Error {
    Error(StatusCode::BAD_REQUEST, message)
}

pub(crate) fn conflict(message: &'static str) -> Error {
    Error(StatusCode::CONFLICT, message)
}

pub(crate) fn missing() -> Error {
    Error(StatusCode::NOT_FOUND, "内容不可用")
}

pub(crate) fn denied() -> Error {
    Error(StatusCode::FORBIDDEN, "没有此操作权限")
}

pub(crate) fn expired() -> Error {
    Error(StatusCode::UNAUTHORIZED, "请重新登录")
}

pub(crate) fn ok() -> Reply {
    Ok(Json(Success { ok: true }))
}

impl IntoResponse for Error {
    fn into_response(self) -> Response {
        let request_id = id();
        let code = match self {
            POW_EXPIRED => "pow_expired",
            POW_CLOCK_SKEW => "pow_clock_skew",
            Error(StatusCode::UNAUTHORIZED, _) => "session",
            Error(StatusCode::FORBIDDEN, _) => "forbidden",
            Error(StatusCode::NOT_FOUND, _) => "missing",
            Error(StatusCode::CONFLICT, _) => "conflict",
            BUSY => "database_busy",
            FULL => "storage_full",
            Error(StatusCode::INTERNAL_SERVER_ERROR, _) => "internal",
            _ => "invalid",
        };
        tracing::warn!(%request_id,%code,status=self.0.as_u16(),"请求未完成");
        (
            self.0,
            Json(json!({"code":code,"message":super::language::message(self.1),"requestId":request_id})),
        )
            .into_response()
    }
}

pub(crate) const BUSY: Error = Error(StatusCode::SERVICE_UNAVAILABLE, "数据库暂时繁忙");
pub(crate) const FULL: Error = Error(StatusCode::INSUFFICIENT_STORAGE, "存储空间不足");
pub(crate) const DATABASE: Error = Error(StatusCode::INTERNAL_SERVER_ERROR, "数据库操作失败");

fn sqlite_error(code: Option<i32>) -> Error {
    // SQLite extended result codes retain the primary code in the low byte.
    match code.map(|x| x & 255) {
        Some(5) => BUSY,
        Some(13) => FULL,
        _ => DATABASE,
    }
}

impl From<sqlx::Error> for Error {
    fn from(e: sqlx::Error) -> Self {
        if matches!(e, sqlx::Error::RowNotFound) {
            return missing();
        }
        if e.as_database_error()
            .is_some_and(|v| v.is_unique_violation())
        {
            return conflict("已有相同记录");
        }
        let code = e
            .as_database_error()
            .and_then(|v| v.code())
            .and_then(|v| v.parse().ok());
        let kind = match &e {
            sqlx::Error::PoolTimedOut => "pool_timeout",
            sqlx::Error::PoolClosed => "pool_closed",
            sqlx::Error::Database(_) => "sqlite",
            sqlx::Error::Io(_) => "io",
            _ => "other",
        };
        tracing::error!(kind, sqlite_code=?code, "数据库操作失败");
        if matches!(&e, sqlx::Error::Io(io) if no_space(io)) {
            FULL
        } else {
            sqlite_error(code)
        }
    }
}

impl From<crypto::Invalid> for Error {
    fn from(_: crypto::Invalid) -> Self {
        bad("凭据或密钥验证失败")
    }
}

fn no_space(e: &std::io::Error) -> bool {
    matches!(
        e.kind(),
        std::io::ErrorKind::StorageFull | std::io::ErrorKind::QuotaExceeded
    )
}

impl From<yo_storage::Error> for Error {
    fn from(e: yo_storage::Error) -> Self {
        if matches!(&e, yo_storage::Error::Io(io) if no_space(io)) {
            return FULL;
        }
        Self(
            StatusCode::INTERNAL_SERVER_ERROR,
            "媒体读写或完整性检查失败",
        )
    }
}

impl From<tokio::task::JoinError> for Error {
    fn from(_: tokio::task::JoinError) -> Self {
        Self(StatusCode::INTERNAL_SERVER_ERROR, "任务异常退出")
    }
}

#[derive(serde::Serialize, utoipa::ToSchema)]
pub(crate) struct Id {
    pub(crate) id: String,
}

#[derive(serde::Serialize, utoipa::ToSchema)]
pub(crate) struct Success {
    pub(crate) ok: bool,
}

#[test]
fn classify_sqlite_errors_without_replaying_unknown_failures() {
    assert_eq!(sqlite_error(Some(5)), BUSY);
    assert_eq!(sqlite_error(Some(517)), BUSY);
    assert_eq!(sqlite_error(Some(13)), FULL);
    for code in [Some(6), Some(10), Some(19), None] {
        assert_eq!(sqlite_error(code), DATABASE);
    }
    assert_eq!(
        Error::from(yo_storage::Error::Io(
            std::io::ErrorKind::StorageFull.into()
        )),
        FULL
    );
}
