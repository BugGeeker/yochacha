use crate::auth::User;
use crate::http::error::{Reply, Success, conflict, denied, ok};
use crate::objects::asset_key;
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
    let _gate = app.gate.lock().await;
    u.check()?;
    let mut tx = app.transaction().await?;
    let state: String = sqlx::query_scalar("SELECT state FROM imports WHERE owner=? AND id=?")
        .bind(&u.id)
        .bind(&batch)
        .fetch_one(&mut *tx)
        .await?;
    if state == "committed" {
        return ok();
    }
    let rows = sqlx::query(
        "SELECT id,grouping,pending_creator,wrapped,original_size FROM assets WHERE batch=? ORDER BY position",
    )
    .bind(&batch)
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
            .bind(u.encrypted)
            .fetch_one(&mut *tx)
            .await?;
    let end = yo_domain::deadline(now(), hours).ok_or_else(denied)?;
    let mut groups: HashMap<(String, String), String> = HashMap::new();
    let mut grants = Vec::new();
    for r in rows {
        let a: String = r.get("id");
        let group: &str = r.get("grouping");
        let creator: &str = r.get("pending_creator");
        let key = (creator.to_ascii_lowercase(), group.to_owned());
        sqlx::query("UPDATE assets SET pending_creator='' WHERE id=? AND visible=0")
            .bind(&a)
            .execute(&mut *tx)
            .await?;
        if !group.is_empty() {
            let cid = if let Some(cid) = group.strip_prefix("existing:") {
                cid.to_string()
            } else if let Some(cid) = groups.get(&key) {
                cid.clone()
            } else {
                let cid = collections::new_collection(
                    &mut tx,
                    &u.id,
                    // 已落库的待补传批次可能早于分组前缀规则。
                    group.strip_prefix("new:").unwrap_or(group),
                    creator,
                    0,
                )
                .await?;
                groups.insert(key, cid.clone());
                cid
            };
            let pos: i64 = sqlx::query_scalar(
                "SELECT coalesce(max(position),-1)+1 FROM collection_items WHERE collection=?",
            )
            .bind(&cid)
            .fetch_one(&mut *tx)
            .await?;
            collections::attach(&mut tx, &u, &cid, &a, pos, Some(&batch)).await?;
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
        grants.push((
            a.clone(),
            jobs::Grant::new(&u.id, end, asset_key(&u, &a, r.get("wrapped"))?),
        ));
    }
    super::settings::Processing::remember(&mut tx, &batch, &u.id).await?;
    sqlx::query("UPDATE imports SET state='committed',expires=? WHERE id=?")
        .bind(end)
        .bind(&batch)
        .execute(&mut *tx)
        .await?;
    u.check()?;
    tx.commit().await?;
    app.grants.write().await.extend(grants);
    ok()
}
