use crate::auth::User;
use crate::http::error::{Reply, Result, Success, conflict, ok};
use crate::state::App;
use axum::{
    Json,
    extract::{Path, Query, State},
};
use std::collections::HashSet;

#[derive(serde::Deserialize)]
pub(super) struct Scope {
    all: bool,
}

#[derive(serde::Deserialize, serde::Serialize, utoipa::ToSchema)]
pub(super) struct DiscardPlan {
    all: bool,
    assets: Vec<String>,
}

async fn eligible(
    db: &mut sqlx::SqliteConnection,
    owner: &str,
    batch: &str,
    all: bool,
) -> Result<Vec<String>> {
    // The UI uses a task-scoped id across internal segments. Include only
    // unsubmitted placeholders and the still-unpublished legacy/media jobs.
    let assets = if let Some(task) = batch.strip_prefix("fnos:") {
        sqlx::query_scalar::<_,String>(
            "SELECT a.id FROM fnos_tasks t JOIN fnos_items f ON f.task=t.id
             JOIN assets a ON a.id=f.asset JOIN imports i ON i.id=a.batch
             LEFT JOIN jobs j ON j.asset=a.id
             WHERE t.id=?1 AND t.owner=?2 AND i.fnos_task=t.id AND a.owner=?2 AND i.owner=?2 AND a.visible=0
             AND NOT EXISTS (SELECT 1 FROM variants WHERE asset=a.id AND purpose='main')
             AND ((i.state='open' AND f.submitted=0 AND (f.reason IS NOT NULL OR (t.state='waiting' AND t.error IS NULL) OR ?3))
             OR (i.state='committed' AND f.submitted=1 AND (j.state IN ('failed','waiting') OR (?3 AND j.state IN ('pending','running')))
                AND EXISTS(SELECT 1 FROM variants WHERE asset=a.id AND purpose='source')))
             ORDER BY f.ordinal"
        ).bind(task).bind(owner).bind(all).fetch_all(db).await?
    } else {
        sqlx::query_scalar::<_, String>(
            "SELECT a.id FROM assets a JOIN jobs j ON a.id=j.asset JOIN imports i ON i.id=a.batch
          WHERE a.batch=?1 AND a.owner=?2 AND i.owner=?2 AND i.state='committed' AND a.visible=0
          AND (j.state IN ('failed','waiting') OR (?3 AND j.state IN ('pending','running')))
          AND EXISTS (SELECT 1 FROM variants WHERE asset=a.id AND purpose='source')
          AND NOT EXISTS (SELECT 1 FROM variants WHERE asset=a.id AND purpose='main')
          ORDER BY a.position",
        )
        .bind(batch)
        .bind(owner)
        .bind(all)
        .fetch_all(db)
        .await?
    };
    if assets.is_empty() {
        return Err(conflict("没有可放弃的任务"));
    }
    Ok(assets)
}

#[utoipa::path(get,path="/job-batches/{batch}/discard",operation_id="previewDiscard",
 params(("batch"=String,Path),("all"=bool,Query)),responses((status=200,body=DiscardPlan)))]
pub(super) async fn preview(
    State(app): State<App>,
    u: User,
    Path(batch): Path<String>,
    Query(scope): Query<Scope>,
) -> Reply<DiscardPlan> {
    let assets = eligible(&mut *app.db.acquire().await?, &u.id, &batch, scope.all).await?;
    u.check()?;
    Ok(Json(DiscardPlan {
        all: scope.all,
        assets,
    }))
}

#[utoipa::path(post,path="/job-batches/{batch}/discard",operation_id="confirmDiscard",
 params(("batch"=String,Path)), request_body=DiscardPlan,responses((status=200,body=Success)))]
pub(super) async fn confirm(
    State(app): State<App>,
    u: User,
    Path(batch): Path<String>,
    Json(plan): Json<DiscardPlan>,
) -> Reply {
    apply(app, u, batch, Some(plan)).await
}

// Existing clients may only discard failed and waiting items.
#[utoipa::path(delete,path="/job-batches/{batch}",operation_id="discardBatch",
 params(("batch"=String,Path)),responses((status=200,body=Success)))]
pub(super) async fn legacy(State(app): State<App>, u: User, Path(batch): Path<String>) -> Reply {
    apply(app, u, batch, None).await
}

