use crate::auth::User;
use crate::collections::credits::{self, CreditInput};
use crate::http::error::{Reply, Success, conflict, denied, ok};

use crate::state::{App, now};
use crate::{collections, jobs};
use axum::extract::{Path, State};
use sqlx::Row;
use std::collections::HashMap;

#[utoipa::path(
    post,
    path = "/imports/{batch}/commit",
    operation_id = "commitImport",
    params(("batch" = String, Path)),
    responses((status = 200, body = Success))
)]
pub(super) async fn commit(State(app): State<App>, u: User, Path(batch): Path<String>) -> Reply {
    finish(&app, super::Access::Local(&u), &batch, None)
        .await
        .map_err(super::explain_missing(
            "提交失败，请检查导入批次和目标作品集",
        ))
}

#[derive(serde::Deserialize, utoipa::ToSchema)]
pub(super) struct AudienceReview {
    confirmed: HashMap<String, String>,
    private: std::collections::HashSet<String>,
}

#[utoipa::path(
    post,
    path = "/imports/{batch}/review",
    operation_id = "reviewImport",
    params(("batch" = String, Path)),
    request_body = AudienceReview,
    responses((status = 200, body = Success), (status = 409, description = "Audience changed"))
)]
pub(super) async fn review(
    State(app): State<App>,
    u: User,
    Path(batch): Path<String>,
    axum::Json(review): axum::Json<AudienceReview>,
) -> Reply {
    finish(&app, super::Access::Local(&u), &batch, Some(review))
        .await
        .map_err(super::explain_missing(
            "提交失败，请检查导入批次和目标作品集",
        ))
}

