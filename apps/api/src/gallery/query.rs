use crate::auth::User;
use crate::gallery::{Card, item, tag_list};
use crate::http::error::{Result, bad};
use crate::state::App;
use axum::Json;
use axum::extract::{Query, State};
use serde::Deserialize;
use serde_json::json;
use sqlx::Row;

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct Filter {
    view: String,
    creator_id: String,
    query: String,
    tag_ids: String,
    include_collection_tags: bool,
    cursor: String,
}
const CARDS:&str="WITH cards AS (
 SELECT a.id,a.title,a.kind,a.author,a.created,1 n,a.id cover,NULL creator,0 issue FROM assets a
 WHERE a.owner=?1 AND a.visible=1 AND ?9='' AND (?2 OR NOT EXISTS(SELECT 1 FROM collection_items WHERE asset=a.id))
 UNION ALL
 SELECT c.id,c.title,'collection',p.name,c.created,(SELECT count(*) FROM collection_items ci JOIN assets ready ON ready.id=ci.asset AND ready.visible=1 WHERE ci.collection=c.id),
 c.effective,c.creator,c.issue
 FROM collection_cards c LEFT JOIN creators p ON p.id=c.creator AND p.owner=c.owner
 WHERE c.owner=?1 AND NOT ?2 AND (?9='' OR c.creator=?9)
)
SELECT d.*,CASE WHEN d.kind!='collection' THEN m.name END filename,m.width,m.height,m.duration,CASE WHEN ?9='' THEN 0 ELSE d.issue END sort_issue,
 v.id thumbnail,f.x fx,f.y fy,
 (SELECT id FROM variants WHERE asset=d.cover AND purpose='main' AND verified=1 AND mime LIKE 'image/%') main_image,
 COALESCE((SELECT group_concat(name) FROM tags WHERE owner=?1 AND target=d.id),'') tags
 FROM cards d LEFT JOIN assets m ON d.cover=m.id LEFT JOIN variants v ON v.asset=d.cover AND v.purpose='thumb' AND EXISTS(SELECT 1 FROM assets ready WHERE ready.id=v.asset AND ready.visible=1) LEFT JOIN cover_analysis f ON f.thumb=v.id
 WHERE (instr(lower(d.title),lower(?3))>0 OR instr(lower(d.author),lower(?3))>0)
 AND (?4='' OR EXISTS (SELECT 1 FROM tags t WHERE t.owner=?1 AND t.name IN(SELECT value FROM json_each(?5))
 AND (t.target=d.id OR (?6 AND t.kind='collection' AND EXISTS(SELECT 1 FROM collection_items ci WHERE ci.collection=t.target AND ci.asset=d.id)))))
 AND (sort_issue,d.created,d.id)<(?10,?7,?8) ORDER BY sort_issue DESC,d.created DESC,d.id DESC LIMIT 49";
#[utoipa::path(
    get,
    path = "/gallery",
    operation_id = "getGallery",
    params(
        ("view" = Option<String>, Query),
        ("creatorId" = Option<String>, Query),
        ("query" = Option<String>, Query),
        ("tagIds" = Option<String>, Query),
        ("includeCollectionTags" = Option<bool>, Query),
        ("cursor" = Option<String>, Query)
    ),
    responses((status = 200, body = Page))
)]
pub(super) async fn gallery(
    State(app): State<App>,
    u: User,
    Query(q): Query<Filter>,
) -> Result<Json<Page>> {
    let (issue, time, last) = if q.cursor.is_empty() {
        (i64::MAX, i64::MAX, "")
    } else {
        let invalid = || bad("分页位置无效");
        let (issue, cursor) = q.cursor.split_once(':').ok_or_else(invalid)?;
        let (time, last) = cursor.split_once('/').ok_or_else(invalid)?;
        if last.is_empty() || last.contains(['/', ':']) {
            return Err(invalid());
        }
        (
            issue.parse::<i64>().map_err(|_| invalid())?,
            time.parse::<i64>().map_err(|_| invalid())?,
            last,
        )
    };
    let rows = sqlx::query(CARDS)
        .bind(&u.id)
        .bind(q.view == "assets")
        .bind(q.query.trim())
        .bind(&q.tag_ids)
        .bind(json!(tag_list(&q.tag_ids)).to_string())
        .bind(q.include_collection_tags)
        .bind(time)
        .bind(last)
        .bind(&q.creator_id)
        .bind(issue)
        .fetch_all(&app.db)
        .await?;
    let next = (rows.len() > 48).then(|| {
        format!(
            "{}:{}/{}",
            rows[47].get::<i64, _>("sort_issue"),
            rows[47].get::<i64, _>("created"),
            rows[47].get::<String, _>("id")
        )
    });
    let tags = sqlx::query_scalar::<_, String>(
        "SELECT DISTINCT name FROM tags WHERE owner=? ORDER BY name",
    )
    .bind(&u.id)
    .fetch_all(&app.db)
    .await?;
    u.check()?;
    Ok(Json(Page {
        items: rows.iter().take(48).map(|r| item(r, None)).collect(),
        next_cursor: next,
        tags,
    }))
}

#[utoipa::path(
    get,
    path = "/collections",
    operation_id = "listCollections",
    responses((status = 200, body = Collections))
)]
pub(super) async fn list(State(app): State<App>, u: User) -> Result<Json<Collections>> {
    let rows=sqlx::query("SELECT c.id,c.title,(SELECT name FROM creators WHERE id=c.creator AND owner=c.owner) author,c.issue, (SELECT count(*) FROM shares WHERE collection=c.id) recipients FROM collections c WHERE owner=? ORDER BY created DESC").bind(&u.id).fetch_all(&app.db).await?;
    Ok(Json(Collections {
        items: rows
            .iter()
            .map(|r| Summary {
                id: r.get("id"),
                title: r.get("title"),
                author: r.get("author"),
                issue: r.get("issue"),
                recipients: r.get("recipients"),
            })
            .collect(),
    }))
}

#[derive(serde::Serialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct Page {
    pub(super) items: Vec<Card>,
    #[schema(required)]
    pub(super) next_cursor: Option<String>,
    pub(super) tags: Vec<String>,
}

#[derive(serde::Serialize, utoipa::ToSchema)]
pub(super) struct Summary {
    id: String,
    title: String,
    #[schema(required)]
    author: Option<String>,
    issue: i64,
    recipients: i64,
}

#[derive(serde::Serialize, utoipa::ToSchema)]
pub(super) struct Collections {
    items: Vec<Summary>,
}
