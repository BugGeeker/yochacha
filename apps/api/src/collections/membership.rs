use crate::auth::User;
use crate::gallery::{Collection, detail};
use crate::http::error::{Reply, Result, bad, conflict};
use crate::state::App;
use axum::Json;
use axum::extract::{Path, State};
use serde::Deserialize;
use sqlx::Row;

#[derive(utoipa::ToSchema, serde::Serialize)]
pub(super) struct Revision {
    ok: bool,
    revision: i64,
}

#[derive(Deserialize, utoipa::ToSchema)]
pub(super) struct Items {
    revision: i64,
    items: Vec<String>,
    audience: Option<String>,
}

#[derive(Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct Order {
    revision: i64,
    mode: String,
    #[serde(default)]
    asset_ids: Vec<String>,
}

#[utoipa::path(
    put,
    path = "/collections/{id}/order",
    operation_id = "setOrder",
    params(("id" = String, Path)),
    request_body = Order,
    responses((status = 200, body = Collection))
)]
pub(super) async fn order(
    State(app): State<App>,
    u: User,
    Path(cid): Path<String>,
    Json(req): Json<Order>,
) -> Result<Json<Collection>> {
    if !matches!(req.mode.as_str(), "manual" | "global" | "original") {
        return Err(bad("未知顺序"));
    }
    let mut tx = app.transaction().await?;
    let revision: i64 =
        sqlx::query_scalar("SELECT revision FROM collections WHERE owner=? AND id=?")
            .bind(&u.id)
            .bind(&cid)
            .fetch_one(&mut *tx)
            .await?;
    if revision != req.revision {
        return Err(conflict("作品集已变更，请重新打开排序"));
    }
    if req.mode == "manual" {
        // Keep unpublished items in their reserved positions while sorting.
        let slots = sqlx::query_as::<_, (String,i64)>(
            "SELECT asset,i.position FROM collection_items i JOIN assets a ON a.id=i.asset WHERE collection=? AND a.visible=1 ORDER BY i.position,i.asset",
        )
        .bind(&cid)
        .fetch_all(&mut *tx)
        .await?;
        let mut members = slots
            .iter()
            .map(|(id, _)| id)
            .collect::<std::collections::HashSet<_>>();
        if members.len() != req.asset_ids.len()
            || !req.asset_ids.iter().all(|id| members.remove(id))
        {
            return Err(bad("请提交全部作品且不重复"));
        }
        for ((_, position), id) in slots.iter().zip(&req.asset_ids) {
            sqlx::query("UPDATE collection_items SET position=? WHERE collection=? AND asset=?")
                .bind(position)
                .bind(&cid)
                .bind(id)
                .execute(&mut *tx)
                .await?;
        }
    }
    sqlx::query("UPDATE collections SET revision=revision+1,order_mode=? WHERE id=?")
        .bind(req.mode)
        .bind(&cid)
        .execute(&mut *tx)
        .await?;
    u.check()?;
    tx.commit().await?;
    detail(State(app), u, Path(cid)).await
}

