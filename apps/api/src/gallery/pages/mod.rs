//! Read-only collection windows. Editing and downloads keep their full-list contracts.
mod cursor;
mod keys;

use super::{Card, item};
use crate::auth::User;
use crate::http::error::{Result, bad, conflict};
use crate::state::App;
use axum::{
    Json,
    extract::{Path, Query, State},
};
use cursor::{Cursor, Key, Scope};
use keys::Order;
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
pub(super) struct Window {
    grant: Option<String>,
    after: Option<String>,
    before: Option<String>,
    around: Option<String>,
    limit: Option<i64>,
}

#[derive(Serialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct CollectionPage {
    // Only initial and around requests need the header.
    album: Option<Card>,
    revision: i64,
    start: i64,
    total: i64,
    items: Vec<Card>,
    #[schema(required)]
    previous_cursor: Option<String>,
    #[schema(required)]
    next_cursor: Option<String>,
}

#[utoipa::path(get,path="/collections/{id}/items",operation_id="getCollectionPage",
 params(("id"=String,Path),("grant"=Option<String>,Query),("limit"=Option<i64>,Query),
 ("after"=Option<String>,Query),("before"=Option<String>,Query),("around"=Option<String>,Query)),
 responses((status=200,body=CollectionPage)))]
pub(super) async fn read(
    State(app): State<App>,
    u: User,
    Path(cid): Path<String>,
    Query(q): Query<Window>,
) -> Result<Json<CollectionPage>> {
    let limit = q.limit.unwrap_or(96);
    if !(1..=384).contains(&limit)
        || [q.after.as_ref(), q.before.as_ref(), q.around.as_ref()]
            .iter()
            .flatten()
            .count()
            > 1
    {
        return Err(bad("分页位置无效"));
    }
    let mut tx = app.db.begin().await?;
    let grant = q.grant.as_deref();
    let (revision,mode):(i64,String)=sqlx::query_as(
        "SELECT revision,CASE
         WHEN order_mode='global' AND (SELECT presentation FROM collection_layout WHERE id=?1) IN ('comic','periodical') THEN 'series'
         WHEN order_mode='global' THEN (SELECT video_position FROM settings) ELSE order_mode END
         FROM collections WHERE id=?1 AND ((owner=?2 AND ?3 IS NULL)
            OR EXISTS(SELECT 1 FROM shares WHERE recipient=?2 AND collection=?1 AND id=?3))")
        .bind(&cid).bind(&u.id).bind(grant).fetch_one(&mut *tx).await?;
    let scope = Scope {
        collection: &cid,
        grant,
        secret: u.page_key(),
    };
    let order = Order {
        cid: &cid,
        mode: &mode,
    };
    let before = q.before.is_some();
    let (start, total, keys, album) = if let Some(token) = q.before.or(q.after) {
        let c = scope.decode(&token, before, revision, &mode)?;
        let keys = order.walk(&mut tx, Some(&c.key), before, limit).await?;
        let start = if before {
            c.start - keys.len() as i64
        } else {
            c.start
        };
        (start, c.total, keys, None)
    } else {
        let album = header(&mut tx, &cid, grant).await?;
        let total = album.count;
        let (start, keys) = match q.around {
            Some(id) if total > limit => order.around(&mut tx, &id, total, limit).await?,
            _ => (0, order.walk(&mut tx, None, false, limit).await?),
        };
        (start, total, keys, Some(album))
    };
    let items = cards(&mut tx, &keys, grant).await?;
    let end = start + items.len() as i64;
    if items.len() != keys.len() || (items.is_empty() && total > 0) || start < 0 || end > total {
        return Err(conflict("作品集已变更，请刷新"));
    }
    tx.commit().await?;
    u.check()?;
    let token = |key, before, start| {
        scope.encode(&Cursor {
            key,
            before,
            start,
            total,
            revision,
            order: mode.clone(),
        })
    };

    let next_cursor = if end < total {
        keys.last().cloned().map(|k| token(k, false, end))
    } else {
        None
    };
    let previous_cursor = if start > 0 {
        keys.first().cloned().map(|k| token(k, true, start))
    } else {
        None
    };
    Ok(Json(CollectionPage {
        album,
        revision,
        start,
        total,
        items,
        next_cursor,
        previous_cursor,
    }))
}

async fn header(tx: &mut sqlx::SqliteConnection, cid: &str, grant: Option<&str>) -> Result<Card> {
    let row=sqlx::query("WITH card AS MATERIALIZED (SELECT * FROM collection_cards WHERE id=?1)
        SELECT c.id,c.category,c.title,'collection' kind,NULL creator,c.issue,c.studio,s.name studio_name,NULL author,c.effective cover,
          (SELECT count(*) FROM collection_items WHERE collection=c.id AND media_class>=0) n,
          coalesce((SELECT group_concat(name) FROM tags WHERE target=c.id AND owner=c.owner AND kind='collection'),'') tags,
          v.id thumbnail,f.x fx,f.y fy,NULL width,NULL height,NULL duration,NULL filename
        FROM card c LEFT JOIN studios s ON s.id=c.studio AND s.owner=c.owner
        LEFT JOIN variants v ON v.asset=c.effective AND v.purpose='thumb'
        LEFT JOIN cover_analysis f ON f.thumb=v.id").bind(cid).fetch_one(&mut *tx).await?;
    let mut card = item(&row, grant);
    if grant.is_none() {
        let creators = crate::collections::credits::read(tx, cid).await?;
        card.creator_id = Some(creators.first().map(|c| c.id.clone()));
        card.author = creators.first().map(|c| c.name.clone());
        card.creator_count = Some(creators.len() as i64);
        card.creators = Some(creators);
    }
    Ok(card)
}

async fn cards(
    tx: &mut sqlx::SqliteConnection,
    keys: &[Key],
    grant: Option<&str>,
) -> Result<Vec<Card>> {
    let ids: Vec<_> = keys.iter().map(|k| &k.id).collect();
    let rows=sqlx::query(
        "SELECT a.id,a.name filename,a.title,a.kind,a.category,a.pdf_pages,a.publication_year,a.edition,a.author,a.width,a.height,a.duration,a.id cover,1 n,
          coalesce((SELECT group_concat(name) FROM tags WHERE owner=a.owner AND target=a.id AND kind='asset'),'') tags,
          v.id thumbnail,f.x fx,f.y fy,
          (SELECT id FROM variants WHERE asset=a.id AND purpose='main' AND verified=1 AND mime LIKE 'image/%') main_image
         FROM json_each(?1) page CROSS JOIN assets a ON a.id=page.value
         LEFT JOIN variants v ON v.asset=a.id AND v.purpose='thumb'
         LEFT JOIN cover_analysis f ON f.thumb=v.id
         WHERE a.visible=1 ORDER BY page.key"
    ).bind(serde_json::to_string(&ids).unwrap()).fetch_all(&mut *tx).await?;
    Ok(rows.iter().map(|r| item(r, grant)).collect())
}
