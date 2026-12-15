use crate::auth::User;
use crate::gallery::{Collection, Scope, focus, item};
use crate::http::error::Result;
use crate::state::App;
use axum::Json;
use axum::extract::{Path, Query, State};
use sqlx::Row;

#[utoipa::path(
    get,
    path = "/collections/{id}",
    operation_id = "getCollection",
    params(("id" = String, Path), ("grant" = Option<String>, Query)),
    responses((status = 200, body = Collection))
)]
pub(crate) async fn detail(
    State(app): State<App>,
    u: User,
    Path(cid): Path<String>,
    Query(q): Query<Scope>,
) -> Result<Json<Collection>> {
    let mut tx = app.db.begin().await?;
    let c=sqlx::query("SELECT title,revision,cover,effective,order_mode,
        CASE WHEN ?3 IS NULL THEN creator END creator,
        CASE WHEN ?3 IS NULL THEN issue END issue,
        (SELECT name FROM creators WHERE id=collection_cards.creator AND owner=?2 AND ?3 IS NULL) author
        FROM collection_cards WHERE id=?1 AND ((owner=?2 AND ?3 IS NULL) OR EXISTS(SELECT 1 FROM shares WHERE recipient=?2 AND collection=?1 AND id=?3))")
 .bind(&cid).bind(&u.id).bind(&q.grant).fetch_one(&mut *tx).await?;
    let rows=sqlx::query("SELECT a.id,a.name filename,a.title,a.kind,a.author,a.width,a.height,a.duration,a.id cover,1 n,coalesce((SELECT group_concat(name) FROM tags WHERE target=a.id),'')tags,v.id thumbnail,f.x fx,f.y fy,(SELECT id FROM variants WHERE asset=a.id AND purpose='original' AND mime LIKE 'image/%' LIMIT 1) original_image, (SELECT id FROM variants WHERE asset=a.id AND purpose IN ('display','reading') AND verified=1 ORDER BY purpose LIMIT 1) reading FROM collection_items ci JOIN assets a ON ci.asset=a.id LEFT JOIN variants v ON v.asset=a.id AND v.purpose='thumb' LEFT JOIN cover_analysis f ON f.thumb=v.id WHERE ci.collection=?1 AND a.visible=1 ORDER BY
CASE WHEN ?2='global' THEN (a.kind='video')=((SELECT video_position FROM settings)='last') ELSE 0 END,
CASE WHEN ?2='manual' THEN ci.position ELSE ci.original_position END,ci.asset").bind(&cid).bind(c.get::<&str,_>("order_mode")).fetch_all(&mut *tx).await?;
    let effective = c.get::<Option<String>, _>("effective");
    let framing = rows
        .iter()
        .find(|r| Some(r.get::<&str, _>("id")) == effective.as_deref())
        .and_then(focus);
    let tags = if q.grant.is_none() {
        sqlx::query_scalar::<_, String>("SELECT name FROM tags WHERE target=? AND owner=?")
            .bind(&cid)
            .bind(&u.id)
            .fetch_all(&mut *tx)
            .await?
    } else {
        vec![]
    };
    u.check()?;
    Ok(Json(Collection {
        id: cid,
        effective_cover: effective,
        cover_focus: framing,
        title: c.get("title"),
        creator_id: c.get("creator"),
        author: c.get("author"),
        issue: c.get("issue"),
        order_mode: c.get("order_mode"),
        revision: c.get("revision"),
        cover: c.get("cover"),
        tags,
        items: rows.iter().map(|r| item(r, q.grant.as_deref())).collect(),
    }))
}