async fn apply(app: App, u: User, batch: String, plan: Option<DiscardPlan>) -> Reply {
    let gate = app.gate.lock().await;
    u.check()?;
    let mut tx = app.transaction().await?;
    let assets = eligible(&mut tx, &u.id, &batch, plan.as_ref().is_some_and(|p| p.all)).await?;
    if let Some(plan) = plan {
        let seen: HashSet<_> = plan.assets.into_iter().collect();
        // Completion can shrink the set. Never extend it beyond the confirmation.
        if assets.iter().any(|id| !seen.contains(id)) {
            return Err(conflict("任务范围已变更，请重新确认"));
        }
    }
    if let Some(task) = batch.strip_prefix("fnos:") {
        let selected = serde_json::json!(assets).to_string();
        let removed=sqlx::query("DELETE FROM fnos_items WHERE task=? AND submitted=0 AND asset IN (SELECT value FROM json_each(?))")
            .bind(task).bind(selected).execute(&mut *tx).await?.rows_affected();
        if removed > 0 {
            let remaining: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM fnos_items WHERE task=? AND submitted=0)",
            )
            .bind(task)
            .fetch_one(&mut *tx)
            .await?;
            if !remaining {
                app.fnos.cancel_task(task).await;
            }
            sqlx::query(
                "UPDATE fnos_tasks SET total=total-?1,
                state=CASE WHEN ?2 THEN state WHEN total=?1 THEN 'cancelled' ELSE 'done' END,
                error=CASE WHEN ?2 THEN error END WHERE id=?3 AND owner=?4",
            )
            .bind(removed as i64)
            .bind(remaining)
            .bind(task)
            .bind(&u.id)
            .execute(&mut *tx)
            .await?;
        }
    }
    let ids = remove(&mut tx, &u, &assets).await?;
    if let Some(task) = batch.strip_prefix("fnos:") {
        sqlx::query("DELETE FROM imports WHERE fnos_task=? AND owner=? AND state='open' AND NOT EXISTS(SELECT 1 FROM assets WHERE batch=imports.id)").bind(task).bind(&u.id).execute(&mut *tx).await?;
    }
    u.check()?;
    let mut grants = app.grants.write().await;
    tx.commit().await?;
    for a in &assets {
        if let Some(g) = grants.remove(a) {
            g.cancel.cancel();
        }
    }
    drop(grants);
    super::events::changed(&app, &u.id);
    drop(gate);
    crate::objects::discard_many(&app, &ids).await;
    ok()
}

// One revision per affected collection, even for batches spanning many pages.
pub(super) async fn remove(
    tx: &mut sqlx::SqliteConnection,
    u: &User,
    assets: &[String],
) -> Result<Vec<String>> {
    let selected = serde_json::json!(assets).to_string();
    let ids=sqlx::query_scalar::<_,String>("INSERT INTO staging SELECT id FROM variants WHERE asset IN (SELECT value FROM json_each(?)) RETURNING id")
        .bind(&selected).fetch_all(&mut *tx).await?;
    sqlx::query("UPDATE collections SET revision=revision+1, cover=CASE WHEN cover IN (SELECT value FROM json_each(?1)) THEN NULL ELSE cover END
       WHERE owner=?2 AND id IN (SELECT collection FROM collection_items WHERE asset IN (SELECT value FROM json_each(?1)))")
        .bind(&selected).bind(&u.id).execute(&mut *tx).await?;
    sqlx::query(
        "INSERT OR REPLACE INTO cover_queue(collection)
       SELECT DISTINCT i.collection FROM collection_items i JOIN collections c ON c.id=i.collection
       WHERE i.asset IN (SELECT value FROM json_each(?)) AND c.owner=? AND c.cover IS NULL",
    )
    .bind(&selected)
    .bind(&u.id)
    .execute(&mut *tx)
    .await?;
    sqlx::query("DELETE FROM tags WHERE owner=? AND target IN (SELECT value FROM json_each(?)) AND kind='asset'")
        .bind(&u.id).bind(&selected).execute(&mut *tx).await?;
    let deleted = sqlx::query(
        "DELETE FROM assets WHERE id IN (SELECT value FROM json_each(?)) AND owner=? AND visible=0",
    )
    .bind(&selected)
    .bind(&u.id)
    .execute(&mut *tx)
    .await?;
    if deleted.rows_affected() != assets.len() as u64 {
        return Err(conflict("任务范围已变更，请重新确认"));
    }
    Ok(ids)
}