pub(super) async fn finish(
    app: &App,
    u: super::Access<'_>,
    batch: &str,
    review: Option<AudienceReview>,
) -> Reply {
    let _gate = app.gate.lock().await;
    u.check()?;
    let mut tx = app.import_transaction(u.task(), "commit").await?;
    let started = std::time::Instant::now();
    let state: String =
        sqlx::query_scalar("SELECT state FROM imports WHERE owner=? AND id=? AND fnos_task IS ?")
            .bind(u.owner())
            .bind(batch)
            .bind(u.task())
            .fetch_one(&mut *tx)
            .await?;
    if state == "committed" {
        return ok();
    }
    if let Some(task) = u.task() {
        super::fnos::split_failed(&mut tx, task, batch).await?;
    }
    let rows = sqlx::query(
        "SELECT id,kind,EXISTS(SELECT 1 FROM fnos_items WHERE asset=assets.id AND retried=1) retried,EXISTS(SELECT 1 FROM fnos_ready WHERE asset=assets.id) direct,grouping,pending_key,pending_album_category,pending_cover,pending_manual,pending_audience,pending_creator,pending_creators,pending_studio_id,pending_studio,pending_issue,wrapped,original_size FROM assets WHERE batch=? ORDER BY position",
    )
    .bind(batch)
    .fetch_all(&mut *tx)
    .await?;
    if rows.is_empty()
        || rows
            .iter()
            .any(|r| r.get::<Option<i64>, _>("original_size").is_none())
    {
        return Err(conflict("部分文件尚未上传完成"));
    }
    let hours: i64 =
        sqlx::query_scalar("UPDATE settings SET fixed=1 WHERE encrypted=? RETURNING hours")
            .bind(u.encrypted())
            .fetch_one(&mut *tx)
            .await?;
    let end = yo_domain::deadline(now(), hours).ok_or_else(denied)?;
    let mut groups = HashMap::<_, String>::new();
    let mut studios = HashMap::new();
    let mut grants = Vec::new();
    let mut published = std::collections::HashSet::new();
    let mut images = 0;
    // The metadata has already been snapshotted above. Clear the same batch
    // in one statement inside the atomic commit, before publishing any images.
    sqlx::query("UPDATE assets SET pending_key=NULL,pending_album_category=NULL,pending_audience=NULL,pending_cover=0,pending_manual=0,pending_creator='',pending_creators=NULL,pending_studio_id=NULL,pending_studio=NULL,pending_issue=0 WHERE batch=? AND visible=0")
        .bind(batch)
        .execute(&mut *tx)
        .await?;

    for r in &rows {
        let a: String = r.get("id");
        let media_key = u.key(&a, r.get("wrapped"))?;
        let group: &str = r.get("grouping");
        let creators: Vec<CreditInput> = match r.get::<Option<&str>, _>("pending_creators") {
            Some(json) => {
                serde_json::from_str(json).map_err(|_| crate::http::error::bad("请求参数无效"))?
            }
            None => credits::names(r.get("pending_creator")),
        };
        let issue: u32 = r.try_get("pending_issue")?;
        let studio_id: Option<&str> = r.get("pending_studio_id");
        let studio_name: Option<&str> = r.get("pending_studio");
        // Resolve each distinct input once. An ID and the same typed name
        // must map to the same album, even when the batch was resumed.
        let studio = match (studio_id, studio_name) {
            (None, None) => None,
            input => {
                if let std::collections::hash_map::Entry::Vacant(entry) = studios.entry(input) {
                    entry.insert(
                        crate::studios::resolve(&mut tx, u.owner(), studio_id, studio_name).await?,
                    );
                }
                studios[&input].clone()
            }
        };
        let legacy_key = (
            studio.clone(),
            creators.iter().map(CreditInput::key).collect::<Vec<_>>(),
            group,
            issue,
        );
        let category = r.get::<Option<&str>, _>("pending_album_category");
        let key = (
            legacy_key,
            category,
            r.get::<Option<&str>, _>("pending_key"),
        );
        // Only allow detaching or re-confirming an existing destination. Never
        // reassign an uploaded item to a new collection through a review.
        let detach = group
            .strip_prefix("existing:")
            .is_some_and(|id| review.as_ref().is_some_and(|r| r.private.contains(id)));
        if !group.is_empty() && !detach {
            let mapped = if let Some(task) = u.task().filter(|_| !groups.contains_key(&key)) {
                let key = if category.is_none() && key.2.is_none() {
                    serde_json::to_string(&key.0)
                } else {
                    serde_json::to_string(&key)
                }
                .map_err(|_| denied())?;
                let cid = sqlx::query_scalar::<_, String>(
                    "SELECT collection FROM fnos_groups WHERE task=? AND grouping=?",
                )
                .bind(task)
                .bind(&key)
                .fetch_optional(&mut *tx)
                .await?;
                Some((task, key, cid))
            } else {
                None
            };
            let cid = if let Some((_, _, Some(cid))) = &mapped {
                cid.clone()
            } else if let Some(cid) = group.strip_prefix("existing:") {
                cid.to_string()
            } else if let Some(cid) = groups.get(&key) {
                cid.clone()
            } else {
                let cid = collections::new_collection(
                    &mut tx,
                    u.owner(),
                    // 已落库的待补传批次可能早于分组前缀规则。
                    group.strip_prefix("new:").unwrap_or(group),
                    &creators,
                    issue,
                    studio.as_deref(),
                )
                .await?;
                sqlx::query("UPDATE collections SET category=?,order_mode=CASE WHEN ? THEN 'manual' ELSE order_mode END WHERE id=?")
                    .bind(category).bind(r.get::<bool,_>("pending_manual"))
                    .bind(&cid)
                    .execute(&mut *tx)
                    .await?;
                cid
            };
            if let Some((task, key, None)) = mapped {
                sqlx::query("INSERT INTO fnos_groups VALUES(?,?,?)")
                    .bind(task)
                    .bind(key)
                    .bind(&cid)
                    .execute(&mut *tx)
                    .await?;
            }
            groups.entry(key).or_insert_with(|| cid.clone());
            // An absent audience must not authorize an existing shared album.
            // A new fnOS group inherits later shares, including on retry.
            if (u.task().is_some() && group.starts_with("existing:"))
                || r.get::<&str, _>("kind") == "pdf"
                || r.get::<Option<&str>, _>("pending_audience").is_some()
            {
                let seen = review
                    .as_ref()
                    .and_then(|r| r.confirmed.get(&cid))
                    .map(String::as_str)
                    .or_else(|| r.get::<Option<&str>, _>("pending_audience"))
                    .unwrap_or_default();
                collections::check_audience(&mut tx, &cid, seen).await?;
            }
            if group.starts_with("new:") && r.get::<bool, _>("pending_cover") {
                sqlx::query("UPDATE collections SET cover=? WHERE id=?")
                    .bind(&a)
                    .bind(&cid)
                    .execute(&mut *tx)
                    .await?;
            }
            let pos: i64 = sqlx::query_scalar(
                "SELECT coalesce(max(position),-1)+1 FROM collection_items WHERE collection=?",
            )
            .bind(&cid)
            .fetch_one(&mut *tx)
            .await?;
            collections::attach(
                &mut tx,
                u.owner(),
                media_key.as_ref(),
                &cid,
                &a,
                pos,
                Some(batch),
            )
            .await?;
            if let Some(task) = u.task()
                && r.get::<bool, _>("retried")
            {
                super::fnos::restore_order(&mut tx, task, &a, &cid).await?;
            }
            sqlx::query("UPDATE collections SET revision=revision+1 WHERE id=?")
                .bind(&cid)
                .execute(&mut *tx)
                .await?;
        }
        if u.task().is_some() && r.get::<bool, _>("direct") {
            jobs::direct::publish(&mut tx, &a).await?;
            images += 1;
            published.insert(u.owner().to_owned());
            published.extend(sqlx::query_scalar::<_,String>("SELECT s.recipient FROM shares s JOIN collection_items i ON i.collection=s.collection WHERE i.asset=?").bind(&a).fetch_all(&mut *tx).await?);
            continue;
        }
        grants.push((a, jobs::Grant::new(u.owner(), end, media_key)));
    }
    // Keep rowid order for the scheduler. Direct images already have a done
    // job and never appear in grants. Stay below SQLite's legacy bind limit.
    let updated = now();
    for chunk in grants.chunks(400) {
        let mut insert = sqlx::QueryBuilder::new("INSERT INTO jobs(asset,state,updated) ");
        insert.push_values(chunk, |mut row, (asset, _)| {
            row.push_bind(asset).push("'pending'").push_bind(updated);
        });
        insert.build().execute(&mut *tx).await?;
    }
    super::settings::Processing::remember(&mut tx, batch, u.owner()).await?;
    sqlx::query("UPDATE imports SET state='committed',expires=? WHERE id=?")
        .bind(end)
        .bind(batch)
        .execute(&mut *tx)
        .await?;
    if let Some(task) = u.task() {
        sqlx::query(
            "UPDATE fnos_items SET submitted=1,path='',root='',stamp=''
                     WHERE task=? AND asset IN (SELECT id FROM assets WHERE batch=?)",
        )
        .bind(task)
        .bind(batch)
        .execute(&mut *tx)
        .await?;
        // A restart between the final commit and worker teardown must not
        // leave an already completed import asking for a new authorization.
        sqlx::query(
            "UPDATE fnos_tasks SET state='done' WHERE id=?1 AND state='running'
                     AND NOT EXISTS (SELECT 1 FROM fnos_items WHERE task=?1 AND submitted=0)",
        )
        .bind(task)
        .execute(&mut *tx)
        .await?;
    }
    u.check()?;
    tx.commit().await?;
    if let Some(task) = u.task() {
        let elapsed_ms = started.elapsed().as_millis() as u64;
        if elapsed_ms >= 500 || rows.len() >= 1000 {
            tracing::info!(
                task,
                batch,
                items = rows.len(),
                elapsed_ms,
                "fnOS batch commit"
            );
        }
    }
    app.grants.write().await.extend(grants);
    if !published.is_empty() {
        app.resources.rates.published(u.owner(), images, "image");
        app.media_activity.record(images);
        let mut events = app.cover_events.lock().unwrap();
        for uid in published {
            *events.entry(uid).or_default() += 1;
        }
    }
    ok()
}
