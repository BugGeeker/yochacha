use crate::auth::User;
use crate::state::{App, now};
use axum::extract::State;
use axum::response::IntoResponse;
use serde_json::json;

// State changes such as pending -> running may leave both counts unchanged.
// Reuse the per-owner revision to invalidate the client's cached snapshot.
pub(crate) fn changed(app: &App, owner: &str) {
    *app.cover_events
        .lock()
        .unwrap()
        .entry(owner.to_owned())
        .or_default() += 1;
}

/// favorites 通知当前账号重新读取收藏和共享权限，内容为变更版本号。
/// jobs 发送 [[未完成任务数,进度合计],任务与封面版本]，locked 发送 locked，maintenance 发送 paused。
/// 后两者终止连接。网络中断时 EventSource 自动重连，下一次 jobs 为当前快照。
#[utoipa::path(
    get,
    path = "/events",
    operation_id = "events",
    responses((status = 200, body = String, content_type = "text/event-stream"))
)]
pub(super) async fn events(State(app): State<App>, u: User) -> impl IntoResponse {
    use axum::response::sse::{Event, Sse};
    let (uid, cancel, until) = (u.id, u.cancel, u.until);
    let stream = async_stream::stream! {
        let mut changes = app.favorite_events.subscribe();
        let mut last = None;
        loop {
            if app.backup.paused() {
                yield Ok(Event::default().event("maintenance").data("paused"));
                break;
            }
            if cancel.is_cancelled() || until.load(std::sync::atomic::Ordering::Relaxed) <= now() {
                yield Ok::<_, std::convert::Infallible>(Event::default().event("locked").data("locked"));
                break;
            }
            // Periodic checks also catch cascades and missed notifications.
            if let Ok(revision) = sqlx::query_scalar::<_,i64>(
                "SELECT revision FROM favorite_folders WHERE id=?"
            ).bind(&uid).fetch_one(&app.db).await
                && let Some(previous) = last.replace(revision)
                && previous != revision
            {
                yield Ok(Event::default().event("favorites").data(revision.to_string()));
            }
            let counts = sqlx::query_as::<_, (i64, i64)>(
                "SELECT count(*),coalesce(sum(progress),0) FROM (
                 SELECT j.progress FROM jobs j CROSS JOIN assets a ON a.id=j.asset WHERE a.owner=?1 AND j.state!='done'
                 UNION ALL SELECT CASE WHEN d.asset IS NULL THEN 0 ELSE 95 END FROM fnos_tasks t
                 JOIN fnos_items f ON f.task=t.id LEFT JOIN fnos_ready d ON d.asset=f.asset
                 WHERE t.owner=?1 AND t.state IN ('running','partial','waiting','paused','blocked') AND f.submitted=0)",
            )
            .bind(&uid)
            .fetch_one(&app.db)
            .await
            .unwrap_or_default();
            let covers = app.cover_events.lock().unwrap().get(&uid).copied().unwrap_or_default();
            yield Ok(Event::default().event("jobs").data(json!((counts, covers)).to_string()));
            tokio::select! {
                _ = async {
                    while let Ok(owner) = changes.recv().await {
                        if owner == uid { break; }
                    }
                } => {},
                _ = app.backup.wait_for_pause() => {},
                _ = cancel.cancelled() => {},
                _ = tokio::time::sleep(std::time::Duration::from_secs(3)) => {}
            }
        }
    };
    Sse::new(stream)
}
