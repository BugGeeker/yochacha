use crate::auth::User;
use crate::http::error::{Reply, Result, Success, conflict, denied, ok};
use crate::jobs::{Grant, JobOutcome, covers};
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
    path: String,
    batch: String,
    expires: i64,
    state: JobState,
    stage: Option<super::JobStage>,
    #[serde(rename = "memoryWait", skip_serializing_if = "Option::is_none")]
    memory_wait: Option<super::MemoryWait>,
    progress: i64,
    attempt: i64,
    #[schema(required)]
    original: Option<i64>,
    /// Plaintext bytes of the verified, published main file only.
    #[serde(rename = "mainSize")]
    #[schema(required)]
    main_size: Option<i64>,
    /// Null for unfinished jobs and historical jobs without a recorded outcome.
    #[schema(required)]
    outcome: Option<JobOutcome>,
    total: i64,
    #[schema(required)]
    error: Option<String>,
    #[schema(required)]
    notice: Option<String>,
    #[schema(required)]
    mime: Option<String>,
}

#[derive(serde::Serialize, utoipa::ToSchema)]
struct BatchSummary {
    id: String,
    title: String,
    created: i64,
    remaining: i64,
    attention: i64,
    total: i64,
}

#[derive(serde::Serialize, utoipa::ToSchema)]
pub(super) struct Jobs {
    #[serde(skip_serializing_if = "Option::is_none")]
    activity: Option<super::metrics::Activity>,
    incomplete: i64,
    groups: Vec<BatchSummary>,
    items: Vec<Job>,
    notices: i64,
    attention: i64,
    failed: i64,
    total: i64,
    covers: covers::CoverStatus,
}

#[derive(Default, serde::Deserialize)]
#[serde(default)]
pub(super) struct JobFilter {
    offset: u32,
    notices: bool,
    grouped: bool,
    separate_fnos: bool,
    history: bool,
    batch: Option<String>,
    limit: Option<u32>,
}

