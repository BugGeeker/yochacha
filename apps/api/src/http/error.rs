use crate::state::id;
use axum::Json;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde_json::json;
use yo_crypto as crypto;

pub(crate) type Result<T> = std::result::Result<T, Error>;
pub(crate) type Reply<T = Success> = Result<Json<T>>;
#[derive(Debug)]
pub(crate) struct Error(pub(crate) StatusCode, pub(crate) &'static str);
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
        let code = match self.0 {
            StatusCode::UNAUTHORIZED => "session",
            StatusCode::FORBIDDEN => "forbidden",
            StatusCode::NOT_FOUND => "missing",
            StatusCode::CONFLICT => "conflict",
            StatusCode::INTERNAL_SERVER_ERROR => "internal",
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
        tracing::error!(kind=?e.as_database_error().map(|v|v.code()),"数据库操作失败");
        Self(StatusCode::INTERNAL_SERVER_ERROR, "数据库操作失败")
    }
}

impl From<crypto::Invalid> for Error {
    fn from(_: crypto::Invalid) -> Self {
        bad("凭据或密钥验证失败")
    }
}

impl From<yo_storage::Error> for Error {
    fn from(_: yo_storage::Error) -> Self {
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
