use crate::auth;
use crate::backup::{actor, summary};
use crate::http::error::Error;
use crate::state::App;
use axum::Json;
use axum::extract::{Request, State};
use axum::http::StatusCode;
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};

pub async fn maintenance(State(app): State<App>, req: Request, next: Next) -> Response {
    let path = req.uri().path();
    if !path.starts_with("/api/")
        || path == "/api/health"
        || path.starts_with("/api/admin/restores/") && req.method() == "GET"
    {
        return next.run(req).await;
    }
    let c = &app.backup;
    // Confirmation acquires exclusive access itself after pausing the workers.
    if !c.paused() && path == "/api/admin/backups/reset/confirm" && req.method() == "POST" {
        return next.run(req).await;
    }
    if !c.paused() {
        let _access = c.access.read().await;
        if !c.paused() {
            return next.run(req).await;
        }
    }
    if path == "/api/status" {
        let restore = if let Ok(owner) = actor(&app, req.headers()).await {
            sqlx::query("SELECT * FROM tasks WHERE library=? AND owner=? AND kind='restore' AND phase IN ('checking','maintenance','unpacking','switching') LIMIT 1").bind(&c.generation).bind(owner).fetch_optional(&c.db).await.ok().flatten().as_ref().map(summary)
        } else {
            None
        };
        return Json(auth::Status::maintenance(
            restore,
            c.reset_failed.load(std::sync::atomic::Ordering::SeqCst),
        ))
        .into_response();
    }
    Error(StatusCode::SERVICE_UNAVAILABLE, "正在恢复画廊").into_response()
}