#[utoipa::path(
    put,
    path = "/collections/{id}/items",
    operation_id = "setMembership",
    params(("id" = String, Path)),
    request_body = Items,
    responses((status = 200, body = Revision))
)]
pub(super) async fn membership(
    State(app): State<App>,
    u: User,
    Path(cid): Path<String>,
    Json(req): Json<Items>,
) -> Reply<Revision> {
    let mut tx = app.transaction().await?;
    let n = sqlx::query(
        "UPDATE collections SET revision=revision+1 WHERE id=? AND owner=? AND revision=?",
    )
    .bind(&cid)
    .bind(&u.id)
    .bind(req.revision)
    .execute(&mut *tx)
    .await?;
    if n.rows_affected() == 0 {
        return Err(conflict("作品集已变更，请刷新"));
    }
    let wanted: std::collections::HashSet<_> = req.items.iter().collect();
    if wanted.len() != req.items.len() {
        return Err(conflict("重复的作品"));
    }
    let rows = sqlx::query_as::<_, (String, i64)>(
        "SELECT asset,i.position FROM collection_items i JOIN assets a ON a.id=i.asset WHERE collection=? AND a.visible=1",
    )
    .bind(&cid)
    .fetch_all(&mut *tx)
    .await?;
    let mut pos: i64 = sqlx::query_scalar(
        "SELECT coalesce(max(position),-1) FROM collection_items WHERE collection=?",
    )
    .bind(&cid)
    .fetch_one(&mut *tx)
    .await?;
    let mut old = std::collections::HashSet::new();
    for (asset, _) in rows {
        if !wanted.contains(&asset) {
            sqlx::query("DELETE FROM collection_items WHERE collection=? AND asset=?")
                .bind(&cid)
                .bind(&asset)
                .execute(&mut *tx)
                .await?;
        }
        old.insert(asset);
    }
    let additions: Vec<_> = req.items.iter().filter(|a| !old.contains(*a)).collect();
    if !additions.is_empty() {
        // Old image/video clients do not send an audience. PDFs always require it
        // for a shared destination, including through the membership endpoint.
        if req.audience.is_some()
            || sqlx::query_scalar::<_, bool>(
                "SELECT EXISTS(SELECT 1 FROM assets WHERE owner=? AND kind='pdf'
             AND id IN (SELECT value FROM json_each(?)))",
            )
            .bind(&u.id)
            .bind(serde_json::json!(additions).to_string())
            .fetch_one(&mut *tx)
            .await?
        {
            super::check_audience(&mut tx, &cid, req.audience.as_deref().unwrap_or_default())
                .await?;
        }
        for a in additions {
            pos += 1;
            let key = if u.encrypted {
                let wrapped =
                    sqlx::query_scalar("SELECT wrapped FROM assets WHERE id=? AND owner=?")
                        .bind(a)
                        .bind(&u.id)
                        .fetch_one(&mut *tx)
                        .await?;
                crate::objects::asset_key(&u, a, wrapped)?
            } else {
                None
            };
            attach(&mut tx, &u.id, key.as_ref(), &cid, a, pos, None).await?;
        }
    }
    sqlx::query("UPDATE collections SET cover=NULL WHERE id=?1 AND NOT EXISTS(SELECT 1 FROM collection_items WHERE collection=?1 AND asset=cover)").bind(&cid).execute(&mut *tx).await?;
    sqlx::query("DELETE FROM share_keys WHERE grant_id IN(SELECT id FROM shares WHERE collection=?1) AND asset NOT IN(SELECT asset FROM collection_items WHERE collection=?1)").bind(&cid).execute(&mut *tx).await?;
    queue_cover(&mut tx, &cid).await?;
    u.check()?;
    tx.commit().await?;
    Ok(Json(Revision {
        ok: true,
        revision: req.revision + 1,
    }))
}

pub(super) async fn queue_cover(tx: &mut sqlx::SqliteConnection, cid: &str) -> Result<()> {
    sqlx::query("DELETE FROM cover_queue WHERE collection=?")
        .bind(cid)
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO cover_queue(collection) SELECT id FROM collections WHERE id=? AND cover IS NULL").bind(cid).execute(&mut *tx).await?;
    Ok(())
}

pub async fn attach(
    tx: &mut sqlx::SqliteConnection,
    owner: &str,
    key: Option<&yo_crypto::Key>,
    cid: &str,
    a: &str,
    pos: i64,
    committing: Option<&str>,
) -> Result<()> {
    // Only commit may reserve a position for an unpublished item from its own batch.
    sqlx::query(
        "SELECT wrapped FROM assets WHERE owner=?1 AND id=?2 AND (visible=1 OR batch=?4)
      AND EXISTS(SELECT 1 FROM collections WHERE owner=?1 AND id=?3)",
    )
    .bind(owner)
    .bind(a)
    .bind(cid)
    .bind(committing)
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query("INSERT INTO collection_items(collection,asset,position,original_position) SELECT ?1,?2,?3,coalesce(max(original_position),-1)+1 FROM collection_items WHERE collection=?1")
        .bind(cid)
        .bind(a)
        .bind(pos)
        .execute(&mut *tx)
        .await?;
    queue_cover(tx, cid).await?;
    if let Some(key) = key {
        let grants=sqlx::query("SELECT s.id,u.public_key FROM shares s JOIN users u ON s.recipient=u.id WHERE s.collection=?").bind(cid).fetch_all(&mut *tx).await?;
        for g in grants {
            super::shares::wrap_key(tx, key, g.get("id"), g.get("public_key"), a).await?
        }
    }
    Ok(())
}
