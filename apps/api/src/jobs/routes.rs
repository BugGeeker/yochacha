use crate::auth::User;
use crate::http::error::{Reply, Result, Success, conflict, denied, ok};
use crate::jobs::{Grant, covers};
use crate::objects;
use crate::state::{App, now};
use axum::Json;
use axum::extract::{Path, Query, State};
use sqlx::Row;

#[derive(serde::Serialize, utoipa::ToSchema, sqlx::Type)]
#[serde(rename_all = "lowercase")]
#[sqlx(type_name = "TEXT", rename_all = "lowercase")]
enum JobState {
    Pending,
    Running,
    Waiting,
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
    notice: Option<String>,
    #[schema(required)]
    mime: Option<String>,
}

#[derive(serde::Serialize, utoipa::ToSchema)]
pub(super) struct Jobs {
    items: Vec<Job>,
    notices: i64,
    total: i64,
    covers: covers::CoverStatus,
}

#[derive(Default, serde::Deserialize)]
#[serde(default)]
pub(super) struct JobFilter {
    offset: u32,
    notices: bool,
}

#[utoipa::path(
    get,
    path = "/jobs",
    operation_id = "listJobs",
    params(("offset" = Option<u32>, Query), ("notices" = Option<bool>, Query)),
    responses((status = 200, body = Jobs))
)]
pub(super) async fn list(
    State(app): State<App>,
    u: User,
    Query(filter): Query<JobFilter>,
) -> Result<Json<Jobs>> {
    let mut tx = app.db.begin().await?;
    let (total, notices): (i64, i64) = sqlx::query_as(
        "SELECT count(*),count(j.notice) FROM jobs j JOIN assets a ON j.asset=a.id WHERE a.owner=?",
    )
    .bind(&u.id)
    .fetch_one(&mut *tx)
    .await?;
    // Limit the job list before looking up sizes, so older notices and large
    // batches remain accessible without aggregating every object each poll.
    let rows=sqlx::query("WITH page AS (
        SELECT a.id,a.title,a.batch,i.expires,j.state,j.progress,j.error,j.attempt,a.original_size,
               j.notice,j.updated,j.rowid seq
        FROM jobs j JOIN assets a ON j.asset=a.id JOIN imports i ON a.batch=i.id
        WHERE a.owner=? AND (NOT ? OR j.notice IS NOT NULL)
        ORDER BY (j.state='done'),j.updated DESC,j.rowid DESC LIMIT 500 OFFSET ?
    )
    SELECT page.*,
        (SELECT coalesce(sum(size),0) FROM variants WHERE asset=page.id AND purpose IN ('main','thumb','source')) total,
        (SELECT mime FROM variants WHERE asset=page.id AND purpose='main' AND verified=1) mime
    FROM page ORDER BY (state='done'),updated DESC,seq DESC")
        .bind(&u.id).bind(filter.notices).bind(filter.offset).fetch_all(&mut *tx).await?;
    tx.commit().await?;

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
            notice: r.get("notice"),
            mime: r.get("mime"),
        })
        .collect();
    let covers = covers::status(&app, &u).await?;
    u.check()?;
    Ok(Json(Jobs {
        items,
        covers,
        total,
        notices,
    }))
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
    sqlx::query("UPDATE jobs SET state='waiting' WHERE asset=? AND asset IN (SELECT id FROM assets WHERE owner=?) AND state IN ('pending','running') RETURNING asset")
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
    sqlx::query("UPDATE jobs SET state='pending',progress=0,error=NULL WHERE asset=? AND state='failed' RETURNING asset").bind(&asset).fetch_one(&app.db).await?;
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
        sqlx::query("UPDATE jobs SET state='pending',progress=0,error=NULL WHERE asset=?")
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

// A failed upload is deliberately absent from the gallery. It must still be
// possible for its owner to discard it without deleting any published media.
#[utoipa::path(
    delete,
    path = "/jobs/{asset}",
    operation_id = "discardUnpublished",
    params(("asset" = String, Path)),
    responses((status = 200, body = Success))
)]
pub(super) async fn discard(State(app): State<App>, u: User, Path(asset): Path<String>) -> Reply {
    let gate = app.gate.lock().await;
    u.check()?;
    let mut tx = app.transaction().await?;
    sqlx::query(
        "SELECT 1 FROM jobs j JOIN assets a ON a.id=j.asset
        WHERE a.id=? AND a.owner=? AND a.visible=0 AND j.state IN ('failed','waiting')
        AND EXISTS (SELECT 1 FROM variants WHERE asset=a.id AND purpose='source')
        AND NOT EXISTS (SELECT 1 FROM variants WHERE asset=a.id AND purpose='main')",
    )
    .bind(&asset)
    .bind(&u.id)
    .fetch_one(&mut *tx)
    .await?;
    let ids = sqlx::query_scalar::<_, String>(
        "INSERT INTO staging SELECT id FROM variants WHERE asset=? RETURNING id",
    )
    .bind(&asset)
    .fetch_all(&mut *tx)
    .await?;
    sqlx::query(
        "UPDATE collections SET revision=revision+1,cover=nullif(cover,?1)
        WHERE id IN (SELECT collection FROM collection_items WHERE asset=?1)",
    )
    .bind(&asset)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT OR REPLACE INTO cover_queue(collection)
        SELECT i.collection FROM collection_items i JOIN collections c ON c.id=i.collection
        WHERE i.asset=? AND c.cover IS NULL",
    )
    .bind(&asset)
    .execute(&mut *tx)
    .await?;
    sqlx::query("DELETE FROM tags WHERE owner=? AND target=? AND kind='asset'")
        .bind(&u.id)
        .bind(&asset)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM assets WHERE id=? AND owner=? AND visible=0 RETURNING id")
        .bind(&asset)
        .bind(&u.id)
        .fetch_one(&mut *tx)
        .await?;
    u.check()?;
    tx.commit().await?;
    drop(gate);
    for id in ids {
        if objects::discard(&app, &id).await.is_err() {
            tracing::warn!("未发布的文件将在启动时清理");
        }
    }
    ok()
}