#[utoipa::path(
    get,
    path = "/jobs",
    operation_id = "listJobs",
    params(("offset" = Option<u32>, Query), ("notices" = Option<bool>, Query),
        ("grouped" = Option<bool>, Query), ("separate_fnos" = Option<bool>, Query), ("history" = Option<bool>, Query),
        ("batch" = Option<String>, Query), ("limit" = Option<u32>, Query)),
    responses((status = 200, body = Jobs))
)]
pub(super) async fn list(
    State(app): State<App>,
    u: User,
    Query(filter): Query<JobFilter>,
) -> Result<Json<Jobs>> {
    let mut tx = app.db.begin().await?;
    let incomplete = sqlx::query_scalar(
        "SELECT count(*) FROM imports WHERE owner=? AND fnos_task IS NULL AND state='open'",
    )
    .bind(&u.id)
    .fetch_one(&mut *tx)
    .await?;
    let limit = filter.limit.unwrap_or(20).clamp(1, 500);
    // A notice filter selects completed jobs even without an explicit history flag.
    if filter.grouped || (filter.batch.is_none() && !filter.history && !filter.notices) {
        // Start at the partial index of unfinished work. Resolve filenames and
        // original batch sizes only for the current page.
        let rows = sqlx::query(
            "WITH active AS (
            SELECT a.batch, count(*) remaining, sum(j.state IN ('failed','waiting')) attention
            FROM jobs j CROSS JOIN assets a ON a.id=j.asset
            WHERE j.state!='done' AND a.owner=?1 GROUP BY a.batch
        ), page AS (
            SELECT active.*, i.created, i.title batch_title, count(*) OVER() groups_count
            FROM active JOIN imports i ON i.id=active.batch WHERE NOT ?2 OR i.fnos_task IS NULL
              OR NOT EXISTS(SELECT 1 FROM users WHERE id=?1 AND (admin=1 OR fnos_import=1))
            ORDER BY (attention>0) DESC,i.created DESC,batch LIMIT ?3 OFFSET ?4
        )
        SELECT page.*,
          coalesce(nullif(page.batch_title,''), (SELECT name FROM assets WHERE batch=page.batch ORDER BY position LIMIT 1)) title,
          (SELECT count(*) FROM assets WHERE batch=page.batch) total
        FROM page ORDER BY (attention>0) DESC,created DESC,batch",
        )
        .bind(&u.id)
        .bind(filter.separate_fnos && crate::imports::fnos::enabled())
        .bind(limit.min(20))
        .bind(filter.offset)
        .fetch_all(&mut *tx)
        .await?;
        let activity = super::metrics::snapshot(
            &mut tx,
            &u.id,
            &app.fnos.active_inputs(&u.id),
            &app.fnos.active_tasks(),
            &app.resources,
        )
        .await?;
        tx.commit().await?;
        let total = rows.first().map_or(0, |r| r.get("groups_count"));
        let groups = rows
            .into_iter()
            .map(|r| BatchSummary {
                id: r.get("batch"),
                title: r.get("title"),
                created: r.get("created"),
                remaining: r.get("remaining"),
                attention: r.get("attention"),
                total: r.get("total"),
            })
            .collect();
        let covers = covers::status(&app, &u).await?;
        u.check()?;
        return Ok(Json(Jobs {
            activity: Some(activity),
            incomplete,
            groups,
            items: Vec::new(),
            total,
            notices: 0,
            attention: 0,
            failed: 0,
            covers,
        }));
    }
    // Only fixed SQL fragments enter these clauses. All client values are bound.
    // Use the indexed range on steady-state reads. Until v29 rows have been
    // backfilled, obtain that same range using the original owner join.
    let indexed_history = filter.batch.is_none() && !super::history::upgrading(&mut tx).await?;
    let (scope, boundary) = if filter.batch.is_some() {
        ("a.batch=?2 AND j.state!='done'", None)
    } else {
        let (cutoff, scope) = if !indexed_history {
            ("SELECT j.updated,j.rowid FROM jobs j JOIN assets a ON j.asset=a.id
              WHERE a.owner=? AND j.state='done' ORDER BY j.updated DESC,j.rowid DESC LIMIT 1 OFFSET ?",
             "?2 IS NULL AND j.state='done'")
        } else {
            (
                "SELECT updated,rowid FROM jobs WHERE history_owner=? AND state='done'
              ORDER BY updated DESC,rowid DESC LIMIT 1 OFFSET ?",
                "?2 IS NULL AND j.state='done' AND j.history_owner=?1",
            )
        };
        let boundary = sqlx::query_as::<_, (i64, i64)>(cutoff)
            .bind(&u.id)
            .bind(super::history::FILES - 1)
            .fetch_optional(&mut *tx)
            .await?;
        (scope, boundary)
    };
    let (updated, seq) = boundary.unwrap_or((i64::MIN, i64::MIN));
    let scope = format!("{scope} AND (j.updated,j.rowid)>=(?3,?4)");
    let (total, notices, attention, failed): (i64, i64, i64, i64) = if indexed_history {
        // The owner index already scopes these rows. Avoid up to 50,000 asset lookups per page.
        sqlx::query_as(
            "SELECT count(*),count(notice),0,0 FROM jobs
            WHERE history_owner=? AND state='done' AND (updated,rowid)>=(?,?)",
        )
        .bind(&u.id)
        .bind(updated)
        .bind(seq)
        .fetch_one(&mut *tx)
        .await?
    } else {
        sqlx::query_as(sqlx::AssertSqlSafe(format!(
            "SELECT count(*),count(j.notice),count(*) FILTER(WHERE j.state IN ('failed','waiting')),count(*) FILTER(WHERE j.state='failed')
             FROM jobs j JOIN assets a ON j.asset=a.id WHERE a.owner=?1 AND {scope}")))
            .bind(&u.id).bind(&filter.batch).bind(updated).bind(seq).fetch_one(&mut *tx).await?
    };
    let priority = if filter.batch.is_some() {
        "CASE WHEN j.state IN ('failed','waiting') THEN 0 WHEN j.state='running' THEN 1 ELSE 2 END"
    } else {
        "0"
    };
    let order = if filter.batch.is_none() {
        "j.updated DESC,j.rowid DESC"
    } else {
        "priority,j.updated DESC,j.rowid DESC"
    };
    let rows=sqlx::query(sqlx::AssertSqlSafe(format!("WITH page AS (
        SELECT a.id,a.title,a.batch,i.expires,j.state,j.progress,j.error,j.attempt,a.original_size,
               j.notice,j.outcome,j.updated,j.rowid seq,{priority} priority,
               coalesce(nullif(a.path,''),a.name) path
        FROM jobs j JOIN assets a ON j.asset=a.id JOIN imports i ON a.batch=i.id
        WHERE a.owner=?1 AND {scope} AND (NOT ?5 OR j.notice IS NOT NULL)
        ORDER BY {order} LIMIT ?6 OFFSET ?7
    )
    SELECT page.*,
        (SELECT coalesce(sum(size),0) FROM variants WHERE asset=page.id AND purpose IN ('main','thumb','reader960','source')) total,
        m.mime,m.size main_size,CASE WHEN m.id IS NOT NULL THEN page.outcome END verified_outcome
    FROM page LEFT JOIN variants m ON page.state='done' AND m.asset=page.id
        AND m.purpose='main' AND m.verified=1
    ORDER BY priority,updated DESC,seq DESC")))
        .bind(&u.id).bind(&filter.batch).bind(updated).bind(seq).bind(filter.notices).bind(limit).bind(filter.offset).fetch_all(&mut *tx).await?;
    tx.commit().await?;

    let stages = app.resources.stages.member(&u.id);
    let items = rows
        .into_iter()
        .map(|r| Job {
            memory_wait: app.resources.stages.memory_wait(&u.id, r.get("id")),
            stage: if r.get::<&str, _>("state") == "running" {
                stages.get(r.get::<&str, _>("id")).copied()
            } else {
                None
            },
            id: r.get("id"),
            title: r.get("title"),
            path: r.get("path"),
            batch: r.get("batch"),
            expires: r.get("expires"),
            state: r.get("state"),
            progress: r.get("progress"),
            attempt: r.get("attempt"),
            original: r.get("original_size"),
            main_size: r.get("main_size"),
            outcome: r.get("verified_outcome"),
            total: r.get("total"),
            error: r
                .get::<Option<&str>, _>("error")
                // Older workers reported retention even if verifying the source failed.
                .map(|key| match key {
                    "输出验证失败，已保留原件" => "输出验证失败",
                    other => other,
                })
                .map(|key| crate::http::language::message(key).to_owned()),
            notice: r
                .get::<Option<&str>, _>("notice")
                .map(|key| crate::http::language::notice(key).to_owned()),
            mime: r.get("mime"),
        })
        .collect();
    let covers = covers::status(&app, &u).await?;
    u.check()?;
    Ok(Json(Jobs {
        activity: None,
        incomplete,
        groups: Vec::new(),
        items,
        covers,
        total,
        notices,
        attention,
        failed,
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
    let mut tx = app.transaction().await?;
    sqlx::query("UPDATE jobs SET state='waiting' WHERE asset=? AND asset IN (SELECT id FROM assets WHERE owner=?) AND state IN ('pending','running') RETURNING asset")
    .bind(&asset).bind(&u.id).fetch_one(&mut *tx).await?;
    tx.commit().await?;
    if let Some(g) = app.grants.write().await.remove(&asset) {
        g.cancel.cancel()
    }
    super::events::changed(&app, &u.id);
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
    let mut tx = app.transaction().await?;
    sqlx::query("UPDATE jobs SET state='pending',progress=0,error=NULL WHERE asset=? AND state='failed' RETURNING asset").bind(&asset).fetch_one(&mut *tx).await?;
    tx.commit().await?;
    app.grants.write().await.insert(asset, grant);
    super::events::changed(&app, &u.id);
    ok()
}

#[utoipa::path(
    post,
    path = "/job-batches/{batch}/retry",
    operation_id = "retryBatch",
    params(("batch" = String, Path)),
    responses((status = 200, body = Success))
)]
pub(super) async fn retry_batch(
    State(app): State<App>,
    u: User,
    Path(batch): Path<String>,
) -> Reply {
    let _gate = app.gate.lock().await;
    u.check()?;
    let mut tx = app.transaction().await?;
    let rows = sqlx::query(
        "SELECT a.id,a.wrapped,i.expires FROM assets a JOIN jobs j ON a.id=j.asset
         JOIN imports i ON a.batch=i.id
         WHERE a.batch=? AND a.owner=? AND j.state='failed'",
    )
    .bind(&batch)
    .bind(&u.id)
    .fetch_all(&mut *tx)
    .await?;
    if rows.is_empty() {
        return Err(conflict("没有可重试的任务"));
    }
    let Some(end) = rows[0]
        .get::<Option<i64>, _>("expires")
        .filter(|end| *end > now())
    else {
        return Err(conflict("需要重新授权"));
    };
    let mut grants = vec![];
    for r in rows {
        let a: String = r.get("id");
        let g = Grant::new(&u.id, end, objects::asset_key(&u, &a, r.get("wrapped"))?);
        sqlx::query(
            "UPDATE jobs SET state='pending',progress=0,error=NULL
             WHERE asset=? AND state='failed' RETURNING asset",
        )
        .bind(&a)
        .fetch_one(&mut *tx)
        .await?;
        grants.push((a, g));
    }
    tx.commit().await?;
    app.grants.write().await.extend(grants);
    super::events::changed(&app, &u.id);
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
    super::events::changed(&app, &u.id);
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
    let ids = super::discard::remove(&mut tx, &u, &[asset]).await?;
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
