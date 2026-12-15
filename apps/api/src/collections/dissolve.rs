use crate::auth::User;
use crate::http::error::{Reply, Result, Success, conflict, ok};
use crate::objects::discard;
use crate::state::{App, Tx};
use axum::extract::{Path, Query, State};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Options {
    // 旧客户端的确认框承诺保留文件，只有新版确认后才发送此参数。
    delete_exclusive_at_revision: Option<i64>,
}

#[utoipa::path(
    delete,
    path = "/collections/{id}",
    operation_id = "deleteCollection",
    params(("id" = String, Path), ("deleteExclusiveAtRevision" = Option<i64>, Query)),
    responses((status = 200, body = Success))
)]
pub(super) async fn remove_collection(
    State(app): State<App>,
    u: User,
    Path(cid): Path<String>,
    Query(options): Query<Options>,
) -> Reply {
    let gate = app.gate.lock().await;
    let mut tx = app.transaction().await?;
    let revision =
        sqlx::query_scalar::<_, i64>("SELECT revision FROM collections WHERE id=? AND owner=?")
            .bind(&cid)
            .bind(&u.id)
            .fetch_one(&mut *tx)
            .await?;
    let mut objects = Vec::new();
    if let Some(expected) = options.delete_exclusive_at_revision {
        if expected != revision {
            return Err(conflict("作品集已变更，请刷新"));
        }
        if sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT 1 FROM collection_items i
            JOIN assets a ON a.id=i.asset WHERE i.collection=? AND a.visible=0)",
        )
        .bind(&cid)
        .fetch_one(&mut *tx)
        .await?
        {
            return Err(conflict(
                "作品集还有未完成的导入，请先在处理任务中完成或放弃",
            ));
        }
        objects = remove_exclusive(&mut tx, &cid, &u.id).await?;
    }
    sqlx::query("DELETE FROM collections WHERE id=? AND owner=?")
        .bind(&cid)
        .bind(&u.id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM tags WHERE owner=? AND target=? AND kind='collection'")
        .bind(&u.id)
        .bind(cid)
        .execute(&mut *tx)
        .await?;
    u.check()?;
    tx.commit().await?;
    drop(gate);
    // 先提交可恢复的清理记录，文件删除中断时由启动恢复重试。
    for v in objects {
        if discard(&app, &v).await.is_err() {
            tracing::warn!("Deferred collection object cleanup until restart");
        }
    }
    ok()
}

async fn remove_exclusive(tx: &mut Tx<'_>, cid: &str, owner: &str) -> Result<Vec<String>> {
    // 在同一个写事务内冻结本次范围，不能波及其他未归类的媒体。
    let ids = sqlx::query_scalar::<_, String>(
        "SELECT a.id FROM collection_items i JOIN assets a ON a.id=i.asset
         WHERE i.collection=?1 AND a.owner=?2 AND a.visible=1
         AND NOT EXISTS(SELECT 1 FROM collection_items j WHERE j.asset=a.id AND j.collection<>?1)
         AND NOT EXISTS(SELECT 1 FROM collections c WHERE c.cover=a.id AND c.id<>?1)",
    )
    .bind(cid)
    .bind(owner)
    .fetch_all(&mut **tx)
    .await?;
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let ids = serde_json::json!(ids).to_string();
    sqlx::query("UPDATE collections SET cover=NULL WHERE id=?")
        .bind(cid)
        .execute(&mut **tx)
        .await?;
    let objects = sqlx::query_scalar::<_, String>(
        "INSERT INTO staging(id)
         SELECT id FROM variants WHERE asset IN (SELECT value FROM json_each(?1))
         RETURNING id",
    )
    .bind(&ids)
    .fetch_all(&mut **tx)
    .await?;
    for sql in [
        "DELETE FROM tags WHERE kind='asset' AND target IN (SELECT value FROM json_each(?))",
        "DELETE FROM assets WHERE id IN (SELECT value FROM json_each(?))",
    ] {
        sqlx::query(sql).bind(&ids).execute(&mut **tx).await?;
    }
    Ok(objects)
}
