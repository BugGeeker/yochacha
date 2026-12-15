use crate::auth::User;
use crate::http::error::{Reply, Result, Success, conflict, denied, ok};
use crate::jobs::{Grant, covers};
use crate::objects;
use crate::state::{App, now};
use axum::Json;
use axum::extract::{Path, State};
use sqlx::Row;

#[derive(serde::Serialize, utoipa::ToSchema, sqlx::Type)]
#[serde(rename_all = "lowercase")]
#[sqlx(type_name = "TEXT", rename_all = "lowercase")]
enum JobState {
    Pending,
    Running,
    Waiting,
    Cleanup,
    Failed,
    Done,
}

#[derive(serde::Serialize, utoipa::ToSchema)]
struct Job {
    id: String,
    title: String,
    batch: String,
    expires: i64,
    state: JobState,
    progress: i64,
    attempt: i64,
    original: i64,
    total: i64,
    #[schema(required)]
    error: Option<String>,
    #[schema(required)]
    av1: Option<i64>,
    #[schema(required)]
    h264: Option<i64>,
    #[schema(required)]
    reading: Option<i64>,
    #[schema(required)]
    display: Option<i64>,
}

#[derive(serde::Serialize, utoipa::ToSchema)]
pub(super) struct Jobs {
    items: Vec<Job>,
    covers: covers::CoverStatus,
}

#[utoipa::path(
    get,
    path = "/jobs",
    operation_id = "listJobs",
    responses((status = 200, body = Jobs))
)]
pub(super) async fn list(State(app): State<App>, u: User) -> Result<Json<Jobs>> {
    let rows=sqlx::query("SELECT a.id,a.title,a.batch,i.expires,j.state,j.progress,j.error,j.attempt,a.original_size,
    sum(v.size) total, max(CASE WHEN v.purpose='av1' THEN v.size END) av1,
    max(CASE WHEN v.purpose='h264' THEN v.size END) h264,
    max(CASE WHEN v.purpose='reading' THEN v.size END) reading, max(CASE WHEN v.purpose='display' THEN v.size END) display
    FROM jobs j JOIN assets a ON j.asset=a.id JOIN imports i ON a.batch=i.id JOIN variants v ON v.asset=a.id
    WHERE a.owner=? GROUP BY a.id ORDER BY (j.state='done'),j.updated DESC LIMIT 500").bind(&u.id).fetch_all(&app.db).await?;

    let items = rows
        .into_iter()
        .map(|r| Job {
            id: r.get("id"),
            title: r.get("title"),
            batch: r.get("batch"),
            expires: r.get("expires"),
            state: r.get("state"),
            progress: r.get("progress"),
            attempt: r.get("attempt"),
            original: r.get("original_size"),
            total: r.get("total"),
            error: r
                .get::<Option<&str>, _>("error")
                .map(|key| crate::http::language::message(key).to_owned()),
            av1: r.get("av1"),
            h264: r.get("h264"),
            reading: r.get("reading"),
            display: r.get("display"),
        })
        .collect();
    let covers = covers::status(&app, &u).await?;
    u.check()?;
    Ok(Json(Jobs { items, covers }))
}

#[utoipa::path(
    post,
    path = "/jobs/{asset}/pause",
    operation_id = "pauseJob",
    params(("asset" = String, Path)),
    responses((status = 200, body = Success))
)]
pub(super) async fn pause(State(app): State<App>, u: User, Path(asset): Path<String>) -> Reply {
    let _gate = app.gate.lock().await;
    u.check()?;
    sqlx::query("UPDATE jobs SET state='waiting' WHERE asset=? AND asset IN (SELECT id FROM assets WHERE owner=?) AND state IN ('pending','running','cleanup') RETURNING asset")
    .bind(&asset).bind(&u.id).fetch_one(&app.db).await?;
    if let Some(g) = app.grants.write().await.remove(&asset) {
        g.cancel.cancel()
    }
    ok()
}

#[utoipa::path(
    post,
    path = "/jobs/{asset}/retry",
    operation_id = "retryJob",
    params(("asset" = String, Path)),
    responses((status = 200, body = Success))
)]
pub(super) async fn retry(State(app): State<App>, u: User, Path(asset): Path<String>) -> Reply {
    let _gate = app.gate.lock().await;
    u.check()?;
    let row=sqlx::query("SELECT a.wrapped,i.expires FROM assets a JOIN imports i ON a.batch=i.id WHERE a.id=? AND a.owner=?").bind(&asset).bind(&u.id).fetch_one(&app.db).await?;
    let end: i64 = row.get("expires");
    if end <= now() {
        return Err(conflict("需要重新授权"));
    }
    let grant = Grant::new(
        &u.id,
        end,
        objects::asset_key(&u, &asset, row.get("wrapped"))?,
    );
    sqlx::query("UPDATE jobs SET state=CASE WHEN EXISTS(SELECT 1 FROM cleanup_tasks t WHERE t.asset=jobs.asset) THEN 'cleanup' ELSE 'pending' END,progress=0,error=NULL WHERE asset=? AND state='failed' RETURNING asset").bind(&asset).fetch_one(&app.db).await?;
    app.grants.write().await.insert(asset, grant);
    ok()
}

#[utoipa::path(
    post,
    path = "/job-batches/{batch}/reauthorize",
    operation_id = "authorizeBatch",
    params(("batch" = String, Path)),
    responses((status = 200, body = Success))
)]
pub(super) async fn authorize(State(app): State<App>, u: User, Path(batch): Path<String>) -> Reply {
    let _gate = app.gate.lock().await;
    u.check()?;
    let mut tx = app.transaction().await?;
    let hours = sqlx::query_scalar("SELECT hours FROM settings")
        .fetch_one(&mut *tx)
        .await?;
    let end = yo_domain::deadline(now(), hours).ok_or_else(denied)?;
    let rows=sqlx::query("SELECT a.id,a.wrapped FROM assets a JOIN jobs j ON a.id=j.asset WHERE batch=? AND owner=? AND j.state IN ('waiting','failed')").bind(&batch).bind(&u.id).fetch_all(&mut *tx).await?;
    if rows.is_empty() {
        return Err(conflict("没有等待授权的任务"));
    }
    let mut grants = vec![];
    for r in rows {
        let a: String = r.get("id");
        let g = Grant::new(&u.id, end, objects::asset_key(&u, &a, r.get("wrapped"))?);
        sqlx::query("UPDATE jobs SET state=CASE WHEN EXISTS(SELECT 1 FROM cleanup_tasks t WHERE t.asset=jobs.asset) THEN 'cleanup' ELSE 'pending' END,progress=0,error=NULL WHERE asset=?")
            .bind(&a)
            .execute(&mut *tx)
            .await?;
        grants.push((a, g));
    }
    sqlx::query("UPDATE imports SET expires=? WHERE id=?")
        .bind(end)
        .bind(&batch)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    app.grants.write().await.extend(grants);
    ok()
}
