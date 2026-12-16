use crate::auth::User;
use crate::gallery::{Collection, focus, item};
use crate::http::error::Result;
use crate::state::App;
use axum::Json;
use axum::extract::{Path, State};
use sqlx::Row;

#[utoipa::path(
    get,
    path = "/collections/{id}",
    operation_id = "getCollection",
    params(("id" = String, Path)),
    responses((status = 200, body = Collection))
)]
pub(crate) async fn detail(
    State(app): State<App>,
    u: User,
    Path(cid): Path<String>,
) -> Result<Json<Collection>> {
    let mut tx = app.db.begin().await?;
    let c = sqlx::query(
        "SELECT title,category,revision,cover,effective,order_mode,issue,studio,
        (SELECT presentation FROM collection_layout WHERE id=?1) layout,
        (SELECT name FROM studios WHERE id=collection_cards.studio AND owner=?2) studio_name
        FROM collection_cards WHERE id=?1 AND owner=?2",
    )
    .bind(&cid)
    .bind(&u.id)
    .fetch_one(&mut *tx)
    .await?;
    // Only fixed expressions are interpolated. Plain column order lets SQLite
    // stream manual and original order directly from their membership indexes.
    let order = match c.get::<&str, _>("order_mode") {
        "global"
            if matches!(
                c.get::<Option<&str>, _>("layout"),
                Some("comic" | "periodical")
            ) =>
        {
            "ci.series_position,ci.asset"
        }
        "manual" => "ci.position,ci.asset",
        "original" => "ci.original_position,ci.asset",
        _ => {
            "(a.kind='video')=((SELECT video_position FROM settings)='last'),ci.original_position,ci.asset"
        }
    };
    let rows = sqlx::query(sqlx::AssertSqlSafe(format!(
        "SELECT a.id,a.name filename,a.title,a.kind,a.category,a.pdf_pages,a.publication_year,a.edition,a.author,a.width,a.height,a.duration,a.id cover,1 n,
          coalesce((SELECT group_concat(name) FROM tags WHERE owner=a.owner AND target=a.id AND kind='asset'),'') tags,
          v.id thumbnail,f.x fx,f.y fy,
          (SELECT id FROM variants WHERE asset=a.id AND purpose='main' AND verified=1 AND mime LIKE 'image/%') main_image
         FROM collection_items ci JOIN assets a ON ci.asset=a.id
         LEFT JOIN variants v ON v.asset=a.id AND v.purpose='thumb'
         LEFT JOIN cover_analysis f ON f.thumb=v.id
         WHERE ci.collection=? AND a.visible=1 ORDER BY {order}"
    )))
    .bind(&cid)
    .fetch_all(&mut *tx)
    .await?;
    let effective = c.get::<Option<String>, _>("effective");
    let framing = rows
        .iter()
        .find(|r| Some(r.get::<&str, _>("id")) == effective.as_deref())
        .and_then(focus);
    let tags = sqlx::query_scalar::<_, String>("SELECT name FROM tags WHERE target=? AND owner=?")
        .bind(&cid)
        .bind(&u.id)
        .fetch_all(&mut *tx)
        .await?;
    let creators = crate::collections::credits::read(&mut tx, &cid).await?;
    u.check()?;
    Ok(Json(Collection {
        id: cid,
        category: c.get("category"),
        effective_cover: effective,
        cover_focus: framing,
        title: c.get("title"),
        studio_id: c.get("studio"),
        studio: c.get("studio_name"),
        creator_id: creators.first().map(|c| c.id.clone()),
        author: creators.first().map(|c| c.name.clone()),
        creators,
        issue: c.get("issue"),
        order_mode: c.get("order_mode"),
        revision: c.get("revision"),
        cover: c.get("cover"),
        tags,
        items: rows.iter().map(|r| item(r, None)).collect(),
    }))
}
