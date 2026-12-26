use super::{OrganizeRequest, OrganizeResult, changed, plan::Plan};
use crate::{
    auth::User,
    collections::{credits, membership, metadata, shares, tags},
    http::error::{Result, conflict},
    studios,
};
use std::collections::BTreeMap;

// Use INSERT (not a changed collection id) to fire the same derived-media
// and publication-order triggers as a normal attach. Read grants once.
async fn append(tx: &mut sqlx::SqliteConnection, u: &User, id: &str, ids: &[String]) -> Result<()> {
    if ids.is_empty() {
        return Ok(());
    }
    let data = serde_json::json!(ids).to_string();
    let (pos,original):(i64,i64)=sqlx::query_as("SELECT coalesce(max(position),-1)+1,coalesce(max(original_position),-1)+1 FROM collection_items WHERE collection=?")
        .bind(id).fetch_one(&mut *tx).await?;
    // Keep json_each outermost. Otherwise SQLite can scan the full ID list
    // for every visible asset owned by the user.
    let n = sqlx::query(
        "INSERT INTO collection_items(collection,asset,position,original_position)
        SELECT ?1,a.id,?2+j.key,?3+j.key FROM json_each(?4) j CROSS JOIN assets a ON a.id=j.value
        WHERE a.owner=?5 AND a.visible=1",
    )
    .bind(id)
    .bind(pos)
    .bind(original)
    .bind(&data)
    .bind(&u.id)
    .execute(&mut *tx)
    .await?;
    if n.rows_affected() != ids.len() as u64 {
        return Err(changed());
    }
    if u.encrypted {
        let grants=sqlx::query_as::<_,(String,Vec<u8>)>("SELECT s.id,u.public_key FROM shares s JOIN users u ON s.recipient=u.id WHERE s.collection=?")
            .bind(id).fetch_all(&mut *tx).await?;
        if !grants.is_empty() {
            let keys=sqlx::query_as::<_,(String,Option<Vec<u8>>)>("SELECT a.id,a.wrapped FROM json_each(?2) j CROSS JOIN assets a ON a.id=j.value WHERE a.owner=?1")
                .bind(&u.id).bind(data).fetch_all(&mut *tx).await?;
            for (asset, wrapped) in keys {
                u.check()?;
                let key = crate::objects::asset_key(u, &asset, wrapped)?.ok_or_else(changed)?;
                for (grant, public) in &grants {
                    shares::wrap_key(tx, &key, grant, public, &asset).await?
                }
            }
        }
    }
    Ok(())
}

async fn finalize(tx: &mut sqlx::SqliteConnection, owner: &str, id: &str) -> Result<i64> {
    let rev=sqlx::query_scalar("UPDATE collections SET revision=revision+1,
        cover=CASE WHEN EXISTS(SELECT 1 FROM collection_items WHERE collection=?1 AND asset=cover) THEN cover END
        WHERE id=?1 AND owner=?2 RETURNING revision")
        .bind(id).bind(owner).fetch_one(&mut *tx).await?;
    membership::queue_cover(tx, id).await?;
    Ok(rev)
}

pub(super) async fn apply(
    tx: &mut sqlx::SqliteConnection,
    u: &User,
    req: &OrganizeRequest,
    p: Plan,
) -> Result<OrganizeResult> {
    use OrganizeRequest::*;
    let info = &p.view.target;
    let target = match req {
        Merge { target_id, .. } | Move { target_id, .. } => target_id.clone(),
        Split { .. } => {
            let id = metadata::new_collection(tx, &u.id, &info.title, &[], 0, None).await?;
            sqlx::query("UPDATE collections SET order_mode='manual',category=? WHERE id=?")
                .bind(&info.category)
                .bind(&id)
                .execute(&mut *tx)
                .await?;
            id
        }
    };
    append(tx, u, &target, &p.additions).await?;
    let mut revisions = BTreeMap::new();
    match req {
        Merge { metadata, .. } => {
            if let Some(m) = metadata {
                let change_studio = m.studio_id.is_some() || m.studio.is_some();
                let studio = studios::resolve(
                    tx,
                    &u.id,
                    m.studio_id.as_ref().and_then(|id| id.as_deref()),
                    m.studio.as_ref().and_then(|name| name.as_deref()),
                )
                .await?;
                credits::replace(tx, &u.id, &target, &m.creators).await?;
                sqlx::query("DELETE FROM cover_choices WHERE collection=?1 AND EXISTS(SELECT 1 FROM collections WHERE id=?1 AND cover IS NOT ?2)")
                    .bind(&target).bind(&info.cover).execute(&mut *tx).await?;
                sqlx::query(
                    "UPDATE collections SET title=?,issue=?,
                    studio=CASE WHEN ? THEN ? ELSE studio END,cover=? WHERE id=? AND owner=?",
                )
                .bind(&info.title)
                .bind(m.issue)
                .bind(change_studio)
                .bind(studio)
                .bind(&info.cover)
                .bind(&target)
                .bind(&u.id)
                .execute(&mut *tx)
                .await?;
            }
            tags::write_tags(tx, &u.id, &target, "collection", info.tags.clone()).await?;
            for source in &p.view.removed_collection_ids {
                // Never call dissolve: that endpoint also removes exclusive assets.
                let n=sqlx::query("DELETE FROM collections WHERE id=?1 AND owner=?2 AND NOT EXISTS(
                    SELECT asset FROM collection_items WHERE collection=?1 EXCEPT SELECT asset FROM collection_items WHERE collection=?3)")
                    .bind(source).bind(&u.id).bind(&target).execute(&mut *tx).await?;
                if n.rows_affected() != 1 {
                    return Err(changed());
                }
                sqlx::query("DELETE FROM tags WHERE owner=? AND target=? AND kind='collection'")
                    .bind(&u.id)
                    .bind(source)
                    .execute(&mut *tx)
                    .await?;
                sqlx::query("DELETE FROM fnos_groups WHERE collection=?")
                    .bind(source)
                    .execute(&mut *tx)
                    .await?;
            }
        }
        Move {
            source_id,
            asset_ids,
            keep_source,
            ..
        }
        | Split {
            source_id,
            asset_ids,
            keep_source,
            ..
        } => {
            if !keep_source {
                let data = serde_json::json!(asset_ids).to_string();
                let n=sqlx::query("DELETE FROM collection_items WHERE collection=? AND asset IN (SELECT value FROM json_each(?))
                    AND EXISTS(SELECT 1 FROM collection_items t WHERE t.collection=? AND t.asset=collection_items.asset)")
                    .bind(source_id).bind(&data).bind(&target).execute(&mut *tx).await?;
                if n.rows_affected() != asset_ids.len() as u64 {
                    return Err(changed());
                }
                sqlx::query("DELETE FROM share_keys WHERE grant_id IN(SELECT id FROM shares WHERE collection=?) AND asset IN (SELECT value FROM json_each(?))")
                    .bind(source_id).bind(data).execute(&mut *tx).await?;
                revisions.insert(source_id.clone(), finalize(tx, &u.id, source_id).await?);
            } else if p.additions.is_empty() {
                return Err(conflict("作品已全部收录"));
            }
        }
    }
    // Even an overlap-only move can make an item exclusive to this target.
    // Invalidate open deleteExclusiveAtRevision confirmations in that case too.
    revisions.insert(target.clone(), finalize(tx, &u.id, &target).await?);
    Ok(OrganizeResult {
        target_id: target,
        target_count: p.view.counts.last().ok_or_else(changed)?.after,
        added_count: p.additions.len(),
        removed_collection_ids: p.view.removed_collection_ids,
        revisions,
    })
}
