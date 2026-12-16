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
    finish(&app, super::Access::Local(&u), &batch).await
}
pub(super) async fn finish(app: &App, u: super::Access<'_>, batch: &str) -> Reply {
    let _gate = app.gate.lock().await;
    u.check()?;
    let mut tx = app.transaction().await?;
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
        "SELECT id,grouping,pending_creator,pending_creators,pending_studio_id,pending_studio,pending_issue,wrapped,original_size FROM assets WHERE batch=? ORDER BY position",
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
        let key = (
            studio.clone(),
            creators.iter().map(CreditInput::key).collect::<Vec<_>>(),
            group,
            issue,
        );
        sqlx::query("UPDATE assets SET pending_creator='',pending_creators=NULL,pending_studio_id=NULL,pending_studio=NULL,pending_issue=0 WHERE id=? AND visible=0")
            .bind(&a)
            .execute(&mut *tx)
            .await?;
        if !group.is_empty() {
            let mapped = if let Some(task) = u.task() {
                let key = serde_json::to_string(&key).map_err(|_| denied())?;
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
                groups.insert(key, cid.clone());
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
            if let Some(task) = u.task() {
                super::fnos::restore_order(&mut tx, task, &a, &cid).await?;
            }
            sqlx::query("UPDATE collections SET revision=revision+1 WHERE id=?")
                .bind(&cid)
                .execute(&mut *tx)
                .await?;
        }
        sqlx::query("INSERT INTO jobs(asset,state,updated) VALUES(?,'pending',?)")
            .bind(&a)
            .bind(now())
            .execute(&mut *tx)
            .await?;
        grants.push((a.clone(), jobs::Grant::new(u.owner(), end, media_key)));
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
    app.grants.write().await.extend(grants);
    ok()
}
